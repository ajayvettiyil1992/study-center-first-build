from decimal import Decimal

from django.db import transaction
from django.db.models import Count, Exists, F, OuterRef, Q
from drf_spectacular.utils import extend_schema
from rest_framework import serializers, status
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied
from rest_framework.response import Response

from apps.audit import services as audit
from apps.core.exceptions import Conflict
from apps.core.viewsets import ImmutableParentMixin, ScopedModelViewSet, ScopedRelatedFieldsMixin
from apps.layouts.models import Layout

from .models import Facility, Floor, Room, Seat, SeatCategory, StudyZone
from .numbering import SCHEMES, NumberingPattern, generate_grid


def room_is_designed(room) -> bool:
    """True once a floor-plan layout exists: the designer then owns the room's seat inventory."""
    return room is not None and Layout.objects.filter(room=room).exists()

# ── Catalogue: facilities & seat categories ─────────────────────────────


class CatalogViewSetMixin:
    """Org catalogue rows + read-only platform (organization=NULL) rows."""

    def scope_filter(self, scope):
        return super().scope_filter(scope) | Q(organization__isnull=True)

    def target_from_data(self, data, instance=None):
        org = data.get("organization", getattr(instance, "organization", None))
        if org is None:
            if not self.request.user.is_superuser:
                raise PermissionDenied("Platform-wide entries can only be managed by platform administrators.")
            return None, None
        return org.id, None


class FacilitySerializer(ImmutableParentMixin, ScopedRelatedFieldsMixin, serializers.ModelSerializer):
    scoped_related = {"organization": "spaces.manage"}
    immutable_fields = ("organization",)

    class Meta:
        model = Facility
        fields = ["id", "organization", "code", "name", "icon", "applies_to", "created_at"]
        read_only_fields = ["id", "created_at"]
        validators = []

    def validate(self, attrs):
        attrs = super().validate(attrs)
        org = attrs.get("organization", getattr(self.instance, "organization", None))
        code = attrs.get("code", getattr(self.instance, "code", None))
        clash = Facility.objects.filter(organization=org, code=code)
        if self.instance:
            clash = clash.exclude(pk=self.instance.pk)
        if clash.exists():
            raise serializers.ValidationError({"code": ["A facility with this code already exists."]})
        return attrs


class FacilityViewSet(CatalogViewSetMixin, ScopedModelViewSet):
    queryset = Facility.objects.all()
    serializer_class = FacilitySerializer
    view_permission = "spaces.view"
    manage_permission = "spaces.manage"
    filterset_fields = ["organization", "applies_to"]
    search_fields = ["name", "code"]
    ordering_fields = ["name"]


class SeatCategorySerializer(ImmutableParentMixin, ScopedRelatedFieldsMixin, serializers.ModelSerializer):
    branch_name = serializers.CharField(source="branch.name", default=None, read_only=True)
    seat_count = serializers.SerializerMethodField()
    scoped_related = {"organization": "spaces.manage", "branch": "spaces.manage"}
    immutable_fields = ("organization",)

    class Meta:
        model = SeatCategory
        fields = [
            "id", "organization", "branch", "branch_name", "code", "name", "description", "is_premium", "color",
            "sort_order", "seat_count", "created_at",
        ]
        read_only_fields = ["id", "created_at"]
        validators = []

    def validate_color(self, value):
        import re

        if not re.fullmatch(r"#[0-9a-fA-F]{6}", value):
            raise serializers.ValidationError("Use a hex colour like #22c55e.")
        return value

    def validate(self, attrs):
        attrs = super().validate(attrs)
        org = attrs.get("organization", getattr(self.instance, "organization", None))
        code = attrs.get("code", getattr(self.instance, "code", None))
        clash = SeatCategory.objects.filter(organization=org, code=code)
        if self.instance:
            clash = clash.exclude(pk=self.instance.pk)
        if clash.exists():
            raise serializers.ValidationError({"code": ["A category with this code already exists."]})
        branch = attrs.get("branch", getattr(self.instance, "branch", None))
        if branch is not None:
            if org is None or branch.organization_id != org.id:
                raise serializers.ValidationError({"branch": ["The branch belongs to another organization."]})
            if self.instance and self.instance.seats.filter(deleted_at__isnull=True).exclude(branch=branch).exists():
                raise serializers.ValidationError({"branch": [
                    "Seats in other branches use this category. Move them to another category first."]})
        return attrs

    def get_seat_count(self, obj):
        return obj.seats.filter(deleted_at__isnull=True).count()


