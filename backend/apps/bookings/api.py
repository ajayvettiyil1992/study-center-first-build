"""Booking endpoints.

* `/quotes/` — price a prospective booking (no side effects).
* `/my/bookings/` — the signed-in customer's own bookings: create (holds seats), cancel, extend, renew.
* `/bookings/` — staff, scoped to `bookings.view`; create on behalf of a customer needs `bookings.manage`.
* `/customers/` — staff lookup/registration of customers (`customers.manage`).
"""

from django.db import transaction
from django.db.models import Q
from django.utils import timezone
from drf_spectacular.utils import extend_schema
from rest_framework import mixins, serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import NotFound, PermissionDenied
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts import rbac
from apps.accounts.models import User
from apps.audit import services as audit
from apps.availability import services as availability
from apps.availability.api import public_rooms
from apps.core.idempotency import idempotent
from apps.core.viewsets import ScopedQuerysetMixin
from apps.organizations.models import Organization
from apps.spaces.models import Room, Seat

from . import services
from .models import Booking, BookingItem
from .policy import PERIOD_UNITS, UNITS, policy_for, refund_percent_for_cancellation


def error_response(exc: services.BookingError) -> Response:
    if exc.code in ("conflict", "seat_unavailable"):
        return Response({"error": {"code": exc.code, "message": str(exc)}}, status=409)
    return Response({"error": {"code": "validation_error", "message": "Invalid input.",
                               "fields": {exc.field: [str(exc)]}}}, status=400)


# ── serializers ──────────────────────────────────────────────────────────
class RecurrenceSerializer(serializers.Serializer):
    frequency = serializers.ChoiceField(choices=["daily", "weekly"])
    count = serializers.IntegerField(min_value=1, max_value=60)


class BookingRequestSerializer(serializers.Serializer):
    seats = serializers.ListField(child=serializers.UUIDField(), min_length=1, max_length=50)
    start = serializers.DateTimeField()
    duration_unit = serializers.ChoiceField(choices=UNITS)
    quantity = serializers.IntegerField(min_value=1, max_value=366, default=1)
    end = serializers.DateTimeField(required=False, allow_null=True)
    recurrence = RecurrenceSerializer(required=False, allow_null=True)
    promo_code = serializers.CharField(required=False, allow_blank=True, max_length=32)
    notes = serializers.CharField(required=False, allow_blank=True, max_length=500)
    vehicle_number = serializers.CharField(required=False, allow_blank=True, max_length=20)


class StaffBookingRequestSerializer(BookingRequestSerializer):
    customer = serializers.UUIDField()


class AutoAllocateSerializer(serializers.Serializer):
    room = serializers.UUIDField(required=False)
    branch = serializers.UUIDField(required=False)
    count = serializers.IntegerField(min_value=1, max_value=50)
    strategy = serializers.ChoiceField(choices=availability.STRATEGIES, default="first_fit")
    category = serializers.CharField(required=False, allow_blank=True)
    zone = serializers.CharField(required=False, allow_blank=True)
    start = serializers.DateTimeField()
    duration_unit = serializers.ChoiceField(choices=UNITS)
    quantity = serializers.IntegerField(min_value=1, max_value=366, default=1)
    end = serializers.DateTimeField(required=False, allow_null=True)
    recurrence = RecurrenceSerializer(required=False, allow_null=True)
    promo_code = serializers.CharField(required=False, allow_blank=True, max_length=32)
    customer = serializers.UUIDField(required=False)
    vehicle_number = serializers.CharField(required=False, allow_blank=True, max_length=20)

    def validate(self, attrs):
        if not attrs.get("room") and not attrs.get("branch"):
            raise serializers.ValidationError({"room": ["Choose a room or a branch."]})
        return attrs


class BookingItemSerializer(serializers.ModelSerializer):
    seat_number = serializers.CharField(source="seat.seat_number", read_only=True)
    layout_key = serializers.CharField(source="seat.layout_key", read_only=True)
    room_number = serializers.CharField(source="room.number", read_only=True)
    room_name = serializers.CharField(source="room.name", read_only=True)
    category = serializers.CharField(source="seat.category.name", read_only=True)

    class Meta:
        model = BookingItem
        fields = ["id", "seat", "seat_number", "layout_key", "room", "room_number", "room_name", "category",
                  "starts_at", "ends_at", "units", "unit_price", "amount", "discount", "tax", "covered_by"]


