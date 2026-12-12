"""Account types, the private individual's workspace, and organisation requests."""

from __future__ import annotations

import re
import uuid

from django.conf import settings
from django.db import transaction
from django.utils import timezone
from django.utils.text import slugify

from apps.accounts.models import Role, StaffAssignment, User
from apps.accounts.roles import ORG_ADMIN, ROLES, SCOPE_BRANCH
from apps.organizations.models import Organization

from .models import OrganizationRequest

INDIVIDUAL = "individual"
ORGANIZATION = "organization"
PLATFORM_ADMIN = "platform_admin"

LABEL = re.compile(r"^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$")
RESERVED = frozenset({
    "www", "api", "admin", "app", "apps", "mail", "email", "smtp", "static", "media", "assets", "cdn", "help",
    "support", "status", "docs", "blog", "platform", "dashboard", "account", "accounts", "login", "auth", "billing",
    "pay", "payments", "dev", "staging", "test", "demo", "root", "ns1", "ns2",
})


class OnboardingError(Exception):
    def __init__(self, message: str, field: str = "non_field_errors"):
        super().__init__(message)
        self.field = field


# ── account type ─────────────────────────────────────────────────────────
def member_organizations(user):
    """Organisations (not private individuals' workspaces) the user works in."""
    return Organization.objects.filter(staff_assignments__user=user, staff_assignments__is_active=True,
                                       tenant_kind=Organization.TenantKind.ORGANIZATION).distinct()


def account_type(user) -> str:
    if user.is_superuser:
        return PLATFORM_ADMIN
    return ORGANIZATION if member_organizations(user).exists() else INDIVIDUAL


def individual_workspace(user) -> Organization | None:
    return Organization.objects.filter(
        tenant_kind=Organization.TenantKind.INDIVIDUAL, staff_assignments__user=user,
        staff_assignments__is_active=True, staff_assignments__role__code=ORG_ADMIN).first()


def _require_platform_account(user) -> None:
    if user.organization_id is not None:
        raise OnboardingError("This account belongs to one venue's site. Sign up on the main platform to do this.")


def _unique_slug(base: str) -> str:
    base = slugify(base)[:30].strip("-") or "space"
    slug, n = base, 1
    while Organization.objects.filter(slug=slug).exists():
        n += 1
        slug = f"{base}-{n}"
    return slug


@transaction.atomic
def create_individual_workspace(user) -> Organization:
    """A private individual's own workspace to list spaces in: no approval, no subdomain, platform payments."""
    _require_platform_account(user)
    existing = individual_workspace(user)
    if existing is not None:
        return existing
    org = Organization.objects.create(
        name=f"{user.full_name}'s spaces"[:200], slug=_unique_slug(f"u-{uuid.uuid4().hex[:8]}"),
        email=user.email, phone=user.phone, tenant_kind=Organization.TenantKind.INDIVIDUAL)
    StaffAssignment.objects.create(user=user, organization=org, role=Role.objects.get(code=ORG_ADMIN))
    return org


# ── subdomains ───────────────────────────────────────────────────────────
def check_subdomain(label: str, *, exclude_request=None) -> str | None:
    """None when `label` can be requested; otherwise the reason it cannot."""
    from apps.tenancy.models import OrganizationDomain

    label = (label or "").strip().lower()
    if not LABEL.match(label):
        return "Use 3–40 lowercase letters, digits or hyphens, starting and ending with a letter or digit."
    if label in RESERVED:
        return "This name is reserved."
    if Organization.objects.filter(slug=label).exists() or OrganizationDomain.objects.filter(
            domain=f"{label}.{settings.PLATFORM_DOMAIN}".lower()).exists():
        return "This address is already taken."
    pending = OrganizationRequest.objects.filter(kind="create", status="pending", subdomain=label)
    if exclude_request is not None:
        pending = pending.exclude(pk=exclude_request.pk)
    if pending.exists():
        return "Someone has already asked for this address."
    return None


# ── requests ─────────────────────────────────────────────────────────────
def _notify_admins(req: OrganizationRequest) -> None:
    from apps.notifications.services import notify

    for admin in User.objects.filter(is_superuser=True, is_active=True):
        notify(admin, "org_request_new", _context(req), related=("organization_request", req.id),
               link="/admin/organisation-requests", channels=["in_app"])


def _context(req: OrganizationRequest) -> dict:
    return {"applicant": req.user.full_name, "kind": req.get_kind_display(),
            "organisation": req.name if req.kind == "create" else getattr(req.target_organization, "name", ""),
            "note": req.decision_note, "role": ROLES.get(req.granted_role, {}).get("name", "")}