class SeatCategoryViewSet(CatalogViewSetMixin, ScopedModelViewSet):
    queryset = SeatCategory.objects.all()
    serializer_class = SeatCategorySerializer
    view_permission = "spaces.view"
    manage_permission = "spaces.manage"
    filterset_fields = ["organization", "branch", "is_premium"]
    search_fields = ["name", "code"]
    ordering_fields = ["sort_order", "name"]

    def get_queryset(self):
        qs = super().get_queryset().select_related("branch")
        # ?for_branch=<id>: the categories a seat in that branch can use (organisation-wide ones and its own)
        branch = self.request.query_params.get("for_branch")
        if branch:
            qs = qs.filter(Q(branch__isnull=True) | Q(branch_id=branch))
        return qs

    def perform_destroy(self, instance):
        if instance.seats.filter(deleted_at__isnull=True).exists():
            raise Conflict("This category is used by existing seats. Reassign them first.")
        super().perform_destroy(instance)


# ── Floors ───────────────────────────────────────────────────────────────


class FloorSerializer(ImmutableParentMixin, ScopedRelatedFieldsMixin, serializers.ModelSerializer):
    branch_name = serializers.CharField(source="branch.name", read_only=True)
    room_count = serializers.IntegerField(read_only=True)

    scoped_related = {"branch": "spaces.manage"}
    immutable_fields = ("branch",)

    class Meta:
        model = Floor
        fields = ["id", "branch", "branch_name", "name", "level", "description", "booking_units", "room_count",
                  "created_at"]
        read_only_fields = ["id", "created_at"]

    def validate_booking_units(self, value):
        from .models import BOOKING_UNITS

        if not isinstance(value, list) or any(u not in BOOKING_UNITS for u in value):
            raise serializers.ValidationError(f"Choose from: {', '.join(BOOKING_UNITS)}.")
        if not value:
            raise serializers.ValidationError("A floor needs at least one booking type.")
        return [u for u in BOOKING_UNITS if u in value]

    def validate(self, attrs):
        attrs = super().validate(attrs)
        branch = attrs.get("branch", getattr(self.instance, "branch", None))
        level = attrs.get("level", getattr(self.instance, "level", None))
        clash = Floor.objects.filter(branch=branch, level=level)
        if self.instance:
            clash = clash.exclude(pk=self.instance.pk)
        if clash.exists():
            raise serializers.ValidationError({"level": ["This branch already has a floor at this level."]})
        return attrs


class FloorViewSet(ScopedModelViewSet):
    queryset = Floor.objects.select_related("branch").annotate(
        room_count=Count("rooms", filter=Q(rooms__deleted_at__isnull=True))
    ).order_by("branch__name", "level")
    serializer_class = FloorSerializer
    view_permission = "spaces.view"
    manage_permission = "spaces.manage"
    filterset_fields = ["branch"]
    search_fields = ["name"]
    ordering_fields = ["level", "name"]


# ── Rooms ────────────────────────────────────────────────────────────────


class RoomSerializer(ImmutableParentMixin, ScopedRelatedFieldsMixin, serializers.ModelSerializer):
    branch = serializers.UUIDField(source="branch_id", read_only=True)
    branch_name = serializers.CharField(source="branch.name", read_only=True)
    floor_name = serializers.CharField(source="floor.name", read_only=True)
    facilities = serializers.PrimaryKeyRelatedField(many=True, queryset=Facility.objects.all(), required=False)
    seat_count = serializers.IntegerField(read_only=True)
    has_layout = serializers.BooleanField(read_only=True, default=False)
    layout_version = serializers.IntegerField(read_only=True, default=None)

    scoped_related = {"floor": "spaces.manage", "facilities": "spaces.view"}
    immutable_fields = ("floor",)

    class Meta:
        model = Room
        fields = [
            "id", "branch", "branch_name", "floor", "floor_name", "name", "number", "category", "length",
            "width", "height", "unit", "capacity", "status", "description", "facilities", "seat_count",
            "has_layout", "layout_version", "created_at", "updated_at",
        ]
        read_only_fields = ["id", "created_at", "updated_at"]

    def validate(self, attrs):
        attrs = super().validate(attrs)
        floor = attrs.get("floor", getattr(self.instance, "floor", None))
        number = attrs.get("number", getattr(self.instance, "number", None))
        clash = Room.objects.filter(floor=floor, number=number)
        if self.instance:
            clash = clash.exclude(pk=self.instance.pk)
        if clash.exists():
            raise serializers.ValidationError({"number": ["A room with this number already exists on this floor."]})
        org_id = floor.branch.organization_id
        for facility in attrs.get("facilities", []):
            if facility.organization_id not in (None, org_id):
                raise serializers.ValidationError({"facilities": ["Facility belongs to another organization."]})
        return attrs


