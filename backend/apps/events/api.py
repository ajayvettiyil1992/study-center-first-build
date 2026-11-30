from django.db.models import Count, Q
from django.shortcuts import get_object_or_404
from django.utils import timezone
from drf_spectacular.utils import extend_schema
from rest_framework import mixins, serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import NotFound, PermissionDenied
from rest_framework.permissions import AllowAny
from rest_framework.response import Response

from apps.accounts import rbac
from apps.accounts.models import User
from apps.audit import services as audit
from apps.core.exceptions import Conflict
from apps.core.idempotency import idempotent
from apps.core.viewsets import ScopedModelViewSet, ScopedQuerysetMixin, ScopedRelatedFieldsMixin
from apps.layouts.models import TemplateVersion
from apps.spaces.api import CatalogViewSetMixin
from apps.spaces.models import Room

from . import services
from .models import Event, EventCategory, EventRegistration, EventTemplate, EventTemplateVersion, SeatSelection


def _error(exc: services.EventError) -> Response:
    if exc.code in ("conflict", "room_unavailable"):
        body = {"code": exc.code, "message": str(exc)}
        if exc.conflicts:
            body["conflicts"] = exc.conflicts
        return Response({"error": body}, status=409)
    return Response({"error": {"code": "validation_error", "message": "Invalid input.",
                               "fields": {exc.field: [str(exc)]}}}, status=400)


# ── categories ───────────────────────────────────────────────────────────
class CategorySerializer(ScopedRelatedFieldsMixin, serializers.ModelSerializer):
    scoped_related = {"organization": "events.manage"}

    class Meta:
        model = EventCategory
        fields = ["id", "organization", "code", "name", "color"]
        validators = []

    def validate(self, attrs):
        org = attrs.get("organization", getattr(self.instance, "organization", None))
        code = attrs.get("code", getattr(self.instance, "code", None))
        clash = EventCategory.objects.filter(organization=org, code=code)
        if self.instance:
            clash = clash.exclude(pk=self.instance.pk)
        if clash.exists():
            raise serializers.ValidationError({"code": ["A category with this code already exists."]})
        return attrs


class CategoryViewSet(CatalogViewSetMixin, ScopedModelViewSet):
    queryset = EventCategory.objects.all()
    serializer_class = CategorySerializer
    view_permission = "events.view"
    manage_permission = "events.manage"
    search_fields = ["name", "code"]

    def perform_destroy(self, instance):
        if instance.events.exists():
            raise Conflict("Events use this category.")
        super().perform_destroy(instance)


# ── templates ────────────────────────────────────────────────────────────
class TemplateVersionSerializer(serializers.ModelSerializer):
    category = serializers.PrimaryKeyRelatedField(queryset=EventCategory.objects.all(), required=False,
                                                  allow_null=True)
    seating_template_version = serializers.PrimaryKeyRelatedField(queryset=TemplateVersion.objects.all(),
                                                                  required=False, allow_null=True)
    seating_template_name = serializers.SerializerMethodField()
    category_name = serializers.CharField(source="category.name", default=None, read_only=True)

    class Meta:
        model = EventTemplateVersion
        fields = ["id", "version_number", "category", "category_name", "title", "description", "duration_minutes",
                  "capacity", "price", "currency", "tax_percent", "seat_selection", "seating_template_version",
                  "seating_template_name", "registration_opens_days_before", "registration_closes_minutes_before",
                  "notes", "created_at"]
        read_only_fields = ["id", "version_number", "created_at"]

    def get_seating_template_name(self, obj):
        stv = obj.seating_template_version
        return f"{stv.template.name} v{stv.version_number}" if stv else None


class EventTemplateSerializer(ScopedRelatedFieldsMixin, serializers.ModelSerializer):
    current = TemplateVersionSerializer(source="current_version", read_only=True)
    version = TemplateVersionSerializer(write_only=True, required=False)
    usage_count = serializers.IntegerField(read_only=True, default=0)
    branch_name = serializers.CharField(source="branch.name", default=None, read_only=True)

    scoped_related = {"organization": "templates.manage", "branch": "templates.manage"}

    class Meta:
        model = EventTemplate
        fields = ["id", "organization", "branch", "branch_name", "name", "description", "is_active", "current",
                  "version", "usage_count", "created_at", "updated_at"]
        read_only_fields = ["id", "created_at", "updated_at"]

    def validate(self, attrs):
        org = attrs.get("organization", getattr(self.instance, "organization", None))
        branch = attrs.get("branch", getattr(self.instance, "branch", None))
        if branch and branch.organization_id != org.id:
            raise serializers.ValidationError({"branch": ["Branch belongs to another organization."]})
        if self.instance is None and not attrs.get("version"):
            raise serializers.ValidationError({"version": ["The template settings are required."]})
        if self.instance is not None and "version" in attrs:
            raise serializers.ValidationError({"version": ["Add a new version to change the settings."]})
        v = attrs.get("version") or {}
        _check_version(v, org)
        return attrs

    def create(self, validated_data):
        version = validated_data.pop("version")
        template = EventTemplate.objects.create(**validated_data)
        services.add_template_version(template, version, self.context["request"].user, "Initial version")
        return template


