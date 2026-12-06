"""Platform billing endpoints.

* `/billing/terms/{org}/`: the super admin's terms with a tenant (anyone with billing.view may read them).
* `/billing/spaces/`: every branch and parking area of an organisation with its fee model; POST sets one.
* `/billing/plans/{id}/allowed-users/`, `upload/`, `template/`: who may book a space open to a list.
* `/billing/statements/`: monthly statements; the super admin closes months and marks them issued or paid.
* `/billing/estimate/`: the running month so far.
"""

from __future__ import annotations

import csv
import io
from datetime import date

from django.db import transaction
from django.http import HttpResponse
from django.shortcuts import get_object_or_404
from drf_spectacular.utils import extend_schema
from rest_framework import mixins, serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts import rbac
from apps.audit import services as audit
from apps.branches.models import Branch
from apps.core.viewsets import ScopedQuerysetMixin
from apps.organizations.models import Organization
from apps.spaces.models import Room

from . import services
from .models import ALL_MODELS, AllowedUser, BillingTerms, FeeEntry, FeeStatement, Model, SpaceBillingPlan


def _require_superuser(user):
    if not user.is_superuser:
        raise PermissionDenied("Only platform administrators can do this.")


def _organization(request, codename: str) -> Organization:
    """The organisation asked for (`?organization=`), or the caller's own when they have only one."""
    scope = rbac.scope_for(request.user, codename)
    orgs = Organization.objects.filter(deleted_at__isnull=True).filter(scope.q("id", None))
    wanted = request.query_params.get("organization") or request.data.get("organization")
    if wanted:
        return get_object_or_404(orgs, pk=wanted)
    org = orgs.first() if orgs.count() == 1 else None
    if org is None:
        raise ValidationError({"organization": ["Choose an organization."]})
    return org


# ── terms ────────────────────────────────────────────────────────────────
class TermsSerializer(serializers.ModelSerializer):
    tenant_kind = serializers.CharField(source="organization.tenant_kind", read_only=True)
    organization_name = serializers.CharField(source="organization.name", read_only=True)
    allowed_models = serializers.ListField(child=serializers.ChoiceField(choices=ALL_MODELS), allow_empty=False)
    effective_models = serializers.SerializerMethodField()

    class Meta:
        model = BillingTerms
        fields = ["organization", "organization_name", "tenant_kind", "platform_gateway_rate", "own_gateway_rate",
                  "subscription_amount", "per_user_amount", "allowed_models", "effective_models", "currency",
                  "notes", "updated_at"]
        read_only_fields = ["organization", "updated_at"]

    def get_effective_models(self, obj) -> list[str]:
        return services.allowed_models(obj.organization, obj)

    def validate(self, attrs):
        for f in ("platform_gateway_rate", "own_gateway_rate"):
            if f in attrs and not (0 <= attrs[f] <= 100):
                raise ValidationError({f: ["Use a percentage between 0 and 100."]})
        for f in ("subscription_amount", "per_user_amount"):
            if f in attrs and attrs[f] < 0:
                raise ValidationError({f: ["Must not be negative."]})
        return attrs


class TermsView(APIView):
    @extend_schema(responses=TermsSerializer, tags=["billing"])
    def get(self, request, organization_id):
        org = get_object_or_404(Organization, pk=organization_id, deleted_at__isnull=True)
        if not rbac.has_perm(request.user, "billing.view", org.id):
            raise PermissionDenied("You do not have permission to see these terms.")
        return Response(TermsSerializer(services.terms_for(org)).data)

    @extend_schema(request=TermsSerializer, responses=TermsSerializer, tags=["billing"])
    def patch(self, request, organization_id):
        _require_superuser(request.user)
        org = get_object_or_404(Organization, pk=organization_id, deleted_at__isnull=True)
        terms = services.terms_for(org)
        s = TermsSerializer(terms, data=request.data, partial=True)
        s.is_valid(raise_exception=True)
        with transaction.atomic():
            s.save()
            audit.record(request, "update_billing_terms", org, {k: str(v) for k, v in s.validated_data.items()})
        return Response(TermsSerializer(terms).data)


# ── spaces and their plans ───────────────────────────────────────────────
class PlanWriteSerializer(serializers.Serializer):
    branch = serializers.UUIDField()
    room = serializers.UUIDField(required=False, allow_null=True)
    model = serializers.ChoiceField(choices=ALL_MODELS, required=False, allow_null=True)
    access = serializers.ChoiceField(choices=SpaceBillingPlan.Access.choices, default=SpaceBillingPlan.Access.PUBLIC)


