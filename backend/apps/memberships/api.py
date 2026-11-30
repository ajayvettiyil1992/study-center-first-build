from django.db.models import Q
from django.shortcuts import get_object_or_404
from drf_spectacular.utils import extend_schema
from rest_framework import mixins, serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import NotFound, PermissionDenied
from rest_framework.permissions import AllowAny
from rest_framework.response import Response

from apps.accounts import rbac
from apps.accounts.models import User
from apps.audit import services as audit
from apps.availability.api import public_rooms
from apps.branches.models import Branch
from apps.core.idempotency import idempotent
from apps.core.viewsets import ScopedModelViewSet, ScopedQuerysetMixin, ScopedRelatedFieldsMixin
from apps.spaces.models import Seat

from . import services
from .models import Membership, MembershipPlan


def _error(exc: services.MembershipError) -> Response:
    if exc.code in ("conflict", "seat_unavailable"):
        return Response({"error": {"code": exc.code, "message": str(exc)}}, status=409)
    return Response({"error": {"code": "validation_error", "message": "Invalid input.",
                               "fields": {exc.field: [str(exc)]}}}, status=400)


class PlanSerializer(ScopedRelatedFieldsMixin, serializers.ModelSerializer):
    branch_name = serializers.CharField(source="branch.name", default=None, read_only=True)
    seat_category_name = serializers.CharField(source="seat_category.name", default=None, read_only=True)
    total = serializers.SerializerMethodField()

    scoped_related = {"organization": "memberships.manage", "branch": "memberships.manage",
                      "seat_category": "spaces.view"}

    class Meta:
        model = MembershipPlan
        fields = ["id", "organization", "branch", "branch_name", "name", "description", "seat_mode",
                  "seat_category", "seat_category_name", "duration_unit", "duration_count", "price", "currency",
                  "tax_percent", "total", "hours_quota", "daily_hours_limit", "max_pause_days", "is_active",
                  "is_public", "sort_order", "created_at"]
        read_only_fields = ["id", "created_at"]

    def get_total(self, obj):
        return str(services.price_for(obj)[2])

    def validate(self, attrs):
        get = lambda k: attrs.get(k, getattr(self.instance, k, None))  # noqa: E731
        org, branch, cat = get("organization"), get("branch"), get("seat_category")
        if branch and branch.organization_id != org.id:
            raise serializers.ValidationError({"branch": ["Branch belongs to another organization."]})
        if cat and cat.organization_id not in (None, org.id):
            raise serializers.ValidationError({"seat_category": ["Category belongs to another organization."]})
        if self.instance is None and "currency" not in self.initial_data and org is not None:
            from apps.tenancy.services import default_currency

            attrs["currency"] = default_currency(org.id)
        if get("seat_mode") == MembershipPlan.SeatMode.ASSIGNED and (get("hours_quota") or get("daily_hours_limit")):
            raise serializers.ValidationError({"hours_quota": ["Hour limits apply to flexible plans only."]})
        return attrs


class PlanViewSet(ScopedModelViewSet):
    queryset = MembershipPlan.objects.select_related("branch", "seat_category")
    serializer_class = PlanSerializer
    view_permission = "memberships.manage"
    manage_permission = "memberships.manage"
    filterset_fields = ["organization", "branch", "seat_mode", "is_active"]
    search_fields = ["name"]

    def target_from_data(self, data, instance=None):
        branch = data.get("branch", getattr(instance, "branch", None))
        org = data.get("organization", getattr(instance, "organization", None))
        return org.id, branch.id if branch else None

    def perform_destroy(self, instance):
        if instance.memberships.exists():
            from apps.core.exceptions import Conflict

            raise Conflict("This plan has members. Deactivate it instead.")
        super().perform_destroy(instance)


class PublicPlanViewSet(mixins.ListModelMixin, viewsets.GenericViewSet):
    """Plans offered at a public branch: `?branch=<id>` (required)."""

    permission_classes = [AllowAny]
    authentication_classes: list = []
    serializer_class = PlanSerializer
    pagination_class = None

    def get_queryset(self):
        from apps.tenancy.context import site_filter

        branch = Branch.objects.filter(site_filter("organization_id")).filter(
            pk=self.request.query_params.get("branch"), status="active", is_public=True,
        ).first() if self.request.query_params.get("branch") else None
        if branch is None:
            return MembershipPlan.objects.none()
        return MembershipPlan.objects.select_related("seat_category", "branch").filter(
            Q(branch=branch) | Q(branch__isnull=True, organization_id=branch.organization_id),
            is_active=True, is_public=True,
        ).order_by("sort_order", "price")