class BookingSerializer(serializers.ModelSerializer):
    branch_name = serializers.CharField(source="branch.name", read_only=True)
    branch_timezone = serializers.CharField(source="branch.timezone", read_only=True)
    customer = serializers.SerializerMethodField()
    items = BookingItemSerializer(many=True, read_only=True)
    promo = serializers.CharField(source="promo_code.code", default=None, read_only=True)
    parent_reference = serializers.CharField(source="parent.reference", default=None, read_only=True)
    actions = serializers.SerializerMethodField()

    class Meta:
        model = Booking
        fields = ["id", "reference", "branch", "branch_name", "branch_timezone", "customer", "status",
                  "payment_status", "duration_unit", "quantity", "starts_at", "ends_at", "subtotal",
                  "discount_total", "tax_total", "total", "currency", "promo", "hold_expires_at", "confirmed_at",
                  "cancelled_at", "cancel_reason", "relation", "parent", "parent_reference", "recurrence", "notes",
                  "vehicle_number", "items", "actions", "created_at"]

    def get_customer(self, obj):
        return {"id": str(obj.user_id), "email": obj.user.email, "full_name": obj.user.full_name,
                "phone": obj.user.phone}

    def get_actions(self, obj):
        now = timezone.now()
        confirmed = obj.status == Booking.Status.CONFIRMED
        return {
            "can_pay": obj.status == Booking.Status.PENDING_PAYMENT and obj.total > 0,
            "can_cancel": obj.status == Booking.Status.PENDING_PAYMENT or (confirmed and obj.starts_at > now),
            "refund_percent_if_cancelled": (refund_percent_for_cancellation(obj.branch, obj.starts_at, now)
                                            if confirmed else 0),
            "can_extend": confirmed and obj.ends_at > now and not obj.recurrence,
            "can_renew": obj.status in (Booking.Status.CONFIRMED, Booking.Status.COMPLETED)
            and obj.duration_unit in PERIOD_UNITS,
        }


class BookingDetailSerializer(BookingSerializer):
    history = serializers.SerializerMethodField()
    quote = serializers.JSONField(source="quote_snapshot", read_only=True)

    class Meta(BookingSerializer.Meta):
        fields = BookingSerializer.Meta.fields + ["history", "quote"]

    def get_history(self, obj):
        return [{"from": h.from_status, "to": h.to_status, "note": h.note, "at": h.created_at,
                 "actor": h.actor.email if h.actor_id else None} for h in obj.history.select_related("actor")]


class CancelSerializer(serializers.Serializer):
    reason = serializers.CharField(required=False, allow_blank=True, max_length=255, default="")
    refund_percent = serializers.IntegerField(required=False, min_value=0, max_value=100)


class ExtendSerializer(serializers.Serializer):
    quantity = serializers.IntegerField(min_value=1, max_value=366)
    promo_code = serializers.CharField(required=False, allow_blank=True, max_length=32)


class RenewSerializer(serializers.Serializer):
    promo_code = serializers.CharField(required=False, allow_blank=True, max_length=32)


BOOKING_QS = Booking.objects.select_related("branch", "user", "promo_code", "parent").prefetch_related(
    "items__seat__category", "items__room")


# ── shared helpers ───────────────────────────────────────────────────────
def customer_seats(ids) -> list[Seat]:
    """Seats a customer may book: in public, active rooms."""
    seats = list(Seat.objects.select_related("room", "branch", "category").filter(id__in=ids, room__in=public_rooms()))
    if len(seats) != len(set(ids)):
        raise NotFound("One or more seats were not found.")
    return seats


def staff_seats(user, ids) -> list[Seat]:
    scope = rbac.scope_for(user, "bookings.manage")
    seats = list(Seat.objects.select_related("room", "branch", "category").filter(id__in=ids).filter(
        scope.q(Seat.scope_org_field, Seat.scope_branch_field)))
    if len(seats) != len(set(ids)):
        raise NotFound("One or more seats were not found.")
    return seats


def _ordered(seats, ids):
    by_id = {s.id: s for s in seats}
    return [by_id[i] for i in dict.fromkeys(ids)]


def _not_on_list(customer) -> Response:
    """A space open to listed users only, and the customer is not on its list."""
    who = "You are" if customer is None else f"{customer.email} is"
    return Response({"error": {"code": "not_listed",
                               "message": f"{who} not on the list of people who may book here."}}, status=403)


def _create(request, customer, seats, data, created_by=None):
    from apps.billing.services import may_book

    if not may_book(customer, {s.room for s in seats}):
        return _not_on_list(customer if created_by else None)
    branch = seats[0].branch
    try:
        schedule = services.make_schedule(branch, data)
        booking = services.create_booking(customer=customer, seats=seats, schedule=schedule, branch=branch,
                                          promo_code=data.get("promo_code"), created_by=created_by,
                                          notes=data.get("notes", ""), recurrence=data.get("recurrence"),
                                          vehicle_number=data.get("vehicle_number", ""))
    except services.BookingError as exc:
        return error_response(exc)
    audit.record(request, "create_booking", booking, {"reference": booking.reference, "total": str(booking.total)})
    return Response(BookingDetailSerializer(BOOKING_QS.get(pk=booking.pk)).data, status=status.HTTP_201_CREATED)