@transaction.atomic
def submit(user, data: dict) -> OrganizationRequest:
    _require_platform_account(user)
    if user.is_superuser:
        raise OnboardingError("Platform administrators manage organisations directly.")
    if OrganizationRequest.objects.filter(user=user, status="pending").exists():
        raise OnboardingError("You already have a request waiting for a decision.")
    kind = data.get("kind")
    if kind == OrganizationRequest.Kind.CREATE:
        if not (data.get("name") or "").strip():
            raise OnboardingError("Enter the organisation's name.", "name")
        label = (data.get("subdomain") or "").strip().lower()
        reason = check_subdomain(label)
        if reason:
            raise OnboardingError(reason, "subdomain")
        business = data.get("business_type") or Organization.BusinessType.OTHER
        if business not in Organization.BusinessType.values:
            raise OnboardingError("Choose a business type.", "business_type")
        req = OrganizationRequest.objects.create(
            user=user, kind=kind, name=data["name"].strip()[:200], legal_name=(data.get("legal_name") or "")[:255],
            tax_id=(data.get("tax_id") or "")[:32], business_type=business, subdomain=label,
            email=data.get("email") or user.email, phone=(data.get("phone") or user.phone)[:20],
            message=(data.get("message") or "")[:1000])
    elif kind == OrganizationRequest.Kind.JOIN:
        org = Organization.objects.filter(pk=data.get("target_organization"),
                                          tenant_kind=Organization.TenantKind.ORGANIZATION,
                                          status=Organization.Status.ACTIVE).first()
        if org is None:
            raise OnboardingError("Choose the organisation you want to join.", "target_organization")
        if member_organizations(user).filter(pk=org.pk).exists():
            raise OnboardingError("You are already a member of this organisation.", "target_organization")
        req = OrganizationRequest.objects.create(user=user, kind=kind, target_organization=org,
                                                 phone=(data.get("phone") or user.phone)[:20],
                                                 message=(data.get("message") or "")[:1000])
    else:
        raise OnboardingError("Choose what you want to do.", "kind")
    _notify_admins(req)
    return req


def _decide(req: OrganizationRequest, admin, status: str, note: str) -> None:
    if req.status != OrganizationRequest.Status.PENDING:
        raise OnboardingError("This request has already been decided.")
    req.status, req.decided_by, req.decided_at, req.decision_note = status, admin, timezone.now(), note[:500]


@transaction.atomic
def approve(req: OrganizationRequest, admin, *, role: str = "", branch=None, note: str = "") -> OrganizationRequest:
    req = OrganizationRequest.objects.select_for_update().get(pk=req.pk)
    _decide(req, admin, OrganizationRequest.Status.APPROVED, note)
    if req.kind == OrganizationRequest.Kind.CREATE:
        reason = check_subdomain(req.subdomain, exclude_request=req)
        if reason:
            raise OnboardingError(f"The requested address cannot be used: {reason}", "subdomain")
        org = individual_workspace(req.user)
        fields = {"name": req.name, "legal_name": req.legal_name, "tax_id": req.tax_id,
                  "business_type": req.business_type or Organization.BusinessType.OTHER, "email": req.email,
                  "phone": req.phone, "slug": req.subdomain, "tenant_kind": Organization.TenantKind.ORGANIZATION}
        if org is not None:  # the individual's existing spaces move into the new organisation
            for k, v in fields.items():
                setattr(org, k, v)
            org.save()
            # It was paid through the platform as an individual: keep that until they choose otherwise.
            from apps.payments.models import PaymentProfile
            PaymentProfile.objects.get_or_create(organization=org, defaults={"collection_mode": "platform"})
        else:
            org = Organization.objects.create(**fields)
            StaffAssignment.objects.create(user=req.user, organization=org, role=Role.objects.get(code=ORG_ADMIN))
        req.granted_role = ORG_ADMIN
    else:
        org = req.target_organization
        role = role or "receptionist"
        spec = ROLES.get(role)
        if spec is None:
            raise OnboardingError("Choose a role.", "role")
        if spec["scope"] == SCOPE_BRANCH and branch is None:
            raise OnboardingError("This role works in one branch: choose the branch.", "branch")
        if branch is not None and branch.organization_id != org.id:
            raise OnboardingError("The branch belongs to another organisation.", "branch")
        StaffAssignment.objects.get_or_create(user=req.user, organization=org, branch=branch,
                                              role=Role.objects.get(code=role), defaults={"is_active": True})
        req.granted_role = role
    req.organization = org
    req.save()
    from apps.notifications.services import notify

    notify(req.user, "org_request_approved", _context(req), organization_id=org.id,
           related=("organization_request", req.id), link="/admin")
    return req


@transaction.atomic
def reject(req: OrganizationRequest, admin, *, note: str) -> OrganizationRequest:
    if not (note or "").strip():
        raise OnboardingError("Give the applicant a reason.", "decision_note")
    req = OrganizationRequest.objects.select_for_update().get(pk=req.pk)
    _decide(req, admin, OrganizationRequest.Status.REJECTED, note.strip())
    req.save()
    from apps.notifications.services import notify

    notify(req.user, "org_request_rejected", _context(req), related=("organization_request", req.id),
           link="/account/organisation")
    return req


def cancel(req: OrganizationRequest) -> OrganizationRequest:
    if req.status != OrganizationRequest.Status.PENDING:
        raise OnboardingError("Only a pending request can be withdrawn.")
    req.status = OrganizationRequest.Status.CANCELLED
    req.save(update_fields=["status", "updated_at"])
    return req
