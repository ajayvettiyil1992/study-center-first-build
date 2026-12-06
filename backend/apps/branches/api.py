from django.db import transaction
from django.db.models import Count, Prefetch, Q
from django.utils.text import slugify
from drf_spectacular.utils import extend_schema
from rest_framework import mixins, serializers, viewsets
from rest_framework.decorators import action
from rest_framework.permissions import AllowAny
from rest_framework.response import Response

from apps.audit import services as audit
from apps.core.viewsets import ImmutableParentMixin, ScopedModelViewSet, ScopedRelatedFieldsMixin
from apps.spaces.models import Facility, Floor, Room
from apps.tenancy.accounts import OptionalSiteJWTAuthentication

from .models import Branch, OperatingHours


class OperatingHoursSerializer(serializers.ModelSerializer):
    weekday_name = serializers.CharField(source="get_weekday_display", read_only=True)

    class Meta:
        model = OperatingHours
        fields = ["weekday", "weekday_name", "opens_at", "closes_at", "is_closed"]

    def validate(self, attrs):
        if attrs.get("is_closed"):
            attrs["opens_at"] = attrs["closes_at"] = None
            return attrs
        opens, closes = attrs.get("opens_at"), attrs.get("closes_at")
        if opens is None or closes is None:
            raise serializers.ValidationError("Opening and closing times are required unless closed.")
        if closes <= opens:
            raise serializers.ValidationError("Closing time must be after opening time.")
        return attrs


class FacilityBriefSerializer(serializers.ModelSerializer):
    class Meta:
        model = Facility
        fields = ["id", "code", "name", "icon"]


class BranchSerializer(ImmutableParentMixin, ScopedRelatedFieldsMixin, serializers.ModelSerializer):
    slug = serializers.SlugField(required=False, max_length=80)
    organization_name = serializers.CharField(source="organization.name", read_only=True)
    facilities = serializers.PrimaryKeyRelatedField(many=True, queryset=Facility.objects.all(), required=False)
    floor_count = serializers.IntegerField(read_only=True)
    room_count = serializers.IntegerField(read_only=True)

    scoped_related = {"organization": "branches.view", "facilities": "spaces.view"}
    immutable_fields = ("organization",)

    class Meta:
        model = Branch
        fields = [
            "id", "organization", "organization_name", "name", "slug", "description", "address_line1",
            "address_line2", "city", "state", "postal_code", "country", "latitude", "longitude", "phone",
            "email", "timezone", "status", "is_public", "facilities", "floor_count", "room_count",
            "created_at", "updated_at",
        ]
        read_only_fields = ["id", "created_at", "updated_at"]

    def validate(self, attrs):
        attrs = super().validate(attrs)
        org = attrs.get("organization") or getattr(self.instance, "organization", None)
        if not attrs.get("slug") and not self.instance:
            attrs["slug"] = slugify(attrs.get("name", ""))[:80]
        if not self.instance and "timezone" not in self.initial_data and org is not None:
            from apps.tenancy.models import SiteSettings

            site = SiteSettings.objects.filter(organization=org).first()
            if site:
                attrs["timezone"] = site.default_timezone
        slug = attrs.get("slug")
        if slug and org:
            clash = Branch.objects.filter(organization=org, slug=slug)
            if self.instance:
                clash = clash.exclude(pk=self.instance.pk)
            if clash.exists():
                raise serializers.ValidationError({"slug": ["A branch with this slug already exists."]})
        for facility in attrs.get("facilities", []):
            if facility.organization_id not in (None, org.id):
                raise serializers.ValidationError({"facilities": ["Facility belongs to another organization."]})
        return attrs


class BranchViewSet(ScopedModelViewSet):
    queryset = Branch.objects.select_related("organization").prefetch_related("facilities").annotate(
        floor_count=Count("floors", filter=Q(floors__deleted_at__isnull=True), distinct=True),
        room_count=Count("rooms", filter=Q(rooms__deleted_at__isnull=True), distinct=True),
    ).order_by("organization__name", "name")
    serializer_class = BranchSerializer
    view_permission = "branches.view"
    manage_permission = "branches.manage"
    create_permission = "branches.create"
    filterset_fields = ["organization", "status", "city", "is_public"]
    search_fields = ["name", "city", "slug"]
    ordering_fields = ["name", "city", "created_at"]

    def target_from_data(self, data, instance=None):
        if instance is not None:
            return instance.get_scope_ids()
        # Creating a branch is an org-level action.
        return data["organization"].id, None

    def perform_destroy(self, instance):
        # Deleting a branch is org-level, like creating one: branch managers cannot remove their branch.
        self.require(self.create_permission, instance.organization_id, None)
        super().perform_destroy(instance)

    @extend_schema(request=OperatingHoursSerializer(many=True), responses=OperatingHoursSerializer(many=True))
    @action(detail=True, methods=["get", "put"], url_path="operating-hours")
    def operating_hours(self, request, pk=None):
        branch = self.get_object()
        if request.method == "GET":
            return Response(OperatingHoursSerializer(branch.operating_hours.all(), many=True).data)
        self.require(self.manage_permission, *branch.get_scope_ids())
        serializer = OperatingHoursSerializer(data=request.data, many=True)
        serializer.is_valid(raise_exception=True)
        weekdays = [row["weekday"] for row in serializer.validated_data]
        if len(set(weekdays)) != len(weekdays):
            raise serializers.ValidationError({"non_field_errors": ["Each weekday may appear only once."]})
        with transaction.atomic():
            branch.operating_hours.all().delete()
            OperatingHours.objects.bulk_create(
                [OperatingHours(branch=branch, **row) for row in serializer.validated_data]
            )
            audit.record(request, "update_hours", branch, {"operating_hours": serializer.data})
        return Response(OperatingHoursSerializer(branch.operating_hours.all(), many=True).data)

    @action(detail=True, methods=["get", "put"], url_path="booking-policy")
    def booking_policy(self, request, pk=None):
        """Per-branch booking rules (hold time, cancellation refunds, limits). See apps/bookings/policy.py."""
        from apps.accounts import rbac
        from apps.bookings.policy import organization_policy, policy_for

        from .models import BranchSetting

        branch = self.get_object()
        inherited = organization_policy(branch.organization_id)  # what the branch falls back to
        if request.method == "GET":
            return Response({"policy": policy_for(branch), "defaults": inherited})
        if not rbac.has_perm(request.user, "settings.manage", *branch.get_scope_ids()):
            from rest_framework.exceptions import PermissionDenied

            raise PermissionDenied("You cannot change settings for this branch.")
        from apps.bookings.policy import clean_policy

        clean, errors = clean_policy(request.data.get("policy", request.data))
        if errors:
            raise serializers.ValidationError(errors)
        with transaction.atomic():
            setting, _ = BranchSetting.objects.get_or_create(branch=branch, key="booking_policy",
                                                             defaults={"value": {}})
            setting.value = {**(setting.value if isinstance(setting.value, dict) else {}), **clean}
            setting.save(update_fields=["value", "updated_at"])
            audit.record(request, "update_booking_policy", branch, {"booking_policy": clean})
        return Response({"policy": policy_for(branch), "defaults": inherited})