class MembershipSerializer(serializers.ModelSerializer):
    plan_detail = PlanSerializer(source="plan", read_only=True)
    branch_name = serializers.CharField(source="branch.name", read_only=True)
    seat_number = serializers.CharField(source="assigned_seat.seat_number", default=None, read_only=True)
    seat_room = serializers.CharField(source="assigned_seat.room.number", default=None, read_only=True)
    customer = serializers.SerializerMethodField()
    usage = serializers.SerializerMethodField()
    history = serializers.SerializerMethodField()

    class Meta:
        model = Membership
        fields = ["id", "reference", "plan", "plan_detail", "branch", "branch_name", "customer", "status",
                  "starts_at", "ends_at", "assigned_seat", "seat_number", "seat_room", "amount", "tax", "total",
                  "currency", "hold_expires_at", "paused_at", "paused_days_used", "renewed_from", "cancelled_at",
                  "notes", "usage", "history", "created_at"]

    def get_customer(self, obj):
        return {"id": str(obj.user_id), "email": obj.user.email, "full_name": obj.user.full_name}

    def get_usage(self, obj):
        if obj.plan.seat_mode != MembershipPlan.SeatMode.FLEXIBLE:
            return None
        used, _ = services._usage(obj)
        return {"hours_used": used, "hours_quota": obj.plan.hours_quota,
                "daily_hours_limit": obj.plan.daily_hours_limit}

    def get_history(self, obj):
        if not self.context.get("detail"):
            return None
        return [{"action": h.action, "from": h.from_status, "to": h.to_status, "starts_at": h.starts_at,
                 "ends_at": h.ends_at, "note": h.note, "at": h.created_at,
                 "actor": h.actor.email if h.actor_id else None} for h in obj.history.select_related("actor")]


class PurchaseSerializer(serializers.Serializer):
    plan = serializers.UUIDField()
    branch = serializers.UUIDField()
    start_date = serializers.DateField()
    seat = serializers.UUIDField(required=False, allow_null=True)


class StaffPurchaseSerializer(PurchaseSerializer):
    customer = serializers.UUIDField()


class NoteSerializer(serializers.Serializer):
    note = serializers.CharField(required=False, allow_blank=True, max_length=255, default="")


class ExtendSerializer(serializers.Serializer):
    days = serializers.IntegerField(min_value=1, max_value=365)
    reason = serializers.CharField(max_length=255)


QS = Membership.objects.select_related("plan__seat_category", "plan__branch", "branch", "user",
                                       "assigned_seat__room", "allocation")


def _start(branch, d):
    import zoneinfo
    from datetime import datetime, time

    return datetime.combine(d, time.min, tzinfo=zoneinfo.ZoneInfo(branch.timezone))


class MembershipActionsMixin:
    staff = False

    def _ok(self, m, code=200):
        return Response(MembershipSerializer(QS.get(pk=m.pk), context={"detail": True}).data, status=code)

    def _guard(self, m):
        if self.staff and not rbac.has_perm(self.request.user, "memberships.manage", *m.get_scope_ids()):
            raise PermissionDenied()

    def _run(self, request, name, fn):
        m = self.get_object()
        self._guard(m)
        s = NoteSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        try:
            result = fn(m, s.validated_data["note"])
        except services.MembershipError as exc:
            return _error(exc)
        audit.record(request, f"membership_{name}", result)
        return self._ok(result, 201 if name == "renew" else 200)

    @extend_schema(request=NoteSerializer, responses={200: MembershipSerializer})
    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        return self._run(request, "cancel", lambda m, n: services.cancel(m, actor=request.user, reason=n))

    @extend_schema(request=NoteSerializer, responses={201: MembershipSerializer})
    @action(detail=True, methods=["post"])
    def renew(self, request, pk=None):
        return self._run(request, "renew", lambda m, n: services.renew(m, actor=request.user))

    @extend_schema(request=NoteSerializer, responses={200: MembershipSerializer})
    @action(detail=True, methods=["post"])
    def pause(self, request, pk=None):
        return self._run(request, "pause", lambda m, n: services.pause(m, actor=request.user, note=n))

    @extend_schema(request=NoteSerializer, responses={200: MembershipSerializer})
    @action(detail=True, methods=["post"])
    def resume(self, request, pk=None):
        return self._run(request, "resume", lambda m, n: services.resume(m, actor=request.user, note=n))


