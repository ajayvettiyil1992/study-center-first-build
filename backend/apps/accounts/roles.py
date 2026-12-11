"""Default role → permission matrix. Source of truth for seeding (docs/architecture/02-rbac.md)."""

PERMISSIONS: dict[str, str] = {
    "organization.view": "View organization profile",
    "organization.manage": "Edit organization profile and settings",
    "branches.view": "View branches",
    "branches.create": "Create branches in an organization",
    "branches.manage": "Edit branches, operating hours and branch settings",
    "spaces.view": "View floors, rooms, zones and seats",
    "spaces.manage": "Create and edit floors, rooms, zones, seats, categories and facilities",
    "layouts.manage": "Design and publish floor plans",
    "templates.manage": "Manage seating and event templates",
    "staff.view": "View staff assignments",
    "staff.manage": "Assign and revoke staff roles",
    "pricing.manage": "Configure pricing rules and promotions",
    "bookings.view": "View bookings",
    "bookings.manage": "Create and modify bookings on behalf of customers",
    "bookings.checkin": "Check customers in and out",
    "customers.manage": "Register and edit customers",
    "payments.view": "View payments",
    "payments.verify": "Verify offline payments",
    "payments.refund": "Issue refunds",
    "events.view": "View events",
    "events.manage": "Create and manage events",
    "memberships.manage": "Manage memberships",
    "reports.view": "View reports and analytics",
    "audit.view": "View audit logs",
    "settings.manage": "Manage settings",
    "billing.view": "View what the organization owes the platform",
    "billing.manage": "Choose the platform pricing model and allowed users of branches and parking areas",
    "support.view": "See customers' support tickets",
    "support.manage": "Answer customers' support tickets and change their status",
    "support.platform": "Raise and follow support tickets with the platform",
}

ORG_ADMIN = "org_admin"
BRANCH_MANAGER = "branch_manager"
RECEPTIONIST = "receptionist"
EVENT_MANAGER = "event_manager"

SCOPE_ORGANIZATION = "organization"
SCOPE_BRANCH = "branch"
SCOPE_ANY = "any"

ROLES: dict[str, dict] = {
    ORG_ADMIN: {
        "name": "Organization Admin",
        "scope": SCOPE_ORGANIZATION,
        "permissions": list(PERMISSIONS),
    },
    BRANCH_MANAGER: {
        "name": "Branch Manager",
        "scope": SCOPE_BRANCH,
        "permissions": [
            "organization.view", "branches.view", "branches.manage", "spaces.view", "spaces.manage",
            "layouts.manage", "templates.manage", "staff.view", "bookings.view", "bookings.manage",
            "bookings.checkin", "customers.manage", "payments.view", "payments.verify", "payments.refund",
            "events.view", "events.manage", "memberships.manage", "reports.view", "audit.view",
            "settings.manage", "support.view", "support.manage",
        ],
    },
    RECEPTIONIST: {
        "name": "Receptionist",
        "scope": SCOPE_BRANCH,
        "permissions": [
            "organization.view", "branches.view", "spaces.view", "bookings.view", "bookings.manage",
            "bookings.checkin", "customers.manage", "payments.view", "payments.verify", "events.view",
            "memberships.manage", "support.view", "support.manage",
        ],
    },
    EVENT_MANAGER: {
        "name": "Event Manager",
        "scope": SCOPE_ANY,
        "permissions": [
            "organization.view", "branches.view", "spaces.view", "templates.manage", "bookings.checkin",
            "events.view", "events.manage", "reports.view",
        ],
    },
}


def sync_roles(Role, Permission) -> None:
    """Idempotently create/update system roles and permissions. Accepts (historical) model classes."""
    perms = {}
    for codename, description in PERMISSIONS.items():
        perm, _ = Permission.objects.update_or_create(codename=codename, defaults={"description": description})
        perms[codename] = perm
    for code, spec in ROLES.items():
        role, _ = Role.objects.update_or_create(
            code=code, defaults={"name": spec["name"], "scope": spec["scope"], "is_system": True}
        )
        role.permissions.set([perms[c] for c in spec["permissions"]])