def _check_version(v: dict, org) -> None:
    cat = v.get("category")
    if cat and cat.organization_id not in (None, getattr(org, "id", None)):
        raise serializers.ValidationError({"version": ["Category belongs to another organization."]})
    stv = v.get("seating_template_version")
    if stv and stv.template.organization_id not in (None, getattr(org, "id", None)):
        raise serializers.ValidationError({"version": ["Seating template belongs to another organization."]})


class EventTemplateViewSet(ScopedModelViewSet):
    queryset = EventTemplate.objects.select_related("current_version__category", "branch",
                                                    "current_version__seating_template_version__template")
    serializer_class = EventTemplateSerializer
    view_permission = "events.view"
    manage_permission = "templates.manage"
    filterset_fields = ["organization", "branch", "is_active"]
    search_fields = ["name"]

    def get_queryset(self):
        return super().get_queryset().annotate(usage_count=Count("versions__events", distinct=True))

    def target_from_data(self, data, instance=None):
        branch = data.get("branch", getattr(instance, "branch", None))
        org = data.get("organization", getattr(instance, "organization", None))
        return org.id, branch.id if branch else None

    def perform_destroy(self, instance):
        if services.template_in_use(instance):
            raise Conflict("Events were created from this template. Deactivate it instead.")
        self.require(self.manage_permission, *instance.get_scope_ids())
        audit.record(self.request, "delete", instance)
        instance.current_version = None
        instance.save(update_fields=["current_version"])
        instance.delete()

    @extend_schema(request=TemplateVersionSerializer, responses={201: TemplateVersionSerializer})
    @action(detail=True, methods=["get", "post"])
    def versions(self, request, pk=None):
        template = self.get_object()
        if request.method == "GET":
            return Response(TemplateVersionSerializer(template.versions.all(), many=True).data)
        self.require(self.manage_permission, *template.get_scope_ids())
        s = TemplateVersionSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        _check_version(s.validated_data, template.organization)
        v = services.add_template_version(template, s.validated_data, request.user, s.validated_data.get("notes", ""))
        audit.record(request, "new_event_template_version", template, {"version": v.version_number})
        return Response(TemplateVersionSerializer(v).data, status=201)


# ── events ───────────────────────────────────────────────────────────────
class EventSerializer(serializers.ModelSerializer):
    room = serializers.PrimaryKeyRelatedField(queryset=Room.objects.all())
    category = serializers.PrimaryKeyRelatedField(queryset=EventCategory.objects.all(), required=False,
                                                  allow_null=True)
    branch_name = serializers.CharField(source="branch.name", read_only=True)
    room_label = serializers.SerializerMethodField()
    category_name = serializers.CharField(source="category.name", default=None, read_only=True)
    category_color = serializers.CharField(source="category.color", default=None, read_only=True)
    template = serializers.SerializerMethodField()
    layout = serializers.SerializerMethodField()
    registered = serializers.IntegerField(read_only=True, default=0)
    capacity_effective = serializers.SerializerMethodField()
    total_price = serializers.SerializerMethodField()

    class Meta:
        model = Event
        fields = ["id", "reference", "branch", "branch_name", "room", "room_label", "category", "category_name",
                  "category_color", "template", "title", "description", "starts_at", "ends_at", "capacity",
                  "capacity_effective", "registered", "price", "currency", "tax_percent", "total_price",
                  "seat_selection", "status", "registration_opens_at", "registration_closes_at", "is_public",
                  "layout", "published_at", "cancelled_at", "cancel_reason", "created_at"]
        read_only_fields = ["id", "reference", "branch", "status", "published_at", "cancelled_at", "cancel_reason",
                            "created_at"]

    def get_room_label(self, obj):
        return f"{obj.room.number} · {obj.room.name}"

    def get_template(self, obj):
        tv = obj.template_version
        return {"id": str(tv.template_id), "name": tv.template.name, "version_number": tv.version_number} if tv \
            else None

    def get_layout(self, obj):
        lay = getattr(obj, "layout", None)
        return {"source": lay.source, "source_label": lay.source_label, "seat_count": lay.seat_count} if lay else None

    def get_capacity_effective(self, obj):
        return services.effective_capacity(obj)

    def get_total_price(self, obj):
        return str((obj.price + obj.price * obj.tax_percent / 100).quantize(services.CENT))


