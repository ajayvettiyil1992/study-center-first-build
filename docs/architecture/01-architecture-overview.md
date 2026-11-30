# Architecture Overview

## 1. Style: modular monolith

One Django project (`backend/`) and one React SPA (`frontend/`), deployed independently.
The backend is split into Django apps with **explicit service layers**. Apps talk to each other
through `services.py` functions, not by reaching into each other's models from views. That
boundary is what lets a module be pulled out into its own service later.

```
                         ┌─────────────────────────────────────────────┐
  Browser (React SPA) ──▶│ Nginx  ── /           → static SPA build    │
                         │        ── /api/*      → Django (ASGI)       │
                         │        ── /ws/*       → Django Channels     │
                         └──────────────┬──────────────────────────────┘
                                        │
             ┌──────────────────────────▼───────────────────────────┐
             │ Django (uvicorn workers)                             │
             │  DRF API · SimpleJWT · drf-spectacular · Channels    │
             │  ┌────────────┐ ┌────────────┐ ┌──────────────────┐  │
             │  │ accounts   │ │ spaces     │ │ availability ◀── single source of
             │  │ orgs/branch│ │ layouts    │ │  (GiST exclusion)│   truth for seat time
             │  └────────────┘ └────────────┘ └──────▲───────────┘  │
             │  bookings · memberships · events ─────┘ (all claim   │
             │  pricing · payments · notifications     seats through│
             │  attendance · analytics · audit         this service)│
             └───────┬───────────────────────┬──────────────────────┘
                     │                       │
              PostgreSQL 16            Redis 7 ── Celery worker / beat
              (JSONB, tstzrange,              ── Channels layer
               btree_gist)                    ── cache
```

## 2. Core architectural decisions

| # | Decision | Reason |
|---|----------|--------|
| D1 | **Shared-schema multi-tenancy.** Every tenant-owned row carries `organization` (directly or via `branch`). | Simple, one migration path, cross-org reporting for Super Admin. Isolation is enforced in one place: the scoped queryset base class. |
| D2 | **Denormalised `branch` FK on Floor, Room, StudyZone, Seat.** | Every authorization check and availability query filters by branch. Avoids 3–4 joins on hot paths. It's set from the parent on save and validated for consistency. |
| D3 | **RBAC = Role + Permission tables + scoped StaffAssignment.** An assignment is `(user, organization, branch?, role)`. A null branch means "all branches of the org". Super Admin = `is_superuser`. | Data-driven permissions, enforced in DRF permission classes and querysets, never only in the UI. |
| D4 | **One availability ledger: `SeatAllocation`.** Every claim on seat time (hold, booking item, event allocation, assigned-seat membership, maintenance block) is one row with `tstzrange period`. A PostgreSQL `EXCLUDE USING gist (seat_id WITH =, period WITH &&) WHERE (is_active)` constraint makes double booking **impossible at the database level**, whatever the code path. | This meets the "centralised availability service" and "never two overlapping confirmations" requirements. Application checks give friendly errors; the constraint is the guarantee. |
| D5 | **Holds are allocations too.** A hold is an active allocation with `expires_at`. Expired holds are released lazily inside the claiming transaction (with row locks) and eagerly by Celery beat. | A seat in checkout can't be taken by someone else, and an abandoned checkout frees itself. |
| D6 | **Layout = versioned JSONB document; seats = relational inventory.** `LayoutVersion.document` (JSONB, schema-validated on the server) is the single source for both 2D and 3D. Publishing a version upserts `Seat` rows keyed by the stable object id (`Seat.layout_key`). | 2D and 3D render the same data. Bookings point at relational seats with real FKs and constraints. Old versions stay immutable. |
| D7 | **Canonical units: centimetres, origin top-left, +y down, rotation in degrees clockwise.** 2D: `px = cm × zoom`. 3D: `world (m) = cm / 100`, with `z = y`. | One coordinate system, two pure converters (`editor/geometry.ts`, `three/units.ts`). |
| D8 | **Templates are copied, never linked live.** Using a template copies the pinned `TemplateVersion` into the room/event layout. | Editing a template can't mutate published events or reservations. |
| D9 | **Payments: gateway adapter interface** (`PaymentGateway` protocol; Razorpay is the first implementation). Confirmation happens only after server-side signature verification or a verified webhook, and is idempotent on the gateway order/payment id. | Never trust the client. Other gateways can be added later. |
| D10 | **Money = `Decimal(12,2)` + ISO currency (default INR).** Prices come only from the pricing engine on the server. The client is shown a quote and never sends a price. | No hardcoded prices, no client-side price tampering. |
| D11 | **Soft delete** on infrastructure and catalogue entities (`deleted_at`). Unique constraints are conditional on `deleted_at IS NULL`. Financial and ledger rows are never deleted. | Recoverability and audit; history keeps its references. |
| D12 | **Refresh token in an HttpOnly, SameSite=Strict cookie; access token in memory.** Rotation and blacklist are on. | XSS can't steal the long-lived token. In dev and prod the SPA and API share an origin (Vite proxy / Nginx), so the strict cookie works. |
| D14 | **Organization sites by host name.** `TenantMiddleware` resolves the request's host to an organization: `<slug>.PLATFORM_DOMAIN`, a DNS-verified custom domain, or `DEDICATED_ORGANIZATION`. The result is a context variable. Public querysets filter on it, and `rbac.scope_for` intersects every staff scope with it, so even super admins only see that organization on its site. Customer accounts are per organization (`User.organization`, email unique per organization); a platform account works on an organization site only for super admins and that organization's staff. Each organization takes payments on its own Razorpay account (keys encrypted at rest). | One deployment serves many organizations, each with its own address and brand. Shared-schema isolation (D1) is kept, with the site acting as a second, mandatory filter. A dedicated install is the same image with one setting. |
| D13 | **Real-time updates are a projection.** After a commit, the availability service publishes `seat.status` events to a Channels group per room (`room.<id>`). Clients patch their TanStack Query cache. | Clients never decide availability. A websocket message only tells them to update. |

