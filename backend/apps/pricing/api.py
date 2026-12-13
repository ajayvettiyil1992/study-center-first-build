import csv
import io

from django.db.models import Count
from django.http import HttpResponse
from django.shortcuts import get_object_or_404
from drf_spectacular.utils import extend_schema
from rest_framework import serializers, status
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.response import Response

from apps.audit import services as audit
from apps.core.viewsets import ScopedModelViewSet, ScopedRelatedFieldsMixin
from apps.memberships.models import MembershipPlan

from . import services
from .models import PricingRule, PromoCode, PromoRecipient, SpaceKind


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
    recipient_count = serializers.IntegerField(read_only=True, default=0)
    segment_plans = serializers.PrimaryKeyRelatedField(many=True, required=False,
                                                       queryset=MembershipPlan.objects.all())
    segment_plan_names = serializers.SerializerMethodField()

    scoped_related = {"organization": "pricing.manage", "branch": "pricing.manage"}

    class Meta:
        model = PromoCode
        fields = ["id", "organization", "branch", "branch_name", "code", "description", "discount_type", "value",
                  "max_discount", "min_subtotal", "valid_from", "valid_until", "valid_days", "max_redemptions",
                  "per_user_limit", "is_active", "audience", "show_at_checkout", "segment_plans",
                  "segment_plan_names", "segment_min_bookings", "segment_new_customers", "recipient_count",
                  "times_redeemed", "created_at"]
        read_only_fields = ["id", "created_at"]
        validators = []

    def get_times_redeemed(self, obj):
        from apps.pricing.services import _redemption_counters

        return sum(counter(obj, None)[0] for counter in _redemption_counters)

    def get_segment_plan_names(self, obj):
        return [p.name for p in obj.segment_plans.all()]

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
        if any(p.organization_id != org.id for p in attrs.get("segment_plans", [])):
            raise serializers.ValidationError({"segment_plans": ["That plan belongs to another organization."]})
        if "valid_days" in attrs and not attrs["valid_days"] and self.instance and self.instance.valid_days:
            attrs.setdefault("valid_until", None)  # switching from "N days" back to open-ended or dates
        vf, vu = get("valid_from"), get("valid_until")
        if not get("valid_days") and vf and vu and vu <= vf:
            raise serializers.ValidationError({"valid_until": ["Must be after the start."]})
        return attrs


class RecipientSerializer(serializers.ModelSerializer):
    class Meta:
        model = PromoRecipient
        fields = ["id", "email", "name", "created_at"]
        read_only_fields = ["id", "created_at"]


class PromoCodeViewSet(ScopedModelViewSet):
    queryset = (PromoCode.objects.select_related("branch", "organization").prefetch_related("segment_plans")
                .annotate(recipient_count=Count("recipients", distinct=True)))
    serializer_class = PromoCodeSerializer
    parser_classes = [JSONParser, MultiPartParser, FormParser]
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

    # ── who a "selected" voucher is for ──
    def _managed(self, promo):
        self.require(self.manage_permission, *promo.get_scope_ids())

    @extend_schema(request=RecipientSerializer, responses=RecipientSerializer(many=True), tags=["pricing"])
    @action(detail=True, methods=["get", "post"])
    def recipients(self, request, pk=None):
        """GET lists the customers a voucher is for. POST adds one (`email`, `name`) or many
        (`recipients: [{email, name}]`, e.g. customers picked from the customer list)."""
        promo = self.get_object()
        if request.method == "GET":
            rows = promo.recipients.all()
            if q := request.query_params.get("search"):
                rows = rows.filter(email__icontains=q) | rows.filter(name__icontains=q)
            return Response(RecipientSerializer(rows.order_by("email"), many=True).data)
        self._managed(promo)
        many = request.data.get("recipients")
        rows = [(r.get("email"), r.get("name", "")) for r in many] if isinstance(many, list) else \
            [(request.data.get("email"), request.data.get("name", ""))]
        report = services.add_recipients(promo, rows, first_row=1)
        if report.invalid and not report.added and not report.existing:
            raise ValidationError({"email": ["Enter a valid email address."]})
        audit.record(request, "add_voucher_recipients", promo, {"added": report.added})
        return Response({"added": report.added, "existing": report.existing, "invalid": report.invalid,
                         "total": promo.recipients.count()}, status=status.HTTP_201_CREATED)

    @extend_schema(responses={204: None}, tags=["pricing"])
    @action(detail=True, methods=["delete"], url_path=r"recipients/(?P<recipient_id>[0-9a-f-]{36})")
    def remove_recipient(self, request, pk=None, recipient_id=None):
        promo = self.get_object()
        self._managed(promo)
        row = get_object_or_404(promo.recipients, pk=recipient_id)
        audit.record(request, "remove_voucher_recipient", promo, {"email": row.email})
        row.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)

    @extend_schema(request=None, responses=dict, tags=["pricing"])
    @action(detail=True, methods=["post"], url_path="recipients/upload")
    def upload_recipients(self, request, pk=None):
        """An Excel (.xlsx) or CSV file with Email and Name columns. `mode=replace` drops anyone not in it."""
        from apps.billing.services import read_rows

        promo = self.get_object()
        self._managed(promo)
        upload = request.FILES.get("file")
        if upload is None:
            raise ValidationError({"file": ["Choose a file to upload."]})
        if upload.size > 5 * 1024 * 1024:
            raise ValidationError({"file": ["The file is larger than 5 MB."]})
        try:
            rows = read_rows(upload)
        except ValueError as exc:
            raise ValidationError({"file": [str(exc)]}) from exc
        except Exception as exc:  # a damaged spreadsheet
            raise ValidationError({"file": ["The file could not be read. Save it again as .xlsx or .csv."]}) from exc
        replace = request.data.get("mode") == "replace"
        report = services.add_recipients(promo, rows, replace=replace)
        audit.record(request, "import_voucher_recipients", promo, {"added": report.added, "removed": report.removed,
                                                                   "invalid": len(report.invalid), "replace": replace})
        return Response({"added": report.added, "existing": report.existing, "removed": report.removed,
                         "invalid": report.invalid, "total": promo.recipients.count()})

    @extend_schema(responses={200: bytes}, tags=["pricing"])
    @action(detail=True, methods=["get"], url_path="recipients/template")
    def recipients_template(self, request, pk=None):
        """A CSV to fill in (Excel opens it), with the current list."""
        promo = self.get_object()
        out = io.StringIO()
        w = csv.writer(out)
        w.writerow(["Email", "Name"])
        for r in promo.recipients.order_by("email"):
            w.writerow([r.email, r.name])
        response = HttpResponse("\ufeff" + out.getvalue(), content_type="text/csv; charset=utf-8")
        response["Content-Disposition"] = f'attachment; filename="voucher-{promo.code.lower()}-customers.csv"'
        return response