# ── Public catalogue (customer website) ─────────────────────────────────


class PublicRoomSerializer(serializers.ModelSerializer):
    facilities = FacilityBriefSerializer(many=True, read_only=True)
    seat_count = serializers.IntegerField(read_only=True)
    has_seat_map = serializers.SerializerMethodField()

    def get_has_seat_map(self, obj) -> bool:
        from apps.layouts.models import Layout

        return Layout.objects.filter(room=obj, published_version__isnull=False).exists()

    class Meta:
        model = Room
        fields = [
            "id", "name", "number", "category", "length", "width", "unit", "capacity", "description",
            "facilities", "seat_count", "has_seat_map",
        ]


class PublicFloorSerializer(serializers.ModelSerializer):
    rooms = PublicRoomSerializer(many=True, read_only=True, source="public_rooms")

    class Meta:
        model = Floor
        fields = ["id", "name", "level", "rooms"]


class PublicBranchListSerializer(serializers.ModelSerializer):
    organization_name = serializers.CharField(source="organization.name", read_only=True)
    facilities = FacilityBriefSerializer(many=True, read_only=True)

    class Meta:
        model = Branch
        fields = [
            "id", "organization", "organization_name", "name", "slug", "description", "address_line1",
            "address_line2", "city", "state", "postal_code", "country", "latitude", "longitude", "phone",
            "email", "timezone", "facilities",
        ]


class PublicBranchDetailSerializer(PublicBranchListSerializer):
    floors = PublicFloorSerializer(many=True, read_only=True, source="public_floors")
    operating_hours = OperatingHoursSerializer(many=True, read_only=True)
    organization_site_url = serializers.SerializerMethodField()

    class Meta(PublicBranchListSerializer.Meta):
        fields = PublicBranchListSerializer.Meta.fields + ["floors", "operating_hours", "organization_site_url"]

    def get_organization_site_url(self, obj) -> str | None:
        """On the platform's main site, point customers to the organization's own site (accounts are per site)."""
        from apps.tenancy.context import current_organization
        from apps.tenancy.services import primary_url

        if current_organization() is not None:
            return None
        return primary_url(obj.organization)


class PublicBranchViewSet(mixins.ListModelMixin, mixins.RetrieveModelMixin, viewsets.GenericViewSet):
    permission_classes = [AllowAny]
    # Signed-in visitors are known (a branch open to listed users shows only to them); bad tokens are ignored
    authentication_classes = [OptionalSiteJWTAuthentication]
    filterset_fields = ["city", "organization"]
    search_fields = ["name", "city", "organization__name"]
    ordering_fields = ["name", "city"]

    def get_queryset(self):
        from apps.billing.services import blocked_branch_ids, blocked_rooms_q
        from apps.tenancy.context import site_filter

        user = self.request.user
        qs = (
            Branch.objects.filter(
                status=Branch.Status.ACTIVE, is_public=True, organization__status="active",
                organization__deleted_at__isnull=True,
            ).filter(site_filter("organization_id"))
            .exclude(id__in=blocked_branch_ids(user))
            .select_related("organization")
            .prefetch_related("facilities")
            .order_by("name")
        )
        if self.action == "retrieve":
            rooms = (
                Room.objects.filter(status=Room.Status.ACTIVE)
                .exclude(blocked_rooms_q(user))
                .prefetch_related("facilities")
                .annotate(
                    seat_count=Count(
                        "seats", filter=Q(seats__deleted_at__isnull=True, seats__is_active=True)
                    )
                )
            )
            qs = qs.prefetch_related(
                "operating_hours",
                Prefetch(
                    "floors",
                    queryset=Floor.objects.prefetch_related(Prefetch("rooms", queryset=rooms, to_attr="public_rooms")),
                    to_attr="public_floors",
                ),
            )
        return qs

    def get_serializer_class(self):
        return PublicBranchDetailSerializer if self.action == "retrieve" else PublicBranchListSerializer
