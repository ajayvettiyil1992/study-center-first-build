from django.conf import settings
from django.db.models import Q
from drf_spectacular.utils import extend_schema
from rest_framework import serializers, status
from rest_framework.permissions import BasePermission, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.roles import ROLES
from apps.audit import services as audit
from apps.branches.models import Branch
from apps.organizations.models import Organization

from . import services
from .models import OrganizationRequest


class IsPlatformAdmin(BasePermission):
    def has_permission(self, request, view):
        return bool(request.user and request.user.is_authenticated and request.user.is_superuser)


class RequestSerializer(serializers.ModelSerializer):
    kind_label = serializers.CharField(source="get_kind_display", read_only=True)
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    target_organization_name = serializers.CharField(source="target_organization.name", default=None, read_only=True)
    organization_name = serializers.CharField(source="organization.name", default=None, read_only=True)
    applicant = serializers.SerializerMethodField()
    domain = serializers.SerializerMethodField()
    granted_role_name = serializers.SerializerMethodField()

    class Meta:
        model = OrganizationRequest
        fields = ["id", "kind", "kind_label", "status", "status_label", "name", "legal_name", "tax_id",
                  "business_type", "subdomain", "domain", "email", "phone", "target_organization",
                  "target_organization_name", "message", "decision_note", "decided_at", "granted_role",
                  "granted_role_name", "organization", "organization_name", "applicant", "created_at"]

    def get_applicant(self, obj):
        u = obj.user
        return {"id": str(u.id), "full_name": u.full_name, "email": u.email, "phone": u.phone,
                "account_type": services.account_type(u)}

    def get_domain(self, obj):
        return f"{obj.subdomain}.{settings.PLATFORM_DOMAIN}" if obj.subdomain else None

    def get_granted_role_name(self, obj):
        return ROLES.get(obj.granted_role, {}).get("name") if obj.granted_role else None


def _error(exc: services.OnboardingError):
    """Raised in the project's standard error envelope."""
    raise serializers.ValidationError({exc.field: [str(exc)]})


class MyOnboardingView(APIView):
    """`GET /onboarding/me/`: account type, individual workspace and this user's requests."""

    permission_classes = [IsAuthenticated]

    @extend_schema(responses={200: dict}, tags=["onboarding"])
    def get(self, request):
        ws = services.individual_workspace(request.user)
        return Response({
            "account_type": services.account_type(request.user),
            "platform_account": request.user.organization_id is None,
            "individual_workspace": {"id": str(ws.id), "name": ws.name} if ws else None,
            "organizations": [{"id": str(o.id), "name": o.name}
                              for o in services.member_organizations(request.user)],
            "platform_domain": settings.PLATFORM_DOMAIN,
            "requests": RequestSerializer(request.user.organization_requests.select_related(
                "target_organization", "organization")[:20], many=True).data,
        })


class MyRequestsView(APIView):
    permission_classes = [IsAuthenticated]

    @extend_schema(request=dict, responses={201: RequestSerializer}, tags=["onboarding"])
    def post(self, request):
        try:
            req = services.submit(request.user, request.data)
        except services.OnboardingError as exc:
            return _error(exc)
        audit.record(request, "create", req, {"kind": req.kind})
        return Response(RequestSerializer(req).data, status=status.HTTP_201_CREATED)


class CancelRequestView(APIView):
    permission_classes = [IsAuthenticated]

    @extend_schema(responses={200: RequestSerializer}, tags=["onboarding"])
    def post(self, request, pk):
        req = OrganizationRequest.objects.filter(pk=pk, user=request.user).first()
        if req is None:
            return Response({"detail": "Not found."}, status=404)
        try:
            services.cancel(req)
        except services.OnboardingError as exc:
            return _error(exc)
        return Response(RequestSerializer(req).data)


class SubdomainCheckView(APIView):
    permission_classes = [IsAuthenticated]

    @extend_schema(responses={200: dict}, tags=["onboarding"])
    def get(self, request):
        label = (request.query_params.get("label") or "").strip().lower()
        reason = services.check_subdomain(label)
        return Response({"label": label, "available": reason is None, "reason": reason,
                         "domain": f"{label}.{settings.PLATFORM_DOMAIN}"})


class JoinableOrganizationsView(APIView):
    """Active organisations an individual can ask to join (searchable by name)."""

    permission_classes = [IsAuthenticated]

    @extend_schema(responses={200: dict}, tags=["onboarding"])
    def get(self, request):
        q = (request.query_params.get("search") or "").strip()
        orgs = Organization.objects.filter(tenant_kind=Organization.TenantKind.ORGANIZATION,
                                           status=Organization.Status.ACTIVE)
        if q:
            orgs = orgs.filter(Q(name__icontains=q) | Q(legal_name__icontains=q))
        return Response([{"id": str(o.id), "name": o.name} for o in orgs.order_by("name")[:50]])


class IndividualWorkspaceView(APIView):
    """`POST /onboarding/individual-workspace/`: start listing spaces as a private individual."""

    permission_classes = [IsAuthenticated]

    @extend_schema(responses={201: dict}, tags=["onboarding"])
    def post(self, request):
        existed = services.individual_workspace(request.user) is not None
        try:
            org = services.create_individual_workspace(request.user)
        except services.OnboardingError as exc:
            return _error(exc)
        if not existed:
            audit.record(request, "create", org, {"tenant_kind": "individual"})
        return Response({"id": str(org.id), "name": org.name}, status=200 if existed else 201)


# ── platform administrators ──────────────────────────────────────────────
class AdminRequestListView(APIView):
    permission_classes = [IsPlatformAdmin]

    @extend_schema(responses={200: RequestSerializer(many=True)}, tags=["onboarding"])
    def get(self, request):
        qs = OrganizationRequest.objects.select_related("user", "target_organization", "organization")
        if s := request.query_params.get("status"):
            qs = qs.filter(status=s)
        if k := request.query_params.get("kind"):
            qs = qs.filter(kind=k)
        if q := (request.query_params.get("search") or "").strip():
            qs = qs.filter(Q(name__icontains=q) | Q(user__full_name__icontains=q) | Q(user__email__icontains=q)
                           | Q(target_organization__name__icontains=q) | Q(subdomain__icontains=q))
        counts = {s: OrganizationRequest.objects.filter(status=s).count() for s in OrganizationRequest.Status.values}
        return Response({"counts": counts, "results": RequestSerializer(qs[:200], many=True).data})


class AdminDecisionView(APIView):
    permission_classes = [IsPlatformAdmin]

    @extend_schema(request=dict, responses={200: RequestSerializer}, tags=["onboarding"])
    def post(self, request, pk, action):
        req = OrganizationRequest.objects.select_related("user", "target_organization").filter(pk=pk).first()
        if req is None:
            return Response({"detail": "Not found."}, status=404)
        note = str(request.data.get("note", ""))
        try:
            if action == "approve":
                branch = None
                if request.data.get("branch"):
                    branch = Branch.objects.filter(pk=request.data["branch"]).first()
                    if branch is None:
                        raise serializers.ValidationError({"branch": ["Unknown branch."]})
                req = services.approve(req, request.user, role=str(request.data.get("role", "")), branch=branch,
                                       note=note)
            elif action == "reject":
                req = services.reject(req, request.user, note=note)
            else:
                return Response({"detail": "Not found."}, status=404)
        except services.OnboardingError as exc:
            return _error(exc)
        audit.record(request, action, req, {"status": req.status, "note": req.decision_note,
                                            "role": req.granted_role})
        return Response(RequestSerializer(req).data)
