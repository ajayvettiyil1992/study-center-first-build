from datetime import timedelta

from django.db.models import Q
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.utils.dateparse import parse_datetime
from drf_spectacular.utils import OpenApiParameter, extend_schema
from rest_framework import mixins, serializers, status, viewsets
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts import rbac
from apps.audit import services as audit
from apps.core.exceptions import Conflict
from apps.spaces.models import Room, Seat

from . import services
from .models import SeatAllocation

MAX_WINDOW = timedelta(days=370)


def parse_window(params) -> tuple:
    start = parse_datetime(params.get("start") or "")
    end = parse_datetime(params.get("end") or "")
    if start is None or end is None:
        raise ValidationError({"start": ["Provide ISO 8601 'start' and 'end' query parameters."]})
    if timezone.is_naive(start) or timezone.is_naive(end):
        raise ValidationError({"start": ["Include a timezone offset, e.g. 2026-01-05T09:00:00+05:30."]})
    if end <= start:
        raise ValidationError({"end": ["'end' must be after 'start'."]})
    if end - start > MAX_WINDOW:
        raise ValidationError({"end": ["The window may be at most one year."]})
    return start, end


def public_rooms(user=None):
    """Rooms customers can find. Given a user (who may be signed out), also leaves out spaces open to a list
    of users that the user is not on."""
    from apps.tenancy.context import site_filter

    rooms = Room.objects.filter(status=Room.Status.ACTIVE, branch__status="active", branch__is_public=True,
                                branch__deleted_at__isnull=True, floor__deleted_at__isnull=True).filter(
        site_filter("branch__organization_id"))
    if user is not None:
        from apps.billing.services import blocked_rooms_q

        rooms = rooms.exclude(blocked_rooms_q(user))
    return rooms


def visible_room(request, room_id) -> Room:
    """Public rooms for everyone; any room in scope for staff (spaces.view)."""
    scope = rbac.scope_for(request.user, "spaces.view")
    q = Q(pk__in=public_rooms(request.user).values("pk"))
    if not scope.is_empty:
        q |= scope.q(Room.scope_org_field, Room.scope_branch_field)
    return get_object_or_404(Room.objects.select_related("branch").filter(q), pk=room_id)


class RoomAvailabilityView(APIView):
    """`GET /availability/rooms/{room}/?start=&end=` — per-seat status for a period."""

    permission_classes = [AllowAny]

    @extend_schema(parameters=[OpenApiParameter("start", str), OpenApiParameter("end", str)],
                   responses={200: dict}, tags=["availability"])
    def get(self, request, room_id):
        room = visible_room(request, room_id)
        start, end = parse_window(request.query_params)
        return Response(services.room_availability(room, start, end, request.user))


class RoomBookingOptionsView(APIView):
    """`GET /availability/rooms/{room}/booking-options/`: the booking types the room's floor offers that have
    a price, with the lowest price per unit among the room's seats."""

    permission_classes = [AllowAny]

    @extend_schema(responses={200: dict}, tags=["availability"])
    def get(self, request, room_id):
        from apps.bookings.policy import UNIT_LABELS
        from apps.pricing.services import candidate_rules, rule_for

        room = visible_room(request, room_id)
        floor = room.floor
        seats = list(Seat.objects.filter(room=room, is_active=True, maintenance_status=Seat.Maintenance.OK)
                     .select_related("room", "category"))
        options = []
        for unit in floor.offered_units:
            rules = list(candidate_rules(room.branch.organization_id, unit))
            prices = [r for r in (rule_for(seat, unit, rules) for seat in seats) if r is not None]
            if not prices:
                continue
            low = min(prices, key=lambda r: r.price)
            options.append({"unit": unit, "label": UNIT_LABELS[unit], "from_price": str(low.price),
                            "currency": low.currency})
        return Response({"room": str(room.id), "floor": {"id": str(floor.id), "name": floor.name},
                         "offered_units": floor.offered_units, "options": options})


class BlockSerializer(serializers.ModelSerializer):
    seat_number = serializers.CharField(source="seat.seat_number", read_only=True)
    room_number = serializers.CharField(source="room.number", read_only=True)
    start = serializers.DateTimeField(write_only=True)
    end = serializers.DateTimeField(write_only=True)
    seats = serializers.ListField(child=serializers.UUIDField(), write_only=True, min_length=1, max_length=500)
    period_start = serializers.DateTimeField(source="start", read_only=True)
    period_end = serializers.DateTimeField(source="end", read_only=True)

    class Meta:
        model = SeatAllocation
        fields = ["id", "seat", "seat_number", "room", "room_number", "kind", "note", "is_active", "seats", "start",
                  "end", "period_start", "period_end", "created_at"]
        read_only_fields = ["id", "seat", "room", "kind", "is_active", "created_at"]


class MaintenanceBlockViewSet(mixins.ListModelMixin, mixins.CreateModelMixin, mixins.DestroyModelMixin,
                              viewsets.GenericViewSet):
    """Maintenance blocks: staff take seats out of service for a period (claims in the same ledger)."""

    serializer_class = BlockSerializer
    filterset_fields = ["room", "seat", "is_active"]

    def get_queryset(self):
        scope = rbac.scope_for(self.request.user, "spaces.view")
        return SeatAllocation.objects.filter(kind=SeatAllocation.Kind.MAINTENANCE).filter(
            scope.q(SeatAllocation.scope_org_field, SeatAllocation.scope_branch_field)
        ).select_related("seat", "room").order_by("-created_at")

    def create(self, request):
        s = self.get_serializer(data=request.data)
        s.is_valid(raise_exception=True)
        d = s.validated_data
        if d["end"] <= d["start"]:
            raise ValidationError({"end": ["The end must be after the start."]})
        scope = rbac.scope_for(request.user, "spaces.manage")
        seats = list(Seat.objects.filter(id__in=d["seats"]).filter(scope.q(Seat.scope_org_field,
                                                                           Seat.scope_branch_field)))
        if len(seats) != len(set(d["seats"])):
            raise ValidationError({"seats": ["Some seats were not found or are outside your branches."]})
        try:
            created = services.claim(
                [services.ClaimRequest(seat, d["start"], d["end"]) for seat in seats],
                SeatAllocation.Kind.MAINTENANCE, user=request.user, source_type="maintenance",
                note=d.get("note", "")[:255], allow_unbookable=True,
            )
        except services.SeatUnavailable as exc:
            return Response({"error": {"code": "seat_unavailable", "message": str(exc),
                                       "conflicts": exc.conflicts}}, status=409)
        for a in created:
            audit.record(request, "maintenance_block", a, {"start": str(a.start), "end": str(a.end)})
        return Response(BlockSerializer(created, many=True).data, status=status.HTTP_201_CREATED)

    def perform_destroy(self, instance):
        if not rbac.has_perm(self.request.user, "spaces.manage", *instance.get_scope_ids()):
            raise PermissionDenied()
        if not instance.is_active:
            raise Conflict("This block has already been removed.")
        services.release([instance], "unblocked")
        audit.record(self.request, "maintenance_unblock", instance)