def _auto_allocate(request, data, customer, rooms_qs, created_by=None):
    from apps.billing.services import blocked_rooms_q

    rooms = rooms_qs.filter(pk=data["room"]) if data.get("room") else rooms_qs.filter(branch_id=data["branch"])
    if not rooms.exclude(blocked_rooms_q(customer)).exists() and rooms.exists():
        return _not_on_list(customer if created_by else None)
    rooms = rooms.exclude(blocked_rooms_q(customer))
    room = rooms.select_related("branch").first()
    if room is None:
        raise NotFound("Room or branch not found.")
    try:
        schedule = services.make_schedule(room.branch, data)
    except services.BookingError as exc:
        return error_response(exc)
    seats = availability.find_free_seats(rooms=rooms, periods=schedule.periods, count=data["count"],
                                         strategy=data["strategy"], category=data.get("category") or None,
                                         zone=data.get("zone") or None)
    if not seats:
        return Response({"error": {"code": "seat_unavailable",
                                   "message": f"Not enough free seats for {data['count']} people at that time."}},
                        status=409)
    try:
        booking = services.create_booking(customer=customer, seats=seats, schedule=schedule, branch=room.branch,
                                          promo_code=data.get("promo_code"), created_by=created_by,
                                          recurrence=data.get("recurrence"),
                                          vehicle_number=data.get("vehicle_number", ""))
    except services.BookingError as exc:
        return error_response(exc)
    audit.record(request, "auto_allocate_booking", booking, {"strategy": data["strategy"], "count": data["count"]})
    return Response(BookingDetailSerializer(BOOKING_QS.get(pk=booking.pk)).data, status=status.HTTP_201_CREATED)


class BookingActionsMixin:
    by_staff = False

    def _require_manage(self, booking):
        if self.by_staff and not rbac.has_perm(self.request.user, "bookings.manage", *booking.get_scope_ids()):
            raise PermissionDenied("You do not have permission to change bookings at this branch.")

    @extend_schema(request=CancelSerializer, responses={200: dict})
    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        booking = self.get_object()
        self._require_manage(booking)
        s = CancelSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        try:
            booking, percent = services.cancel_booking(
                booking, actor=request.user, reason=s.validated_data["reason"], by_staff=self.by_staff,
                refund_percent=s.validated_data.get("refund_percent"))
        except services.BookingError as exc:
            return error_response(exc)
        audit.record(request, "cancel_booking", booking, {"refund_percent": percent})
        return Response({"booking": BookingDetailSerializer(BOOKING_QS.get(pk=booking.pk)).data,
                         "refund_percent": percent})

    @extend_schema(request=ExtendSerializer, responses={201: BookingDetailSerializer})
    @action(detail=True, methods=["post"])
    def extend(self, request, pk=None):
        booking = self.get_object()
        self._require_manage(booking)
        s = ExtendSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        try:
            child = services.extend_booking(booking, quantity=s.validated_data["quantity"], actor=request.user,
                                            promo_code=s.validated_data.get("promo_code"))
        except services.BookingError as exc:
            return error_response(exc)
        audit.record(request, "extend_booking", child, {"parent": booking.reference})
        return Response(BookingDetailSerializer(BOOKING_QS.get(pk=child.pk)).data, status=201)

    @extend_schema(request=RenewSerializer, responses={201: BookingDetailSerializer})
    @action(detail=True, methods=["post"])
    def renew(self, request, pk=None):
        booking = self.get_object()
        self._require_manage(booking)
        s = RenewSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        try:
            child = services.renew_booking(booking, actor=request.user, promo_code=s.validated_data.get("promo_code"))
        except services.BookingError as exc:
            return error_response(exc)
        audit.record(request, "renew_booking", child, {"parent": booking.reference})
        return Response(BookingDetailSerializer(BOOKING_QS.get(pk=child.pk)).data, status=201)


