# API Design

Base path: `/api/v1`. JSON only. The OpenAPI schema is at `/api/schema/`, Swagger UI at `/api/docs/`.

## Conventions

* **Auth:** `Authorization: Bearer <access>`. The refresh token lives in the HttpOnly cookie `scp_refresh` (path `/api/v1/auth/`).
* **Pagination:** `?page=&page_size=` (max 100). Response shape: `{count, next, previous, results}`.
* **Filtering:** `?field=value`, `?search=`, `?ordering=-created_at`.
* **Errors**, always in this shape:
  ```json
  { "error": { "code": "validation_error", "message": "Invalid input.",
               "fields": { "seat_number": ["Seat number already exists in this room."] } } }
  ```
  Codes: `validation_error` 400, `not_authenticated` 401, `permission_denied` 403, `not_found` 404, `conflict` 409, `throttled` 429, `server_error` 500.
* **Idempotency** (M4+): mutating booking and payment endpoints accept an `Idempotency-Key` header.
* **Soft delete:** `DELETE` returns 204 and sets `deleted_at`.

## Milestone 1 endpoints

| Method | Path | Permission |
|---|---|---|
| POST | `/auth/register/` | public (throttled) |
| POST | `/auth/login/` | public (throttled) → `{access, user}` + sets refresh cookie |
| POST | `/auth/refresh/` | refresh cookie → `{access}` + rotated cookie |
| POST | `/auth/logout/` | blacklists refresh token and clears the cookie |
| GET/PATCH | `/auth/me/` | authenticated. Includes `assignments` and effective `permissions` per scope. |
| POST | `/auth/change-password/` | authenticated |
| GET | `/roles/` | authenticated staff |
| CRUD | `/organizations/` | create: superuser · view: `organization.view` · update: `organization.manage` |
| CRUD | `/branches/` | create: `branches.create` (org) · update: `branches.manage` |
| GET/PUT | `/branches/{id}/operating-hours/` | `branches.manage` |
| CRUD | `/floors/` `?branch=` | `spaces.manage` |
| CRUD | `/rooms/` `?branch=&floor=&status=&category=` | `spaces.manage` |
| CRUD | `/zones/` `?room=` | `spaces.manage` |
| CRUD | `/seats/` `?room=&zone=&category=&is_active=` | `spaces.manage` |
| POST | `/seats/bulk-generate/` | `spaces.manage`: generates a row/column grid with a numbering pattern |
| CRUD | `/seat-categories/` | `spaces.manage` (system categories are read-only) |
| CRUD | `/facilities/` | `spaces.manage` (platform facilities are read-only) |
| CRUD | `/staff-assignments/` | `staff.manage` |
| GET | `/audit-logs/` | `audit.view` |
| GET | `/admin/overview/` | any staff: counts within the caller's scope |
| GET | `/public/branches/` `?city=&search=` | public: active and public branches only |
| GET | `/public/branches/{id}/` | public: branch with floors, rooms, facilities and hours |
| GET | `/health/` · `/health/ready/` | public liveness / readiness (checks DB and Redis) |

## Milestone 2 endpoints

| Method | Path | Permission |
|---|---|---|
| GET | `/layouts/{room}/` | `spaces.view`. Returns draft, revision, published version and template origin. Before the first save it returns a computed draft (revision 0). |
| PUT | `/layouts/{room}/draft/` `{document, base_revision}` | `layouts.manage`. Returns 409 `revision_conflict` if stale; 400 `invalid_layout` with a structured `report`. |
| POST | `/layouts/{room}/validate/` `{document?}` | `spaces.view`: publish-level report `{valid, errors[], warnings[], stats}` |
| POST | `/layouts/{room}/publish/` `{notes}` | `layouts.manage` → `{version, summary:{created,updated,removed,renumbered}, layout}`. Returns 409 if a seat-removal guard objects. |
| GET | `/layouts/{room}/versions/` · `/versions/{n}/` | `spaces.view` |
| POST | `/layouts/{room}/versions/{n}/restore/` `{base_revision}` | `layouts.manage` |
| POST | `/layouts/{room}/apply-template/` `{template, version_number?, base_revision, keep_room_size}` | `layouts.manage` and template visibility |
| POST | `/layouts/{room}/save-as-template/` `{name, description, arrangement_type, source, branch_only}` | `templates.manage` (org-wide, or branch when `branch_only`) |
| CRUD | `/seating-templates/` (create takes a `document`; PATCH edits metadata only) | read: `spaces.view`; write: `templates.manage`. Platform templates are read-only; used templates can't be deleted (409). |
| GET/POST | `/seating-templates/{id}/versions/` | POST creates a new immutable version |
| POST | `/seating-templates/{id}/duplicate/` `{name, organization?}` | `templates.manage` |
| GET | `/public/room-layouts/{room}/` | public: published layout of active public rooms only |

