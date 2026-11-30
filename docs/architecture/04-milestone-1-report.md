# Milestone 1 report: platform foundation

## Delivered

**Backend**
* Split settings (base, dev, test, prod) driven by environment variables. Uniform error envelope. Pagination, filtering, search and ordering. Throttling, with a stricter `auth` scope. OpenAPI/Swagger. Liveness and readiness checks.
* Custom `User` (email login, case-insensitive unique). JWT with access token in memory, refresh in an HttpOnly SameSite=Strict cookie, plus rotation and blacklisting. Endpoints: register, login, refresh, logout, me, change password.
* RBAC: `Role`, `Permission`, `StaffAssignment` (org-wide or branch-scoped), 4 system roles and 25 permissions seeded by migration, `sync_roles` command.
* `ScopedModelViewSet`: one place that enforces tenant isolation (404 outside scope), target-scope write checks (403), scoped foreign-key choices, immutable parents, soft delete with cascade, and audit records in the same transaction.
* Models and APIs for Organizations, Branches (with operating hours and facilities), Floors, Rooms, Study zones, Seats (layout geometry and stable `layout_key` for M2/M3), Seat categories and Facilities (system defaults plus per-organization custom entries), Staff assignments and Audit logs.
* Atomic **bulk seat generation** with three numbering schemes (A01 / 1-01 / 001), prefix, padding and row offset. It refuses with 409 if any number already exists, so nothing is ever partially created.
* Public catalogue (only active, public branches) and a scoped admin overview. Figures for future modules are `null`, not invented.
* `seed_demo` command, which refuses to run when DEBUG is off and labels everything it creates `[DEMO]`.

**Frontend**
* Vite + TypeScript (strict) + Tailwind + shadcn-style primitives (Radix), TanStack Query, Zustand, React Hook Form + Zod, Lucide, Sonner.
* API client with single-flight refresh on 401 and server field errors mapped onto forms.
* Admin shell with a role-aware sidebar. Items for future milestones are visibly disabled and tagged M2–M11.
* Complete CRUD screens with search, filters, sorting, pagination, empty states, skeletons and confirm dialogs: Organizations, Branches (+ operating-hours editor), Floors, Rooms, Seats (+ grid generator with live numbering preview), Seat categories, Staff (role assignment), Audit logs (with change diff).
* Public site: Home, Study Centers (search), Branch details (floors, rooms, hours), About, Login, Register, customer dashboard, profile and password change.

**Infrastructure**
* `docker-compose.dev.yml` (Postgres and Redis) and `docker-compose.yml` (nginx, backend, migrate, worker, beat, db, redis) with health checks. Backend and frontend Dockerfiles, Nginx config (SPA, API, WebSocket proxy, auth rate limit, security headers), backup script, deployment guide.

## Verification

| Check | Result |
|---|---|
| `pytest` (62 tests against PostgreSQL 16) | ✅ 62 passed |
| `ruff check` | ✅ clean |
| `vitest` (11 tests: numbering, permission hints, API refresh and errors, login form) | ✅ 11 passed |
| `tsc` strict type check and `vite build` | ✅ |
| Manual smoke test of WF1 through the Vite proxy (login → cookie → refresh → branch → floor → room → bulk seats → public detail → overview → logout → refresh is 401) | ✅ |
| Full production compose stack built and run, smoke-tested through Nginx | ✅ |

Isolation coverage (`tests/test_isolation.py`):
* An org admin sees only their own organization.
* A branch manager sees only their branch and can't create or delete branches.
* A receptionist can read but not write.
* A customer sees nothing and can create nothing.
* Cross-tenant GET, PATCH and DELETE return 404.
* Cross-tenant foreign keys are rejected.
* Staff role grants are scoped.

## Acceptance workflows

* **WF1 (Study center setup):** ✅ via the API (test `test_full_setup_workflow`, smoke test) and via the UI screens.
* **WF11 (Multi-branch management), partial:** ✅ scoped management and isolation. Consolidated reports arrive in M10.

## Deviations and notes

* **Python version:** the dev machine has Python 3.10, so local tests ran on 3.10. Docker images use Python 3.12. Django 5.2 LTS supports both and no 3.11+-only syntax is used.
* **Dev ports:** 55432 (Postgres) and 56379 (Redis), because 5433 and 6380 were already in use on the dev machine.
* **shadcn/ui:** components are written in the shadcn pattern (Radix + CVA + Tailwind tokens) rather than generated with the interactive CLI. They behave the same and are owned in `src/components/ui`.
* **Selects:** native `<select>` elements styled to match. A searchable combobox will be added where lists grow large (customers, seats).
* **Organization and branch settings:** the `OrganizationSetting` and `BranchSetting` key-value models exist. Their API and UI ship with the Settings screen (M11), where the first real settings (hold duration, cancellation policy) are introduced alongside bookings.
* **Bundle size:** 608 kB (184 kB gzip). Route-level code splitting will be added in M2/M3 so the Konva and Three.js code only loads on the pages that use it.