# ── customer endpoints ───────────────────────────────────────────────────
class QuoteView(APIView):
    @extend_schema(request=BookingRequestSerializer, responses={200: dict}, tags=["bookings"])
    def post(self, request):
        s = BookingRequestSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        d = s.validated_data
        staff_scope = rbac.scope_for(request.user, "bookings.manage")
        if request.data.get("customer") and not staff_scope.is_empty:
            seats = staff_seats(request.user, d["seats"])
            customer = User.objects.filter(pk=request.data["customer"], is_active=True).first() or request.user
        else:
            seats = customer_seats(d["seats"])
            customer = request.user
        seats = _ordered(seats, d["seats"])
        branch = seats[0].branch
        try:
            schedule = services.make_schedule(branch, d)
            q = services.build_quote(customer=customer, seats=seats, schedule=schedule, branch=branch,
                                     promo_code=d.get("promo_code"))
        except services.BookingError as exc:
            return error_response(exc)
        body = q.as_dict()
        from apps.pricing import services as pricing

        body.update({"starts_at": schedule.starts_at, "ends_at": schedule.ends_at,
                     "hold_minutes": policy_for(branch)["hold_minutes"],
                     "vouchers": pricing.available_vouchers(organization_id=branch.organization_id,
                                                            branch_id=branch.id, user=customer,
                                                            subtotal=q.subtotal)})
        return Response(body)


class MyBookingViewSet(BookingActionsMixin, mixins.ListModelMixin, mixins.RetrieveModelMixin, viewsets.GenericViewSet):
    serializer_class = BookingSerializer
    filterset_fields = ["status", "branch"]
    ordering_fields = ["starts_at", "created_at"]

    def get_queryset(self):
        if getattr(self, "swagger_fake_view", False):  # schema generation
            return Booking.objects.none()
        qs = BOOKING_QS.filter(user=self.request.user)
        when = self.request.query_params.get("when")
        now = timezone.now()
        if when == "upcoming":
            qs = qs.filter(ends_at__gt=now, status__in=[Booking.Status.CONFIRMED, Booking.Status.PENDING_PAYMENT])
        elif when == "past":
            qs = qs.filter(Q(ends_at__lte=now) | Q(status__in=[Booking.Status.CANCELLED, Booking.Status.EXPIRED]))
        return qs

    def get_serializer_class(self):
        return BookingDetailSerializer if self.action == "retrieve" else BookingSerializer

    @extend_schema(request=BookingRequestSerializer, responses={201: BookingDetailSerializer})
    def create(self, request):
        s = BookingRequestSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        d = s.validated_data

        def run():
            seats = _ordered(customer_seats(d["seats"]), d["seats"])
            return _create(request, request.user, seats, d)

        return idempotent(request, "my-bookings.create", run)

    @extend_schema(request=AutoAllocateSerializer, responses={201: BookingDetailSerializer})
    @action(detail=False, methods=["post"], url_path="auto-allocate")
    def auto_allocate(self, request):
        s = AutoAllocateSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        return idempotent(request, "my-bookings.auto",
                          lambda: _auto_allocate(request, s.validated_data, request.user, public_rooms()))


# ── staff endpoints ──────────────────────────────────────────────────────
class BookingViewSet(BookingActionsMixin, ScopedQuerysetMixin, mixins.ListModelMixin, mixins.RetrieveModelMixin,
                     viewsets.GenericViewSet):
    queryset = BOOKING_QS
    serializer_class = BookingSerializer
    view_permission = "bookings.view"
    by_staff = True
    filterset_fields = ["status", "branch", "user", "payment_status", "duration_unit"]
    search_fields = ["reference", "user__email", "user__full_name", "items__seat__seat_number"]
    ordering_fields = ["starts_at", "created_at", "total"]

    def get_queryset(self):
        qs = super().get_queryset()
        p = self.request.query_params
        if p.get("date_from"):
            qs = qs.filter(ends_at__gte=p["date_from"])
        if p.get("date_to"):
            qs = qs.filter(starts_at__lte=p["date_to"])
        if p.get("room"):
            qs = qs.filter(items__room_id=p["room"])
        return qs.distinct()

    def get_serializer_class(self):
        return BookingDetailSerializer if self.action == "retrieve" else BookingSerializer

    def _customer(self, customer_id):
        customer = User.objects.filter(pk=customer_id, is_active=True).first()
        if customer is None:
            raise NotFound("Customer not found.")
        return customer

    @extend_schema(request=StaffBookingRequestSerializer, responses={201: BookingDetailSerializer})
    def create(self, request):
        s = StaffBookingRequestSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        d = s.validated_data

        def run():
            seats = _ordered(staff_seats(request.user, d["seats"]), d["seats"])
            return _create(request, self._customer(d["customer"]), seats, d, created_by=request.user)

        return idempotent(request, "bookings.create", run)

    @extend_schema(request=AutoAllocateSerializer, responses={201: BookingDetailSerializer})
    @action(detail=False, methods=["post"], url_path="auto-allocate")
    def auto_allocate(self, request):
        s = AutoAllocateSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        d = s.validated_data
        if not d.get("customer"):
            raise serializers.ValidationError({"customer": ["Choose the customer."]})
        scope = rbac.scope_for(request.user, "bookings.manage")
        rooms = Room.objects.filter(status=Room.Status.ACTIVE).filter(scope.q(Room.scope_org_field,
                                                                              Room.scope_branch_field))
        return idempotent(request, "bookings.auto", lambda: _auto_allocate(
            request, d, self._customer(d["customer"]), rooms, created_by=request.user))