class FromTemplateSerializer(serializers.Serializer):
    template = serializers.UUIDField()
    version_number = serializers.IntegerField(required=False, min_value=1)
    room = serializers.UUIDField()
    starts_at = serializers.DateTimeField()
    title = serializers.CharField(required=False, max_length=200)
    capacity = serializers.IntegerField(required=False, min_value=1)


class CancelSerializer(serializers.Serializer):
    reason = serializers.CharField(max_length=255)


def _registered():
    now = timezone.now()
    return Count("registrations", filter=Q(registrations__status="confirmed")
                 | Q(registrations__status="pending_payment", registrations__hold_expires_at__gt=now), distinct=True)


EVENT_QS = Event.objects.select_related("branch", "room", "category", "template_version__template", "layout")

EDITABLE = ("title", "description", "category", "starts_at", "ends_at", "capacity", "price", "currency",
            "tax_percent", "seat_selection", "registration_opens_at", "registration_closes_at", "is_public")


class EventViewSet(ScopedModelViewSet):
    queryset = EVENT_QS
    serializer_class = EventSerializer
    view_permission = "events.view"
    manage_permission = "events.manage"
    filterset_fields = ["branch", "room", "status", "category", "is_public"]
    search_fields = ["title", "reference"]
    ordering_fields = ["starts_at", "created_at", "title"]

    def get_queryset(self):
        return super().get_queryset().annotate(registered=_registered())

    def _room(self, room_id):
        scope = rbac.scope_for(self.request.user, "events.manage")
        room = Room.objects.filter(pk=room_id).filter(scope.q(Room.scope_org_field, Room.scope_branch_field)).first()
        if room is None:
            raise NotFound("Room not found.")
        return room

    def _check_category(self, cat, room):
        if cat and cat.organization_id not in (None, room.branch.organization_id):
            raise serializers.ValidationError({"category": ["Category belongs to another organization."]})

    def create(self, request):
        s = self.get_serializer(data=request.data)
        s.is_valid(raise_exception=True)
        d = dict(s.validated_data)
        room = self._room(d.pop("room").id)
        self._check_category(d.get("category"), room)
        if "currency" not in request.data:
            from apps.tenancy.services import default_currency

            d["currency"] = default_currency(room.branch.organization_id)
        try:
            event = services.create_event(room=room, data={k: d[k] for k in EDITABLE if k in d}, user=request.user)
        except services.EventError as exc:
            return _error(exc)
        audit.record(request, "create", event)
        return Response(self.get_serializer(self.get_queryset().get(pk=event.pk)).data, status=201)

    def update(self, request, pk=None, partial=False):
        event = self.get_object()
        self.require(self.manage_permission, *event.get_scope_ids())
        s = self.get_serializer(event, data=request.data, partial=True)
        s.is_valid(raise_exception=True)
        d = {k: v for k, v in s.validated_data.items() if k in EDITABLE}
        self._check_category(d.get("category"), event.room)
        if "room" in s.validated_data and s.validated_data["room"] != event.room:
            return _error(services.EventError("The room cannot be changed. Create a new event.", code="conflict"))
        try:
            event = services.update_event(event, d)
        except services.EventError as exc:
            return _error(exc)
        audit.record(request, "update", event)
        return Response(self.get_serializer(self.get_queryset().get(pk=event.pk)).data)

    def partial_update(self, request, pk=None):
        return self.update(request, pk, partial=True)

    def perform_destroy(self, instance):
        if instance.status != Event.Status.DRAFT:
            raise Conflict("Only draft events can be deleted. Cancel published events instead.")
        self.require(self.manage_permission, *instance.get_scope_ids())
        audit.record(self.request, "delete", instance)
        instance.delete()

    def _act(self, request, name, fn):
        event = self.get_object()
        self.require(self.manage_permission, *event.get_scope_ids())
        try:
            event = fn(event)
        except services.EventError as exc:
            return _error(exc)
        audit.record(request, f"event_{name}", event)
        return Response(self.get_serializer(self.get_queryset().get(pk=event.pk)).data)

    @extend_schema(request=None, responses={200: EventSerializer})
    @action(detail=True, methods=["post"])
    def publish(self, request, pk=None):
        return self._act(request, "publish", lambda e: services.publish(e, request.user))

    @extend_schema(request=None, responses={200: EventSerializer})
    @action(detail=True, methods=["post"], url_path="close-registration")
    def close_registration(self, request, pk=None):
        return self._act(request, "close_registration", lambda e: services.set_registration(e, False))

    @extend_schema(request=None, responses={200: EventSerializer})
    @action(detail=True, methods=["post"], url_path="reopen-registration")
    def reopen_registration(self, request, pk=None):
        return self._act(request, "reopen_registration", lambda e: services.set_registration(e, True))

    @extend_schema(request=CancelSerializer, responses={200: EventSerializer})
    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        s = CancelSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        return self._act(request, "cancel", lambda e: services.cancel(e, actor=request.user,
                                                                       reason=s.validated_data["reason"]))

    @extend_schema(request=FromTemplateSerializer, responses={201: EventSerializer})
    @action(detail=False, methods=["post"], url_path="from-template")
    def from_template(self, request):
        s = FromTemplateSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        d = s.validated_data
        room = self._room(d["room"])
        template = EventTemplate.objects.filter(pk=d["template"], organization_id=room.branch.organization_id).filter(
            Q(branch__isnull=True) | Q(branch_id=room.branch_id)).first()
        if template is None:
            raise NotFound("Template not found.")
        tv = (template.versions.filter(version_number=d["version_number"]).first() if d.get("version_number")
              else template.current_version)
        if tv is None:
            raise NotFound("Template version not found.")
        try:
            event = services.from_template(template_version=tv, room=room, starts_at=d["starts_at"],
                                           user=request.user,
                                           overrides={"title": d.get("title"), "capacity": d.get("capacity")})
        except services.EventError as exc:
            return _error(exc)
        audit.record(request, "create_event_from_template", event, {"template": str(template.id),
                                                                     "version": tv.version_number})
        return Response(self.get_serializer(self.get_queryset().get(pk=event.pk)).data, status=201)

    @extend_schema(responses={200: dict})
    @action(detail=True, methods=["get", "post"])
    def registrations(self, request, pk=None):
        event = self.get_object()
        if request.method == "POST":  # staff registers a customer
            if not rbac.has_perm(request.user, "events.manage", *event.get_scope_ids()):
                raise PermissionDenied()
            customer = User.objects.filter(pk=request.data.get("customer"), is_active=True).first()
            if customer is None:
                raise NotFound("Customer not found.")
            try:
                reg = services.register(event, customer, seat_object_id=request.data.get("seat") or None,
                                        created_by=request.user)
            except services.EventError as exc:
                return _error(exc)
            audit.record(request, "event_register_customer", reg.event, {"registration": reg.reference})
            return Response(RegistrationSerializer(reg).data, status=201)
        regs = event.registrations.select_related("user").order_by("status", "seat_number", "created_at")
        return Response(RegistrationSerializer(regs, many=True).data)

    @extend_schema(responses={200: dict})
    @action(detail=True, methods=["get"], url_path="seating")
    def seating(self, request, pk=None):
        return Response(seating_payload(self.get_object()))