Room objects now include `has_layout` and `layout_version`.

## Milestones 4–11 endpoints

Customer endpoints live under `/my/...` and only ever return the caller's own records. Staff endpoints are
scoped by the permission shown; rows outside scope return 404.

### Availability, pricing and bookings (M4)

| Method | Path | Permission |
|---|---|---|
| GET | `/availability/rooms/{room}/?start=&end=` | public for public rooms; `spaces.view` for staff. Per-seat status: `available`, `held`, `occupied`, `event`, `unavailable`, `mine` |
| CRUD | `/availability/blocks/` (POST takes `seats[]`, `start`, `end`, `note`) | `spaces.manage`: maintenance blocks in the ledger |
| POST | `/quotes/` `{seats, start, duration_unit, quantity, end?, recurrence?, promo_code?}` | authenticated. The server prices it; nothing is reserved |
| GET/POST | `/my/bookings/` | authenticated. POST holds the seats (`pending_payment`, `hold_expires_at`) or confirms at once when the total is 0. Accepts `Idempotency-Key` |
| GET | `/my/bookings/{id}/` | owner |
| POST | `/my/bookings/{id}/cancel/` · `/extend/` `{quantity}` · `/renew/` | owner. Cancel refunds by branch policy; extend and renew create a linked booking |
| POST | `/my/bookings/auto-allocate/` `{room or branch, count, strategy, …}` | authenticated. Strategies: `first_fit`, `premium_first`, `zone_cluster` |
| GET/POST | `/bookings/` (`?branch=&status=&date_from=&date_to=&room=&search=`) | view: `bookings.view`; POST on behalf of `customer`: `bookings.manage` |
| POST | `/bookings/{id}/cancel/` `{reason, refund_percent?}` · `/extend/` · `/renew/` · `/bookings/auto-allocate/` | `bookings.manage` |
| CRUD | `/pricing-rules/`, `/promo-codes/` | `pricing.manage` |
| GET/POST/PATCH | `/customers/` (`?search=`, `?email=` exact) | `customers.manage` |
| GET/PUT | `/branches/{id}/booking-policy/` | read: `branches.view`; write: `settings.manage` |

`duration_unit`: `hour` (start on a slot boundary, inside opening hours), `day`/`week`/`month` (whole local days from the start date), `custom` (`end` required). `recurrence`: `{frequency: daily|weekly, count}` for hourly and custom bookings.

### Payments (M5)

| Method | Path | Permission |
|---|---|---|
| GET | `/payments/config/` | public: whether online payment is available and which gateway |
| POST | `/payments/orders/` `{kind: booking\|membership\|event_registration, id}` | owner of the payable. Returns checkout parameters; the amount comes from the server. Reuses an open order |
| POST | `/payments/verify/` `{order_id, payment_id, signature}` | owner. HMAC verification, then capture (idempotent) |
| POST | `/payments/simulate/` `{order_id, outcome}` | development only (simulated gateway) |
| POST | `/payments/webhooks/razorpay/` | gateway: signature-verified, idempotent on `X-Razorpay-Event-Id` |
| GET | `/my/payments/` | owner |
| GET | `/payments/` · POST `/payments/offline/` `{kind, id, method, note}` · POST `/payments/{id}/refund/` `{amount, reason}` | `payments.view` / `payments.verify` / `payments.refund` |
| GET | `/refunds/` | `payments.view` |
| GET | `/invoices/{id}/pdf/` (`?download=1`) | owner or `payments.view` |

### Memberships (M6)

| Method | Path | Permission |
|---|---|---|
| CRUD | `/membership-plans/` | `memberships.manage` (org-wide plans need an org-wide grant) |
| GET | `/public/membership-plans/?branch=` | public |
| GET/POST | `/my/memberships/` `{plan, branch, start_date, seat?}` | authenticated |
| POST | `/my/memberships/{id}/renew/` · `/pause/` · `/resume/` · `/cancel/` (pending only) | owner |
| GET/POST | `/memberships/` (POST with `customer`) | `memberships.manage` |
| POST | `/memberships/{id}/renew/` · `/pause/` · `/resume/` · `/cancel/` · `/extend/` `{days, reason}` | `memberships.manage` |