class RoomViewSet(ScopedModelViewSet):
    queryset = (
        Room.objects.select_related("branch", "floor")
        .prefetch_related("facilities")
        .annotate(
            seat_count=Count("seats", filter=Q(seats__deleted_at__isnull=True)),
            has_layout=Exists(Layout.objects.filter(room=OuterRef("pk"))),
            layout_version=F("layout__published_version__version_number"),
        )
        .order_by("branch__name", "floor__level", "number")
    )
    serializer_class = RoomSerializer
    view_permission = "spaces.view"
    manage_permission = "spaces.manage"
    filterset_fields = ["branch", "floor", "status", "category"]
    search_fields = ["name", "number"]
    ordering_fields = ["number", "name", "capacity", "created_at"]


# ── Study zones ──────────────────────────────────────────────────────────


class StudyZoneSerializer(ImmutableParentMixin, ScopedRelatedFieldsMixin, serializers.ModelSerializer):
    room_name = serializers.CharField(source="room.name", read_only=True)

    scoped_related = {"room": "spaces.manage"}
    immutable_fields = ("room",)

    class Meta:
        model = StudyZone
        fields = ["id", "room", "room_name", "code", "name", "description", "color", "created_at"]
        read_only_fields = ["id", "created_at"]

    def validate(self, attrs):
        attrs = super().validate(attrs)
        room = attrs.get("room", getattr(self.instance, "room", None))
        code = attrs.get("code", getattr(self.instance, "code", None))
        clash = StudyZone.objects.filter(room=room, code=code)
        if self.instance:
            clash = clash.exclude(pk=self.instance.pk)
        if clash.exists():
            raise serializers.ValidationError({"code": ["A zone with this code already exists in this room."]})
        return attrs


class StudyZoneViewSet(ScopedModelViewSet):
    queryset = StudyZone.objects.select_related("room", "branch")
    serializer_class = StudyZoneSerializer
    view_permission = "spaces.view"
    manage_permission = "spaces.manage"
    filterset_fields = ["room", "branch"]
    search_fields = ["name", "code"]
    ordering_fields = ["code", "name"]

    def perform_destroy(self, instance):
        instance.seats.update(zone=None)
        super().perform_destroy(instance)


# ── Seats ────────────────────────────────────────────────────────────────


class SeatSerializer(ImmutableParentMixin, ScopedRelatedFieldsMixin, serializers.ModelSerializer):
    branch = serializers.UUIDField(source="branch_id", read_only=True)
    floor = serializers.UUIDField(source="floor_id", read_only=True)
    room_number = serializers.CharField(source="room.number", read_only=True)
    category_name = serializers.CharField(source="category.name", read_only=True)
    facilities = serializers.PrimaryKeyRelatedField(many=True, queryset=Facility.objects.all(), required=False)

    scoped_related = {
        "room": "spaces.manage", "zone": "spaces.manage", "category": "spaces.view", "facilities": "spaces.view",
    }
    immutable_fields = ("room",)

    class Meta:
        model = Seat
        fields = [
            "id", "branch", "floor", "room", "room_number", "zone", "category", "category_name", "seat_number",
            "layout_key", "x", "y", "width", "height", "rotation", "tier", "has_power_socket", "is_active",
            "maintenance_status", "notes", "facilities", "created_at", "updated_at",
        ]
        read_only_fields = ["id", "created_at", "updated_at"]

    # Fields owned by the floor designer once a room has a layout. Names and categories are not among them:
    # they can be changed here, and the layout is updated to match (see relabel.sync_layout).
    DESIGNER_FIELDS = ("layout_key", "x", "y", "width", "height", "rotation", "tier", "has_power_socket", "zone")

    def validate(self, attrs):
        attrs = super().validate(attrs)
        room = attrs.get("room", getattr(self.instance, "room", None))
        if room_is_designed(room):
            if self.instance is None:
                raise Conflict("This room is managed by the floor designer. Add seats in the designer.")
            locked = [f for f in self.DESIGNER_FIELDS if f in attrs and attrs[f] != getattr(self.instance, f)]
            if locked:
                raise serializers.ValidationError(
                    {f: ["Edit this in the floor designer for this room."] for f in locked})
        org_id = room.branch.organization_id
        number = attrs.get("seat_number", getattr(self.instance, "seat_number", None))
        clash = Seat.objects.filter(room=room, seat_number__iexact=number)
        if self.instance:
            clash = clash.exclude(pk=self.instance.pk)
        if clash.exists():
            raise serializers.ValidationError({"seat_number": ["Seat number already exists in this room."]})
        layout_key = attrs.get("layout_key")
        if layout_key:
            lk = Seat.objects.filter(room=room, layout_key=layout_key)
            if self.instance:
                lk = lk.exclude(pk=self.instance.pk)
            if lk.exists():
                raise serializers.ValidationError({"layout_key": ["Layout key already used in this room."]})
        zone = attrs.get("zone", getattr(self.instance, "zone", None))
        if zone is not None and zone.room_id != room.id:
            raise serializers.ValidationError({"zone": ["Zone belongs to a different room."]})
        category = attrs.get("category", getattr(self.instance, "category", None))
        if category is not None and category.organization_id not in (None, org_id):
            raise serializers.ValidationError({"category": ["Category belongs to another organization."]})
        if category is not None and category.branch_id not in (None, room.branch_id):
            raise serializers.ValidationError({"category": [f"'{category.name}' is only for another branch."]})
        for facility in attrs.get("facilities", []):
            if facility.organization_id not in (None, org_id):
                raise serializers.ValidationError({"facilities": ["Facility belongs to another organization."]})
        return attrs