def _purchase(request, d, customer, seat_qs, created_by=None):
    branch = Branch.objects.filter(pk=d["branch"]).first()
    plan = MembershipPlan.objects.filter(pk=d["plan"]).select_related("seat_category").first()
    if branch is None or plan is None:
        raise NotFound()
    seat = None
    if d.get("seat"):
        seat = seat_qs.filter(pk=d["seat"]).first()
        if seat is None:
            raise NotFound("Seat not found.")
    try:
        m = services.purchase(customer=customer, plan=plan, branch=branch, start=_start(branch, d["start_date"]),
                              seat=seat, created_by=created_by)
    except services.MembershipError as exc:
        return _error(exc)
    audit.record(request, "membership_purchase", m, {"plan": str(plan.id), "total": str(m.total)})
    return Response(MembershipSerializer(QS.get(pk=m.pk), context={"detail": True}).data,
                    status=status.HTTP_201_CREATED)


class MyMembershipViewSet(MembershipActionsMixin, mixins.ListModelMixin, mixins.RetrieveModelMixin,
                          viewsets.GenericViewSet):
    serializer_class = MembershipSerializer
    filterset_fields = ["status", "branch"]

    def get_queryset(self):
        if getattr(self, "swagger_fake_view", False):  # schema generation
            return Membership.objects.none()
        return QS.filter(user=self.request.user)

    def get_serializer_context(self):
        return {**super().get_serializer_context(), "detail": self.action == "retrieve"}

    @extend_schema(request=PurchaseSerializer, responses={201: MembershipSerializer})
    def create(self, request):
        s = PurchaseSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        d = s.validated_data
        from apps.tenancy.context import site_filter

        if not Branch.objects.filter(site_filter("organization_id")).filter(
                pk=d["branch"], status="active", is_public=True).exists():
            raise NotFound()
        plan = get_object_or_404(MembershipPlan, pk=d["plan"])
        if not plan.is_public:
            raise NotFound()
        seats = Seat.objects.filter(room__in=public_rooms())
        return idempotent(request, "my-memberships.create", lambda: _purchase(request, d, request.user, seats))

    @extend_schema(request=NoteSerializer, responses={200: MembershipSerializer})
    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        m = self.get_object()
        if m.status != Membership.Status.PENDING_PAYMENT:
            return Response({"error": {"code": "conflict", "message": "Please contact the study center to cancel "
                                                                      "an active membership."}}, status=409)
        return super().cancel(request, pk)


class MembershipViewSet(MembershipActionsMixin, ScopedQuerysetMixin, mixins.ListModelMixin, mixins.RetrieveModelMixin,
                        viewsets.GenericViewSet):
    queryset = QS
    serializer_class = MembershipSerializer
    view_permission = "memberships.manage"
    staff = True
    filterset_fields = ["status", "branch", "plan", "user"]
    search_fields = ["reference", "user__email", "user__full_name", "assigned_seat__seat_number"]
    ordering_fields = ["starts_at", "ends_at", "created_at"]

    def get_serializer_context(self):
        return {**super().get_serializer_context(), "detail": self.action == "retrieve"}

    @extend_schema(request=StaffPurchaseSerializer, responses={201: MembershipSerializer})
    def create(self, request):
        s = StaffPurchaseSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        d = s.validated_data
        branch = Branch.objects.filter(pk=d["branch"]).first()
        if branch is None or not rbac.has_perm(request.user, "memberships.manage", branch.organization_id, branch.id):
            raise NotFound()
        customer = User.objects.filter(pk=d["customer"], is_active=True).first()
        if customer is None:
            raise NotFound("Customer not found.")
        seats = Seat.objects.filter(branch=branch)
        return idempotent(request, "memberships.create",
                          lambda: _purchase(request, d, customer, seats, created_by=request.user))

    @extend_schema(request=ExtendSerializer, responses={200: MembershipSerializer})
    @action(detail=True, methods=["post"])
    def extend(self, request, pk=None):
        m = self.get_object()
        self._guard(m)
        s = ExtendSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        try:
            m = services.extend(m, days=s.validated_data["days"], actor=request.user,
                                reason=s.validated_data["reason"])
        except services.MembershipError as exc:
            return _error(exc)
        audit.record(request, "membership_extend", m, {"days": s.validated_data["days"]})
        return self._ok(m)
