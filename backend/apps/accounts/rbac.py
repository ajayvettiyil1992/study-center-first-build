"""Role-based access control with organization/branch scoping.

Every staff API resolves a `Scope` for (user, permission codename) and filters querysets with it.
See docs/architecture/02-rbac.md.
"""

from __future__ import annotations

from dataclasses import dataclass, field

from django.db.models import Q


@dataclass(frozen=True)
class Scope:
    all: bool = False
    org_ids: frozenset = field(default_factory=frozenset)  # org-wide grants
    branch_ids: frozenset = field(default_factory=frozenset)  # branch-level grants
    member_org_ids: frozenset = field(default_factory=frozenset)  # orgs touched by any grant

    @property
    def is_empty(self) -> bool:
        return not self.all and not self.org_ids and not self.branch_ids

    def q(self, org_field: str | None, branch_field: str | None) -> Q:
        """Queryset filter. Models without a branch dimension are visible to every member org."""
        if self.all:
            return Q()
        if branch_field is None:
            return Q(**{f"{org_field}__in": self.member_org_ids}) if self.member_org_ids else Q(pk__in=[])
        cond = Q(pk__in=[])
        if self.org_ids:
            cond |= Q(**{f"{org_field}__in": self.org_ids})
        if self.branch_ids:
            cond |= Q(**{f"{branch_field}__in": self.branch_ids})
        return cond

    def allows(self, organization_id, branch_id=None) -> bool:
        """Write check. Org-level targets (branch_id=None) require an org-wide grant."""
        if self.all:
            return True
        if organization_id in self.org_ids:
            return True
        return branch_id is not None and branch_id in self.branch_ids


ALL = Scope(all=True)
EMPTY = Scope()


def _restrict_to_site(scope: Scope, organization) -> Scope:
    """On an organization's site, nobody (not even a super admin) sees another organization's data."""
    if organization is None:
        return scope
    oid = organization.id
    if scope.all:
        return Scope(org_ids=frozenset({oid}), member_org_ids=frozenset({oid}))
    if oid not in scope.member_org_ids:
        return EMPTY
    from apps.branches.models import Branch

    branch_ids = frozenset(Branch.all_objects.filter(id__in=scope.branch_ids, organization_id=oid)
                           .values_list("id", flat=True)) if scope.branch_ids else frozenset()
    return Scope(org_ids=scope.org_ids & {oid}, branch_ids=branch_ids, member_org_ids=frozenset({oid}))


def scope_for(user, codename: str) -> Scope:
    from apps.tenancy.context import current_organization

    site = current_organization()
    if user is None or not user.is_authenticated or not user.is_active:
        return EMPTY
    cache = user.__dict__.setdefault("_rbac_scope_cache", {})
    key = (codename, site.id if site is not None else None)
    if key in cache:
        return cache[key]
    if user.is_superuser:
        scope = _restrict_to_site(ALL, site)
        cache[key] = scope
        return scope

    from .models import StaffAssignment

    rows = StaffAssignment.objects.filter(
        user=user,
        is_active=True,
        role__permissions__codename=codename,
        organization__deleted_at__isnull=True,
    ).filter(Q(branch__isnull=True) | Q(branch__deleted_at__isnull=True)).values_list(
        "organization_id", "branch_id"
    )
    org_ids, branch_ids, member = set(), set(), set()
    for org_id, branch_id in rows:
        member.add(org_id)
        (branch_ids if branch_id else org_ids).add(branch_id or org_id)
    scope = _restrict_to_site(Scope(
        org_ids=frozenset(org_ids), branch_ids=frozenset(branch_ids), member_org_ids=frozenset(member)
    ), site)
    cache[key] = scope
    return scope


def has_perm(user, codename: str, organization_id=None, branch_id=None) -> bool:
    return scope_for(user, codename).allows(organization_id, branch_id)


def is_staff_member(user) -> bool:
    if not user.is_authenticated:
        return False
    if user.is_superuser:
        return True
    from apps.tenancy.context import current_organization

    from .models import StaffAssignment

    qs = StaffAssignment.objects.filter(user=user, is_active=True)
    site = current_organization()
    if site is not None:
        qs = qs.filter(organization=site)
    return qs.exists()


def effective_permissions(user) -> list[dict]:
    """For /auth/me: one entry per active assignment with its permission codenames."""
    from .models import StaffAssignment

    out = []
    from apps.tenancy.context import current_organization

    site = current_organization()
    qs = (
        StaffAssignment.objects.filter(user=user, is_active=True, organization__deleted_at__isnull=True)
        .filter(**({"organization": site} if site is not None else {}))
        .select_related("organization", "branch", "role")
        .prefetch_related("role__permissions")
    )
    for a in qs:
        out.append(
            {
                "id": str(a.id),
                "role": a.role.code,
                "role_name": a.role.name,
                "organization": {"id": str(a.organization_id), "name": a.organization.name},
                "branch": {"id": str(a.branch_id), "name": a.branch.name} if a.branch_id else None,
                "permissions": sorted(p.codename for p in a.role.permissions.all()),
            }
        )
    return out