class BulkGenerateSerializer(serializers.Serializer):
    room = serializers.PrimaryKeyRelatedField(queryset=Room.objects.all())
    category = serializers.PrimaryKeyRelatedField(queryset=SeatCategory.objects.all())
    zone = serializers.PrimaryKeyRelatedField(queryset=StudyZone.objects.all(), required=False, allow_null=True)
    rows = serializers.IntegerField(min_value=1, max_value=50)
    columns = serializers.IntegerField(min_value=1, max_value=50)
    scheme = serializers.ChoiceField(choices=SCHEMES, default="row_letter")
    prefix = serializers.CharField(max_length=8, required=False, allow_blank=True, default="")
    padding = serializers.IntegerField(min_value=1, max_value=6, default=2)
    start = serializers.IntegerField(min_value=0, max_value=9999, default=1)
    start_row = serializers.IntegerField(min_value=0, max_value=700, default=0)
    origin_x = serializers.DecimalField(max_digits=9, decimal_places=2, default=Decimal("50"))
    origin_y = serializers.DecimalField(max_digits=9, decimal_places=2, default=Decimal("50"))
    seat_width = serializers.DecimalField(max_digits=7, decimal_places=2, default=Decimal("60"), min_value=1)
    seat_height = serializers.DecimalField(max_digits=7, decimal_places=2, default=Decimal("60"), min_value=1)
    spacing_x = serializers.DecimalField(max_digits=7, decimal_places=2, default=Decimal("30"), min_value=0)
    spacing_y = serializers.DecimalField(max_digits=7, decimal_places=2, default=Decimal("60"), min_value=0)
    tier = serializers.ChoiceField(choices=Seat.Tier.choices, default=Seat.Tier.STANDARD)
    has_power_socket = serializers.BooleanField(default=False)

    def validate(self, attrs):
        room, zone, category = attrs["room"], attrs.get("zone"), attrs["category"]
        if zone is not None and zone.room_id != room.id:
            raise serializers.ValidationError({"zone": ["Zone belongs to a different room."]})
        if category.organization_id not in (None, room.branch.organization_id):
            raise serializers.ValidationError({"category": ["Category belongs to another organization."]})
        if category.branch_id not in (None, room.branch_id):
            raise serializers.ValidationError({"category": [f"'{category.name}' is only for another branch."]})
        return attrs


class RelabelItemSerializer(serializers.Serializer):
    id = serializers.UUIDField()
    seat_number = serializers.CharField(max_length=40, required=False)
    category = serializers.PrimaryKeyRelatedField(queryset=SeatCategory.objects.all(), required=False)


class RelabelSerializer(serializers.Serializer):
    room = serializers.PrimaryKeyRelatedField(queryset=Room.objects.all())
    seats = RelabelItemSerializer(many=True, allow_empty=False, max_length=1000)


