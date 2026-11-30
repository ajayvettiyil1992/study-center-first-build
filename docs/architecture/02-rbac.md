# Roles, Permissions and Tenant Isolation

## Roles

| Role code | Scope | Assigned via |
|---|---|---|
| `super_admin` | platform | `User.is_superuser = true` (implicitly holds every permission everywhere) |
| `org_admin` | organization | StaffAssignment with `branch = NULL` |
| `branch_manager` | branch | StaffAssignment with `branch` set |
| `receptionist` | branch | StaffAssignment with `branch` set |
| `event_manager` | branch or organization | StaffAssignment (branch optional) |
| customer | none | any authenticated user. Customer abilities apply to the user's own records, not to staff permissions. |

## Permission codenames (seeded)

| Codename | org_admin | branch_manager | receptionist | event_manager |
|---|:-:|:-:|:-:|:-:|
| `organization.view` | ✔ | ✔ | ✔ | ✔ |
| `organization.manage` | ✔ | | | |
| `branches.view` | ✔ | ✔ | ✔ | ✔ |
| `branches.manage` | ✔ | ✔¹ | | |
| `branches.create` | ✔ | | | |
| `spaces.view` | ✔ | ✔ | ✔ | ✔ |
| `spaces.manage` | ✔ | ✔ | | |
| `layouts.manage` | ✔ | ✔ | | |
| `templates.manage` | ✔ | ✔ | | ✔ |
| `staff.view` | ✔ | ✔ | | |
| `staff.manage` | ✔ | | | |
| `pricing.manage` | ✔ | | | |
| `bookings.view` | ✔ | ✔ | ✔ | |
| `bookings.manage` | ✔ | ✔ | ✔ | |
| `bookings.checkin` | ✔ | ✔ | ✔ | ✔ |
| `customers.manage` | ✔ | ✔ | ✔ | |
| `payments.view` | ✔ | ✔ | ✔ | |
| `payments.verify` | ✔ | ✔ | ✔ | |
| `payments.refund` | ✔ | ✔ | | |
| `events.view` | ✔ | ✔ | ✔ | ✔ |
| `events.manage` | ✔ | ✔ | | ✔ |
| `memberships.manage` | ✔ | ✔ | ✔ | |
| `reports.view` | ✔ | ✔ | | ✔ |
| `audit.view` | ✔ | ✔ | | |
| `settings.manage` | ✔ | ✔¹ | | |

¹ Only for the branches the user is assigned to. Branch managers can edit a branch but not create one.

Permissions live in the database (`accounts_role_permissions`), so a deployment can tune them.
The defaults above are applied by a data migration and can be re-applied with
`python manage.py sync_roles`.

## Scope resolution

`apps.accounts.rbac.scope_for(user, codename) -> Scope`

* `Scope.all` is true for superusers.
* `Scope.org_ids` holds organizations where the user has an org-wide assignment (branch NULL) granting the codename.
* `Scope.branch_ids` holds branches where the user has a branch assignment granting the codename.
* A queryset is in scope when `organization_id IN org_ids OR branch_id IN branch_ids`.

The result is cached on the request object, so a request runs at most one assignment query per codename.

## Enforcement points

1. **Querysets.** `ScopedModelViewSet.get_queryset()` applies the scope filter for `view_permission` on reads and `manage_permission` on writes. Out-of-scope objects return 404.
2. **Writes.** `perform_create` / `perform_update` check the target organization or branch from the validated payload. This blocks moving an object into another tenant.
3. **Serializer FK fields.** Related-object querysets (for example `floor` on `Room`) are limited to in-scope rows, so a foreign key can't point across tenants.
4. **Tests.** `tests/test_isolation.py` runs every M1 endpoint as a user from org A against org B's data.