def _space_row(branch, room, plan, allowed_count) -> dict:
    return {
        "branch": str(branch.id), "branch_name": branch.name,
        "room": str(room.id) if room else None, "room_name": f"{room.number} · {room.name}" if room else None,
        "kind": "parking" if room else "branch",
        "plan": str(plan.id) if plan else None,
        "model": plan.model if plan else None,
        "effective_model": (plan.model if plan else None) or None,
        "access": plan.access if plan else SpaceBillingPlan.Access.PUBLIC,
        "allowed_count": allowed_count,
    }


class SpacesView(APIView):
    """Each branch, and each parking area in it, with the model it pays the platform by."""

    @extend_schema(responses=dict, tags=["billing"])
    def get(self, request):
        org = _organization(request, "billing.view")
        scope = rbac.scope_for(request.user, "billing.view")
        branches = list(Branch.objects.filter(organization=org, deleted_at__isnull=True)
                        .filter(scope.q(Branch.scope_org_field, Branch.scope_branch_field)).order_by("name"))
        parking = Room.objects.filter(branch__in=branches, category=Room.Category.PARKING,
                                      deleted_at__isnull=True).order_by("number")
        plans = {(str(p.branch_id), str(p.room_id) if p.room_id else None): p
                 for p in SpaceBillingPlan.objects.filter(organization=org)}
        counts = {str(p.id): p.allowed_users.count() for p in plans.values()}
        rows = []
        for b in branches:
            bp = plans.get((str(b.id), None))
            row = _space_row(b, None, bp, counts.get(str(bp.id)) if bp else 0)
            row["effective_model"] = bp.model if bp else Model.REVENUE_SHARE
            rows.append(row)
            for r in [r for r in parking if r.branch_id == b.id]:
                rp = plans.get((str(b.id), str(r.id)))
                row = _space_row(b, r, rp, counts.get(str(rp.id)) if rp else 0)
                row["effective_model"] = rp.model if rp else row_model(bp)
                rows.append(row)
        terms = services.terms_for(org)
        return Response({
            "organization": {"id": str(org.id), "name": org.name, "tenant_kind": org.tenant_kind},
            "terms": TermsSerializer(terms).data,
            "can_manage": rbac.has_perm(request.user, "billing.manage", org.id),
            "spaces": rows,
        })

    @extend_schema(request=PlanWriteSerializer, responses=dict, tags=["billing"])
    def post(self, request):
        s = PlanWriteSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        d = s.validated_data
        branch = get_object_or_404(Branch, pk=d["branch"], deleted_at__isnull=True)
        if not rbac.has_perm(request.user, "billing.manage", branch.organization_id, branch.id):
            raise PermissionDenied("You do not have permission to change the pricing model here.")
        room = None
        if d.get("room"):
            room = get_object_or_404(Room, pk=d["room"], deleted_at__isnull=True)
            if room.branch_id != branch.id:
                raise ValidationError({"room": ["This parking area is in another branch."]})
            if room.category != Room.Category.PARKING:
                raise ValidationError({"room": ["Only a parking area can have a model of its own."]})
        org = branch.organization
        model = d.get("model")
        existing = SpaceBillingPlan.objects.filter(branch=branch, room=room).first()
        with transaction.atomic():
            if model is None:  # a parking area going back to its branch's model
                if room is None:
                    raise ValidationError({"model": ["Choose a model for the branch."]})
                if existing:
                    existing.delete()
                audit.record(request, "clear_billing_plan", branch, {"room": str(room.id)})
                return Response(status=status.HTTP_204_NO_CONTENT)
            if model not in services.allowed_models(org):
                raise ValidationError({"model": ["This model is not available to your organization."]})
            access = d["access"] if model == Model.SUBSCRIPTION else SpaceBillingPlan.Access.PUBLIC
            plan = existing or SpaceBillingPlan(organization=org, branch=branch, room=room)
            plan.model, plan.access = model, access
            plan.save()
            audit.record(request, "set_billing_plan", branch,
                         {"room": str(room.id) if room else None, "model": model, "access": access})
        return Response(_space_row(branch, room, plan, plan.allowed_users.count()))


def row_model(branch_plan) -> str:
    return branch_plan.model if branch_plan else Model.REVENUE_SHARE