### Events (M7)

| Method | Path | Permission |
|---|---|---|
| CRUD | `/event-categories/` | read `events.view`; write `events.manage` (platform categories read-only) |
| CRUD | `/event-templates/` (create takes `version`); GET/POST `/event-templates/{id}/versions/` | read `events.view`; write `templates.manage` |
| CRUD | `/events/` | read `events.view`; write `events.manage`. Time, room and seating are fixed after publishing |
| POST | `/events/{id}/publish/` · `/close-registration/` · `/reopen-registration/` · `/cancel/` `{reason}` · `/events/from-template/` | `events.manage`. Publish returns 409 `room_unavailable` with `conflicts` if any seat is already claimed |
| GET/POST | `/events/{id}/registrations/` · GET `/events/{id}/seating/` | `events.view` / `events.manage` |
| GET | `/event-registrations/` · POST `/event-registrations/{id}/cancel/` | `events.view` / `events.manage` |
| GET | `/public/events/` · `/public/events/{id}/` · `/public/events/{id}/seating/` | public: published, public events only |
| GET/POST | `/my/event-registrations/` `{event, seat?}` · POST `/{id}/cancel/` | authenticated |

### Real-time and notifications (M8)

| Method | Path | Permission |
|---|---|---|
| WS | `/ws/rooms/{room}/availability/` (`?token=` optional) | public rooms, or rooms in the caller's `spaces.view` scope. Messages: `hello`, `seat.status`, `pong` |
| GET | `/my/notifications/` (`?unread=1`) · `/unread-count/` · POST `/{id}/read/` · `/read-all/` | authenticated (in-app channel) |
| CRUD | `/notification-templates/` | `settings.manage` (platform templates read-only; create an org override) |
| GET | `/notification-logs/` | `settings.manage` |

### Attendance (M9)

| Method | Path | Permission |
|---|---|---|
| GET | `/attendance/my-passes/` | authenticated: signed QR tokens for current and upcoming bookings, memberships and registrations |
| POST | `/attendance/scan/` `{token}` | `bookings.checkin` at the pass's branch. Read-only verification |
| POST | `/attendance/check-in/` `{token, method}` · `/attendance/check-out/` `{token or record}` | `bookings.checkin`. 409 `already_checked_in`, `not_allowed` (outside the window, cancelled …) |
| GET | `/attendance/records/` (`?open=1&today=1&date=`) | `bookings.checkin` |

### Organization sites

| Method | Path | Permission |
|---|---|---|
| GET | `/site/` | public: `mode` (`platform` or `organization`), organization, branding, `primary_url`, `dedicated` |
| GET | `/tenancy/domain-check/?domain=` | public: 200 only for hosts this platform serves (used by Caddy on-demand TLS) |
| GET/POST | `/organizations/{id}/domains/` `{domain}` | read `organization.view`; add a custom domain with `organization.manage` |
| DELETE | `/domains/{id}/` · POST `/domains/{id}/verify/` · `/domains/{id}/make-primary/` | `organization.manage` |
| GET/PATCH | `/organizations/{id}/site-settings/` (multipart for `logo`) | read `organization.view`; write `organization.manage` |
| GET/PUT | `/organizations/{id}/booking-policy/` | organization-wide defaults; branches inherit and may override |
| GET/PUT/DELETE | `/organizations/{id}/payment-settings/` · POST `…/test/` | `organization.manage`. Secrets are write-only; the response lists the organization webhook URL |
| POST | `/payments/webhooks/razorpay/{org slug}/` | gateway, verified with that organization's webhook secret |

Every endpoint is evaluated **on the site it is called on**. An organization site only exposes that organization's data, and tokens issued on one site are rejected on another (`401 wrong_site`). Registration creates an account that belongs to the current site.

### Reports (M10)

`GET /reports/{revenue|occupancy|bookings|memberships|events|branches}/?from=&to=&branch=&organization=&tz=&format=csv`, with `reports.view`. The range is at most 366 days; the default is the last 30 days. JSON has `totals`, breakdowns and `rows`; CSV exports `rows`. `/admin/overview/` now reports live occupancy, bookings, revenue (this month), memberships and events, and `null` only where the caller lacks the permission.
