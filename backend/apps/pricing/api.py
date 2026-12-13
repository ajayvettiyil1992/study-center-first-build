from rest_framework import serializers

from apps.core.viewsets import ScopedModelViewSet, ScopedRelatedFieldsMixin

from .models import PricingRule, PromoCode, SpaceKind


class PricingRuleSerializer(ScopedRelatedFieldsMixin, serializers.ModelSerializer):
    branch_name = serializers.CharField(source="branch.name", default=None, read_only=True)
    room_label = serializers.SerializerMethodField()
    floor_name = serializers.CharField(source="floor.name", default=None, read_only=True)
    seat_category_name = serializers.CharField(source="seat_category.name", default=None, read_only=True)

    scoped_related = {"organization": "pricing.manage", "branch": "pricing.manage", "floor": "pricing.manage", "room": "pricing.manage",
                      "seat_category": "spaces.view"}

    class Meta:
        model = PricingRule
        fields = ["id", "organization", "branch", "branch_name", "floor", "floor_name", "room", "room_label", "seat_category",
                  "seat_category_name", "space_kind", "tier", "name", "duration_unit", "price", "currency", "tax_percent",
                  "priority", "is_active", "valid_from", "valid_until", "created_at", "updated_at"]
        read_only_fields = ["id", "created_at", "updated_at"]

    def get_room_label(self, obj):
        return f"{obj.room.number} · {obj.room.name}" if obj.room_id else None

    def validate(self, attrs):
        get = lambda k: attrs.get(k, getattr(self.instance, k, None))  # noqa: E731
        org, branch, room, category = get("organization"), get("branch"), get("room"), get("seat_category")
        floor = get("floor")
        if branch and branch.organization_id != org.id:
            raise serializers.ValidationError({"branch": ["Branch belongs to another organization."]})
        if floor:
            if floor.branch.organization_id != org.id:
                raise serializers.ValidationError({"floor": ["Floor belongs to another organization."]})
            if branch and floor.branch_id != branch.id:
                raise serializers.ValidationError({"floor": ["Floor is not in the selected branch."]})
            if room and room.floor_id != floor.id:
                raise serializers.ValidationError({"room": ["Room is not on the selected floor."]})
            attrs["branch"] = branch = floor.branch  # a floor pins its branch, like a room
        if room:
            if room.branch.organization_id != org.id:
                raise serializers.ValidationError({"room": ["Room belongs to another organization."]})
            if branch and room.branch_id != branch.id:
                raise serializers.ValidationError({"room": ["Room is not in the selected branch."]})
            attrs["branch"] = room.branch  # rooms always pin their branch, so scoping stays exact
        if category and category.organization_id not in (None, org.id):
            raise serializers.ValidationError({"seat_category": ["Category belongs to another organization."]})
        # A rule prices seats or parking bays, never both: its room and category must be of the same kind.
        from apps.spaces.models import PARKING_CATEGORY_CODES, Room

        kind = get("space_kind") or SpaceKind.SEATS
        if room and (room.category == Room.Category.PARKING) != (kind == SpaceKind.PARKING):
            raise serializers.ValidationError({"room": [
                "This is a parking area: choose Parking bays." if kind == SpaceKind.SEATS
                else "This room has seats, not parking bays."]})
        if category and (category.code in PARKING_CATEGORY_CODES) != (kind == SpaceKind.PARKING):
            raise serializers.ValidationError({"seat_category": [
                "This is a parking bay category: choose Parking bays." if kind == SpaceKind.SEATS
                else "Choose a parking bay category (car or two-wheeler)."]})
        if kind == SpaceKind.PARKING and get("tier"):
            raise serializers.ValidationError({"tier": ["Parking bays have no tier."]})
        vf, vu = get("valid_from"), get("valid_until")
        if vf and vu and vu < vf:
            raise serializers.ValidationError({"valid_until": ["Must be on or after the start date."]})
        if "currency" not in self.initial_data and self.instance is None and org is not None:
            from apps.tenancy.services import default_currency

            attrs["currency"] = default_currency(org.id)
        currency = attrs.get("currency") or get("currency") or "INR"
        if len(currency) != 3 or not currency.isalpha():
            raise serializers.ValidationError({"currency": ["Use a 3-letter ISO currency code."]})
        attrs["currency"] = currency.upper()
        return attrs