def seating_payload(event: Event) -> dict:
    lay = getattr(event, "layout", None)
    taken = services.taken_seat_ids(event)
    return {"document": lay.document if lay else None, "source_label": lay.source_label if lay else "",
            "seat_selection": event.seat_selection, "taken": sorted(taken)}


# ── registrations ────────────────────────────────────────────────────────
class RegistrationSerializer(serializers.ModelSerializer):
    event_title = serializers.CharField(source="event.title", read_only=True)
    event_starts_at = serializers.DateTimeField(source="event.starts_at", read_only=True)
    event_ends_at = serializers.DateTimeField(source="event.ends_at", read_only=True)
    event_status = serializers.CharField(source="event.status", read_only=True)
    branch_name = serializers.CharField(source="event.branch.name", read_only=True)
    room_label = serializers.SerializerMethodField()
    customer = serializers.SerializerMethodField()

    class Meta:
        model = EventRegistration
        fields = ["id", "reference", "event", "event_title", "event_starts_at", "event_ends_at", "event_status",
                  "branch_name", "room_label", "customer", "status", "seat_object_id", "seat_number", "amount",
                  "tax", "total", "currency", "hold_expires_at", "confirmed_at", "cancelled_at", "created_at"]

    def get_room_label(self, obj):
        return f"{obj.event.room.number} · {obj.event.room.name}"

    def get_customer(self, obj):
        return {"id": str(obj.user_id), "email": obj.user.email, "full_name": obj.user.full_name}