# ── allowed users ────────────────────────────────────────────────────────
class AllowedUserSerializer(serializers.ModelSerializer):
    class Meta:
        model = AllowedUser
        fields = ["id", "email", "name", "created_at"]
        read_only_fields = ["id", "created_at"]

    def validate_email(self, value):
        return value.strip().lower()


class PlanViewSet(ScopedQuerysetMixin, mixins.RetrieveModelMixin, viewsets.GenericViewSet):
    queryset = SpaceBillingPlan.objects.select_related("branch", "room")
    view_permission = "billing.view"
    parser_classes = [JSONParser, MultiPartParser, FormParser]
    serializer_class = AllowedUserSerializer

    def retrieve(self, request, pk=None):
        plan = self.get_object()
        return Response(_space_row(plan.branch, plan.room, plan, plan.allowed_users.count()))

    def _managed(self, plan):
        if not rbac.has_perm(self.request.user, "billing.manage", plan.organization_id, plan.branch_id):
            raise PermissionDenied("You do not have permission to change this list.")

    @extend_schema(request=AllowedUserSerializer, responses=AllowedUserSerializer(many=True), tags=["billing"])
    @action(detail=True, methods=["get", "post"], url_path="allowed-users")
    def allowed_users(self, request, pk=None):
        plan = self.get_object()
        if request.method == "GET":
            rows = plan.allowed_users.all()
            if q := request.query_params.get("search"):
                rows = rows.filter(email__icontains=q) | rows.filter(name__icontains=q)
            return Response(AllowedUserSerializer(rows.order_by("email"), many=True).data)
        self._managed(plan)
        s = AllowedUserSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        if plan.allowed_users.filter(email=s.validated_data["email"]).exists():
            raise ValidationError({"email": ["This person is already on the list."]})
        row = s.save(plan=plan)
        audit.record(request, "add_allowed_user", plan, {"email": row.email})
        return Response(AllowedUserSerializer(row).data, status=status.HTTP_201_CREATED)

    @extend_schema(responses={204: None}, tags=["billing"])
    @action(detail=True, methods=["delete"], url_path=r"allowed-users/(?P<user_id>[^/.]+)")
    def remove_allowed_user(self, request, pk=None, user_id=None):
        plan = self.get_object()
        self._managed(plan)
        row = get_object_or_404(plan.allowed_users, pk=user_id)
        audit.record(request, "remove_allowed_user", plan, {"email": row.email})
        row.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)

    @extend_schema(request=None, responses=dict, tags=["billing"])
    @action(detail=True, methods=["post"])
    def upload(self, request, pk=None):
        """An Excel (.xlsx) or CSV file with Email and Name columns. `mode=replace` drops anyone not in it."""
        plan = self.get_object()
        self._managed(plan)
        upload = request.FILES.get("file")
        if upload is None:
            raise ValidationError({"file": ["Choose a file to upload."]})
        if upload.size > 5 * 1024 * 1024:
            raise ValidationError({"file": ["The file is larger than 5 MB."]})
        try:
            rows = services.read_rows(upload)
        except ValueError as exc:
            raise ValidationError({"file": [str(exc)]}) from exc
        except Exception as exc:  # a damaged spreadsheet
            raise ValidationError({"file": ["The file could not be read. Save it again as .xlsx or .csv."]}) from exc
        replace = request.data.get("mode") == "replace"
        report = services.import_allowed_users(plan, rows, replace=replace)
        audit.record(request, "import_allowed_users", plan, {"added": report.added, "removed": report.removed,
                                                              "invalid": len(report.invalid), "replace": replace})
        return Response({"added": report.added, "existing": report.existing, "removed": report.removed,
                         "invalid": report.invalid, "total": plan.allowed_users.count()})

    @extend_schema(responses={200: bytes}, tags=["billing"])
    @action(detail=True, methods=["get"])
    def template(self, request, pk=None):
        """A CSV to fill in (Excel opens it); with the current list when there is one."""
        plan = self.get_object()
        out = io.StringIO()
        w = csv.writer(out)
        w.writerow(["Email", "Name"])
        for u in plan.allowed_users.order_by("email"):
            w.writerow([u.email, u.name])
        response = HttpResponse("﻿" + out.getvalue(), content_type="text/csv; charset=utf-8")
        response["Content-Disposition"] = 'attachment; filename="allowed-users.csv"'
        return response