# ── customers (staff) ────────────────────────────────────────────────────
class CustomerSerializer(serializers.ModelSerializer):
    password = serializers.CharField(write_only=True, required=False, allow_blank=True, min_length=8)
    booking_count = serializers.IntegerField(read_only=True, default=0)
    organization = serializers.PrimaryKeyRelatedField(queryset=Organization.objects.all(), required=False,
                                                      allow_null=True)

    class Meta:
        model = User
        fields = ["id", "email", "full_name", "phone", "organization", "date_joined", "booking_count", "password"]
        read_only_fields = ["id", "date_joined"]


class CustomerViewSet(mixins.ListModelMixin, mixins.RetrieveModelMixin, mixins.CreateModelMixin,
                      mixins.UpdateModelMixin, viewsets.GenericViewSet):
    """Customers of the caller's organizations (accounts are separate per organization).

    Staff see their organizations' own customer accounts, platform accounts that have a booking,
    membership or registration with them, and (by exact email) any account they could serve.
    """

    serializer_class = CustomerSerializer
    http_method_names = ["get", "post", "patch", "head", "options"]
    search_fields = ["email", "full_name", "phone"]

    def _scope(self):
        scope = rbac.scope_for(self.request.user, "customers.manage")
        if scope.is_empty:
            raise PermissionDenied("You do not have permission to manage customers.")
        return scope

    def get_queryset(self):
        from django.db.models import Count

        if getattr(self, "swagger_fake_view", False):  # schema generation
            return User.objects.none()
        scope = self._scope()
        own = Q(organization__isnull=True) if scope.all else Q(organization_id__in=scope.member_org_ids)
        known = Q(bookings__in=Booking.objects.filter(scope.q("organization_id", "branch_id")))
        for extra in _customer_links:
            known |= extra(scope)
        email = (self.request.query_params.get("email") or "").strip()
        if scope.all:
            q = Q(email__iexact=email) if email else Q()
        elif email:
            # Exact email: this organization's account, or a platform account (walk-ins with a main-site login).
            q = Q(email__iexact=email) & (own | Q(organization__isnull=True))
        else:
            q = own | (known & Q(organization__isnull=True))
        return (User.objects.filter(is_active=True, is_superuser=False).filter(q).distinct()
                .annotate(booking_count=Count("bookings", distinct=True)).order_by("full_name"))

    def _target_organization(self, scope, requested):
        from apps.tenancy.context import current_organization

        site = current_organization()
        if site is not None:
            return site
        if requested is not None:
            if not scope.all and requested.id not in scope.member_org_ids:
                raise PermissionDenied("You cannot add customers to that organization.")
            return requested
        if not scope.all and len(scope.member_org_ids) == 1:
            from apps.organizations.models import Organization

            return Organization.objects.get(pk=next(iter(scope.member_org_ids)))
        if scope.all:
            return None  # platform account
        raise serializers.ValidationError({"organization": ["Choose the organization the customer belongs to."]})

    @transaction.atomic
    def perform_create(self, serializer):
        scope = self._scope()
        data = serializer.validated_data
        org = self._target_organization(scope, data.pop("organization", None))
        email = data["email"].strip().lower()
        if User.objects.filter(email__iexact=email, organization=org).exists():
            raise serializers.ValidationError(
                {"email": ["This customer already has an account. Search for it instead."]})
        password = data.pop("password", "") or None
        user = User.objects.create_user(**{**data, "email": email}, organization=org, password=password)
        if not password:
            user.set_unusable_password()
            user.save(update_fields=["password"])
        audit.record(self.request, "create_customer", user)
        serializer.instance = user

    def perform_update(self, serializer):
        for locked in ("password", "email", "organization"):
            serializer.validated_data.pop(locked, None)
        serializer.save()
        audit.record(self.request, "update_customer", serializer.instance)


_customer_links: list = []


def register_customer_link(fn) -> None:
    """Other modules (memberships, events) add `scope -> Q` filters that make a user a known customer."""
    if fn not in _customer_links:
        _customer_links.append(fn)