class RegisterSerializer(serializers.Serializer):
    event = serializers.UUIDField()
    seat = serializers.CharField(required=False, allow_blank=True, max_length=64)


REG_QS = EventRegistration.objects.select_related("event__branch", "event__room", "user")


def public_events():
    from apps.tenancy.context import site_filter

    return EVENT_QS.filter(site_filter("organization_id")).filter(
        is_public=True, branch__status="active", branch__is_public=True,
                           status__in=[Event.Status.PUBLISHED, Event.Status.REGISTRATION_CLOSED,
                                       Event.Status.ONGOING]).annotate(registered=_registered())


class PublicEventViewSet(mixins.ListModelMixin, mixins.RetrieveModelMixin, viewsets.GenericViewSet):
    permission_classes = [AllowAny]
    authentication_classes: list = []
    serializer_class = EventSerializer
    filterset_fields = ["branch", "category"]
    search_fields = ["title", "description"]

    def get_queryset(self):
        qs = public_events()
        if self.action == "list":
            qs = qs.filter(ends_at__gt=timezone.now())
        return qs.order_by("starts_at")

    @action(detail=True, methods=["get"])
    def seating(self, request, pk=None):
        return Response(seating_payload(self.get_object()))


class MyRegistrationViewSet(mixins.ListModelMixin, mixins.RetrieveModelMixin, viewsets.GenericViewSet):
    serializer_class = RegistrationSerializer
    filterset_fields = ["status", "event"]

    def get_queryset(self):
        if getattr(self, "swagger_fake_view", False):  # schema generation
            return EventRegistration.objects.none()
        return REG_QS.filter(user=self.request.user).order_by("-event__starts_at")

    @extend_schema(request=RegisterSerializer, responses={201: RegistrationSerializer})
    def create(self, request):
        s = RegisterSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        event = get_object_or_404(public_events(), pk=s.validated_data["event"])

        def run():
            seat = s.validated_data.get("seat") or None
            if seat and event.seat_selection != SeatSelection.CHOOSE:
                seat = None
            try:
                reg = services.register(event, request.user, seat_object_id=seat)
            except services.EventError as exc:
                return _error(exc)
            audit.record(request, "event_register", event, {"registration": reg.reference})
            return Response(RegistrationSerializer(REG_QS.get(pk=reg.pk)).data, status=status.HTTP_201_CREATED)

        return idempotent(request, "my-registrations.create", run)

    @extend_schema(request=None, responses={200: dict})
    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        reg = self.get_object()
        try:
            reg, percent = services.cancel_registration(reg, actor=request.user, reason="Cancelled by attendee")
        except services.EventError as exc:
            return _error(exc)
        return Response({"registration": RegistrationSerializer(REG_QS.get(pk=reg.pk)).data,
                         "refund_percent": percent})


class RegistrationViewSet(ScopedQuerysetMixin, mixins.ListModelMixin, viewsets.GenericViewSet):
    """Staff: all registrations in scope, with a cancel action (full refund by default)."""

    queryset = REG_QS
    serializer_class = RegistrationSerializer
    view_permission = "events.view"
    filterset_fields = ["status", "event", "user"]
    search_fields = ["reference", "user__email", "user__full_name"]

    def scope_filter(self, scope):
        return scope.q("event__organization_id", "event__branch_id")

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        reg = get_object_or_404(self.get_queryset(), pk=pk)
        if not rbac.has_perm(request.user, "events.manage", *reg.event.get_scope_ids()):
            raise PermissionDenied()
        percent = request.data.get("refund_percent", 100)
        try:
            reg, percent = services.cancel_registration(reg, actor=request.user, reason="Cancelled by staff",
                                                        refund_percent=int(percent), force=True)
        except services.EventError as exc:
            return _error(exc)
        audit.record(request, "event_registration_cancel", reg.event, {"registration": reg.reference})
        return Response({"registration": RegistrationSerializer(REG_QS.get(pk=reg.pk)).data,
                         "refund_percent": percent})