class PricingRuleViewSet(ScopedModelViewSet):
    queryset = PricingRule.objects.select_related("branch", "floor", "room", "seat_category", "organization")
    serializer_class = PricingRuleSerializer
    view_permission = "pricing.manage"
    manage_permission = "pricing.manage"
    filterset_fields = ["organization", "branch", "floor", "room", "duration_unit", "is_active", "seat_category", "space_kind"]
    search_fields = ["name"]
    ordering_fields = ["name", "price", "priority", "created_at"]

    def target_from_data(self, data, instance=None):
        branch = data.get("branch", getattr(instance, "branch", None))
        org = data.get("organization", getattr(instance, "organization", None))
        return org.id, branch.id if branch else None


class PromoCodeSerializer(ScopedRelatedFieldsMixin, serializers.ModelSerializer):
    branch_name = serializers.CharField(source="branch.name", default=None, read_only=True)
    times_redeemed = serializers.SerializerMethodField()

    scoped_related = {"organization": "pricing.manage", "branch": "pricing.manage"}

    class Meta:
        model = PromoCode
        fields = ["id", "organization", "branch", "branch_name", "code", "description", "discount_type", "value",
                  "max_discount", "min_subtotal", "valid_from", "valid_until", "max_redemptions", "per_user_limit",
                  "is_active", "times_redeemed", "created_at"]
        read_only_fields = ["id", "created_at"]
        validators = []

    def get_times_redeemed(self, obj):
        from apps.pricing.services import _redemption_counters

        return sum(counter(obj, None)[0] for counter in _redemption_counters)

    def validate(self, attrs):
        get = lambda k: attrs.get(k, getattr(self.instance, k, None))  # noqa: E731
        org, branch = get("organization"), get("branch")
        code = (get("code") or "").strip().upper()
        if not code.replace("-", "").replace("_", "").isalnum():
            raise serializers.ValidationError({"code": ["Use letters, digits, '-' or '_' only."]})
        attrs["code"] = code
        if branch and branch.organization_id != org.id:
            raise serializers.ValidationError({"branch": ["Branch belongs to another organization."]})
        clash = PromoCode.objects.filter(organization=org, code__iexact=code)
        if self.instance:
            clash = clash.exclude(pk=self.instance.pk)
        if clash.exists():
            raise serializers.ValidationError({"code": ["This code already exists."]})
        if get("discount_type") == PromoCode.DiscountType.PERCENT and get("value") and get("value") > 100:
            raise serializers.ValidationError({"value": ["A percentage cannot exceed 100."]})
        vf, vu = get("valid_from"), get("valid_until")
        if vf and vu and vu <= vf:
            raise serializers.ValidationError({"valid_until": ["Must be after the start."]})
        return attrs


class PromoCodeViewSet(ScopedModelViewSet):
    queryset = PromoCode.objects.select_related("branch", "organization")
    serializer_class = PromoCodeSerializer
    view_permission = "pricing.manage"
    manage_permission = "pricing.manage"
    filterset_fields = ["organization", "branch", "is_active", "discount_type"]
    search_fields = ["code", "description"]
    ordering_fields = ["code", "created_at"]

    def target_from_data(self, data, instance=None):
        branch = data.get("branch", getattr(instance, "branch", None))
        org = data.get("organization", getattr(instance, "organization", None))
        return org.id, branch.id if branch else None

    def extra_create_kwargs(self):
        return {"created_by": self.request.user}