class SeatViewSet(ScopedModelViewSet):
    queryset = Seat.objects.select_related("room", "category", "branch").prefetch_related("facilities")
    serializer_class = SeatSerializer
    view_permission = "spaces.view"
    manage_permission = "spaces.manage"
    filterset_fields = ["branch", "room", "zone", "category", "tier", "is_active", "maintenance_status"]
    search_fields = ["seat_number", "layout_key"]
    ordering_fields = ["seat_number", "created_at"]

    def perform_destroy(self, instance):
        if room_is_designed(instance.room):
            raise Conflict("This room is managed by the floor designer. Remove the seat there and publish.")
        super().perform_destroy(instance)

    def perform_update(self, serializer):
        with transaction.atomic():
            super().perform_update(serializer)
            seat = serializer.instance
            from .relabel import sync_layout

            sync_layout(seat.room, [seat])

    @extend_schema(request=RelabelSerializer, responses={200: SeatSerializer(many=True)})
    @action(detail=False, methods=["post"], url_path="relabel")
    def relabel(self, request):
        """Rename seats and/or change their category, in one room, also when it is drawn in the designer."""
        from .relabel import RelabelError, relabel_seats

        s = RelabelSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        room: Room = s.validated_data["room"]
        if not Room.objects.filter(pk=room.pk).filter(self.scope_filter_for("spaces.view")).exists():
            from rest_framework.exceptions import NotFound

            raise NotFound()
        self.require(self.manage_permission, *room.get_scope_ids())
        changes = [{"seat": i["id"], "seat_number": i.get("seat_number"), "category": i.get("category")}
                   for i in s.validated_data["seats"]]
        try:
            seats = relabel_seats(room, changes)
        except RelabelError as exc:
            raise serializers.ValidationError({exc.field: [str(exc)]}) from exc
        audit.record(request, "relabel_seats", room, {
            "count": len(seats), "seats": [{"id": str(x.id), "seat_number": x.seat_number,
                                            "category": x.category.code} for x in seats[:50]]})
        updated = self.get_queryset().filter(pk__in=[x.pk for x in seats])
        return Response(SeatSerializer(updated, many=True, context={"request": request}).data)

    @extend_schema(request=BulkGenerateSerializer, responses={201: SeatSerializer(many=True)})
    @action(detail=False, methods=["post"], url_path="bulk-generate")
    def bulk_generate(self, request):
        """Create a rows×columns grid of seats atomically. Fails with 409 if any number already exists."""
        serializer = BulkGenerateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        d = serializer.validated_data
        room: Room = d["room"]
        # Room must be inside caller's manage scope; otherwise behave as not found.
        if not Room.objects.filter(pk=room.pk).filter(self.scope_filter_for("spaces.view")).exists():
            from rest_framework.exceptions import NotFound

            raise NotFound()
        self.require(self.manage_permission, *room.get_scope_ids())
        if room_is_designed(room):
            raise Conflict("This room is managed by the floor designer. Use the designer's row/column generator.")

        pattern = NumberingPattern(
            scheme=d["scheme"], prefix=d["prefix"], padding=d["padding"], start=d["start"], start_row=d["start_row"]
        )
        try:
            grid = generate_grid(d["rows"], d["columns"], pattern)
        except ValueError as exc:
            raise serializers.ValidationError({"scheme": [str(exc)]}) from exc

        with transaction.atomic():
            Room.objects.select_for_update().get(pk=room.pk)  # serialise concurrent generation per room
            labels = [label for *_, label in grid]
            existing = set(
                Seat.objects.filter(room=room, seat_number__in=labels).values_list("seat_number", flat=True)
            )
            if existing:
                raise Conflict(f"Seat numbers already exist in this room: {', '.join(sorted(existing)[:10])}")
            step_x = d["seat_width"] + d["spacing_x"]
            step_y = d["seat_height"] + d["spacing_y"]
            seats = [
                Seat(
                    room=room, branch_id=room.branch_id, floor_id=room.floor_id, zone=d.get("zone"),
                    category=d["category"], seat_number=label, layout_key=f"seat-{label.lower()}",
                    x=d["origin_x"] + c * step_x, y=d["origin_y"] + r * step_y,
                    width=d["seat_width"], height=d["seat_height"], tier=d["tier"],
                    has_power_socket=d["has_power_socket"],
                )
                for r, c, label in grid
            ]
            Seat.objects.bulk_create(seats)
            audit.record(
                request, "bulk_generate_seats", room,
                {"count": len(seats), "rows": d["rows"], "columns": d["columns"], "scheme": d["scheme"]},
            )
        created = self.get_queryset().filter(pk__in=[s.pk for s in seats])
        return Response(SeatSerializer(created, many=True, context={"request": request}).data,
                        status=status.HTTP_201_CREATED)

    def scope_filter_for(self, codename):
        from apps.accounts import rbac

        return self.scope_filter(rbac.scope_for(self.request.user, codename))