## 3. Backend module map

| App | Owns | Milestone |
|-----|------|-----------|
| `core` | Base models (UUID, timestamps, soft delete), pagination, exception format, health checks, scoped viewset base | M1 |
| `accounts` | User, Role, Permission, StaffAssignment, auth endpoints, RBAC service | M1 |
| `organizations` | Organization, OrganizationSetting | M1 |
| `branches` | Branch, BranchSetting, OperatingHours | M1 |
| `spaces` | Floor, Room, StudyZone, Seat, SeatCategory, Facility | M1 |
| `audit` | AuditLog and the `record()` service | M1 |
| `layouts` | Layout, LayoutVersion, SeatingTemplate, TemplateVersion, document schema, seat sync | M2 |
| `availability` | SeatAllocation ledger, exclusion constraint, availability queries, allocation strategies | M4 |
| `pricing` | PricingRule, PromoCode, quote engine | M4 |
| `bookings` | Booking, BookingItem, SeatHold façade, BookingStatusHistory | M4 |
| `payments` | Payment, Refund, Invoice, PaymentWebhookLog, gateway adapters | M5 |
| `memberships` | PricingPlan (membership plan), Membership, MembershipEntitlement, MembershipHistory | M6 |
| `events` | EventCategory, Event, EventTemplate, EventRegistration, EventLayout | M7 |
| `notifications` | Notification, NotificationTemplate, NotificationLog, channel adapters (email; WhatsApp later) | M8 |
| `realtime` | Channels consumers and group broadcasting | M8 |
| `attendance` | CheckInRecord, QR token signing and verification | M9 |
| `analytics` | Read-only reporting queries and CSV export | M10 |

## 4. Request lifecycle and authorization

1. `JWTAuthentication` resolves `request.user`.
2. A `ScopedModelViewSet` subclass declares `scope_permission = "spaces.manage"` and `branch_lookup = "branch"`.
3. `get_queryset()` is filtered to the branches and organizations the user holds that permission for (`rbac.scope_for(user, perm)`). Rows outside scope return **404, not 403**, so their existence isn't leaked.
4. On create/update, `perform_create` re-checks the permission against the **target** branch or organization in the payload. This stops someone creating a room in another tenant's floor.
5. Mutations write an `AuditLog` row in the same transaction.

Public catalogue endpoints (`/api/v1/public/...`) are read-only and `AllowAny`. They expose only `status=active, is_public=true` branches and their published structure.

## 5. Frontend architecture

```
src/
  app/        providers (QueryClient, Router, Toaster), router definition
  components/ ui/ (shadcn-style primitives), shared composites (DataTable, PageHeader, EmptyState)
  features/   vertical slices: auth, organizations, branches, spaces, ... (api hooks + forms + pages)
  layouts/    PublicLayout, AdminLayout (sidebar + breadcrumbs), CustomerLayout
  pages/      route-level pages that compose feature components
  services/   api client (fetch wrapper, token refresh, error normalisation)
  stores/     zustand: auth session, editor state (M2)
  types/      API DTO types
  utils/      formatting, cn()
  editor/     React Konva floor-plan designer (M2)
  three/      React Three Fiber renderer (M3)
```

* Server state goes through TanStack Query only. Zustand holds client/session state only (auth, editor working copy).
* Forms use React Hook Form + Zod. Zod schemas mirror server validation for UX, but the server stays authoritative and its field errors are mapped back onto the form.
* Role-aware navigation is a convenience only. Every action is re-authorized by the API.

## 6. Deployment topology

`docker-compose.yml` runs `nginx` (SPA + reverse proxy), `backend` (uvicorn ASGI), `worker` (Celery), `beat` (Celery beat), `db` (PostgreSQL 16), and `redis` (Redis 7). Frontend and backend images build independently. The same compose file runs on an Ubuntu VPS or EC2. See `docs/deployment/`.