# ── statements ───────────────────────────────────────────────────────────
class EntrySerializer(serializers.ModelSerializer):
    branch_name = serializers.CharField(source="branch.name", default=None, read_only=True)
    room_name = serializers.CharField(source="room.name", default=None, read_only=True)
    payment_reference = serializers.CharField(source="payment.reference", default=None, read_only=True)

    class Meta:
        model = FeeEntry
        fields = ["id", "month", "kind", "branch", "branch_name", "room", "room_name", "payment_reference",
                  "base_amount", "rate", "amount", "description", "created_at"]


class StatementSerializer(serializers.ModelSerializer):
    organization_name = serializers.CharField(source="organization.name", read_only=True)

    class Meta:
        model = FeeStatement
        fields = ["id", "organization", "organization_name", "month", "total", "currency", "status", "issued_at",
                  "paid_at", "note", "updated_at"]


class CloseSerializer(serializers.Serializer):
    month = serializers.DateField(help_text="Any day in the month")
    organization = serializers.UUIDField(required=False, allow_null=True)


class StatusSerializer(serializers.Serializer):
    note = serializers.CharField(required=False, allow_blank=True, max_length=255)


class StatementViewSet(ScopedQuerysetMixin, mixins.ListModelMixin, mixins.RetrieveModelMixin, viewsets.GenericViewSet):
    queryset = FeeStatement.objects.select_related("organization")
    serializer_class = StatementSerializer
    view_permission = "billing.view"
    filterset_fields = ["organization", "status", "month"]
    ordering_fields = ["month", "total"]

    def retrieve(self, request, pk=None):
        st = self.get_object()
        entries = FeeEntry.objects.filter(organization_id=st.organization_id, month=st.month).select_related(
            "branch", "room", "payment")
        return Response({**StatementSerializer(st).data, "entries": EntrySerializer(entries, many=True).data})

    @extend_schema(request=CloseSerializer, responses=StatementSerializer(many=True), tags=["billing"])
    @action(detail=False, methods=["post"])
    def close(self, request):
        _require_superuser(request.user)
        s = CloseSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        month: date = s.validated_data["month"].replace(day=1)
        orgs = Organization.objects.filter(deleted_at__isnull=True)
        if s.validated_data.get("organization"):
            orgs = orgs.filter(pk=s.validated_data["organization"])
        out = [services.close_month(org, month) for org in orgs]
        for st in out:
            audit.record(request, "close_billing_month", st, {"month": month.isoformat(), "total": str(st.total)})
        return Response(StatementSerializer(out, many=True).data)

    def _set(self, request, status_value):
        _require_superuser(request.user)
        st = self.get_object()
        s = StatusSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        if status_value == FeeStatement.Status.OPEN and st.status == FeeStatement.Status.PAID:
            raise ValidationError({"status": ["A paid statement cannot be reopened."]})
        services.set_statement_status(st, status_value, s.validated_data.get("note", ""))
        audit.record(request, f"statement_{status_value}", st, {"month": st.month.isoformat(), "total": str(st.total)})
        return Response(StatementSerializer(st).data)

    @extend_schema(request=StatusSerializer, responses=StatementSerializer, tags=["billing"])
    @action(detail=True, methods=["post"])
    def issue(self, request, pk=None):
        return self._set(request, FeeStatement.Status.ISSUED)

    @extend_schema(request=StatusSerializer, responses=StatementSerializer, tags=["billing"])
    @action(detail=True, methods=["post"], url_path="mark-paid")
    def mark_paid(self, request, pk=None):
        return self._set(request, FeeStatement.Status.PAID)

    @extend_schema(request=StatusSerializer, responses=StatementSerializer, tags=["billing"])
    @action(detail=True, methods=["post"])
    def void(self, request, pk=None):
        return self._set(request, FeeStatement.Status.VOID)

    @extend_schema(request=StatusSerializer, responses=StatementSerializer, tags=["billing"])
    @action(detail=True, methods=["post"])
    def reopen(self, request, pk=None):
        return self._set(request, FeeStatement.Status.OPEN)


class EstimateView(APIView):
    """The running month: what the organisation owes so far."""

    @extend_schema(responses=dict, tags=["billing"])
    def get(self, request):
        org = _organization(request, "billing.view")
        e = services.estimate(org)
        return Response({"organization": str(org.id), "month": e.month, "total": e.total, "currency": e.currency,
                         "entries": EntrySerializer(e.entries, many=True).data})
