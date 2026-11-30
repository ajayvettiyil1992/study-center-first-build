# Database Design

PostgreSQL 16. All primary keys are UUIDv4. Every table has `created_at` / `updated_at`.
Tables marked **(SD)** are soft-deleted (`deleted_at`). Their unique constraints apply only to live rows (`WHERE deleted_at IS NULL`).
Extensions used: `btree_gist` (M4) and `pgcrypto` (not required; UUIDs are generated in Python).

## ER diagram

```mermaid
erDiagram
    %% ── IDENTITY ───────────────────────────────
    User ||--o{ StaffAssignment : has
    Role ||--o{ StaffAssignment : grants
    Role }o--o{ Permission : includes
    Organization ||--o{ StaffAssignment : scopes
    Branch |o--o{ StaffAssignment : "optionally narrows"

    %% ── INFRASTRUCTURE ─────────────────────────
    Organization ||--o{ Branch : owns
    Organization ||--o{ OrganizationSetting : configures
    Branch ||--o{ BranchSetting : configures
    Branch ||--o{ OperatingHours : opens
    Branch ||--o{ Floor : contains
    Floor ||--o{ Room : contains
    Room ||--o{ StudyZone : divides
    Room ||--o{ Seat : contains
    StudyZone |o--o{ Seat : groups
    SeatCategory ||--o{ Seat : classifies
    Facility }o--o{ Branch : offers
    Facility }o--o{ Room : offers
    Facility }o--o{ Seat : offers

    %% ── LAYOUT (M2) ────────────────────────────
    Room ||--o| Layout : "has one"
    Layout ||--o{ LayoutVersion : versions
    Layout |o--|| LayoutVersion : "published_version"
    SeatingTemplate ||--o{ TemplateVersion : versions
    TemplateVersion |o--o{ LayoutVersion : "seeded from"

    %% ── AVAILABILITY + BOOKING (M4) ────────────
    Seat ||--o{ SeatAllocation : "time claims (GiST EXCLUDE)"
    User ||--o{ Booking : places
    Booking ||--|{ BookingItem : contains
    BookingItem ||--|| SeatAllocation : claims
    SeatHold ||--|| SeatAllocation : claims
    Booking ||--o{ BookingStatusHistory : logs
    BookingItem ||--o{ CheckInRecord : attended

    %% ── PRICING / MEMBERSHIP (M4, M6) ──────────
    Organization ||--o{ PricingRule : defines
    Organization ||--o{ PromoCode : issues
    Organization ||--o{ PricingPlan : sells
    PricingPlan ||--o{ Membership : subscribed
    User ||--o{ Membership : holds
    Membership ||--o{ MembershipEntitlement : grants
    Membership ||--o{ MembershipHistory : logs
    Membership |o--o{ SeatAllocation : "assigned seat"

    %% ── EVENTS (M7) ────────────────────────────
    EventCategory ||--o{ Event : categorises
    EventTemplate |o--o{ Event : "created from"
    Room ||--o{ Event : hosts
    Event ||--o| EventLayout : "frozen layout copy"
    Event ||--o{ EventRegistration : accepts
    EventRegistration |o--|| SeatAllocation : "seat claim"
    Event ||--o{ SeatAllocation : "room block"

    %% ── PAYMENTS (M5) ──────────────────────────
    Booking |o--o{ Payment : "paid by"
    Membership |o--o{ Payment : "paid by"
    EventRegistration |o--o{ Payment : "paid by"
    Payment ||--o{ Refund : refunds
    Payment ||--o| Invoice : invoices
    PaymentWebhookLog }o--o| Payment : references

    %% ── COMMUNICATION / SYSTEM ─────────────────
    NotificationTemplate ||--o{ Notification : renders
    Notification ||--o{ NotificationLog : attempts
    User ||--o{ AuditLog : performs
```

## Milestone 1 tables (implemented)

### accounts_user
| column | type | notes |
|---|---|---|
| id | uuid PK | |
| email | citext-like varchar(254) **unique (lower)** | login identifier |
| full_name | varchar(150) | |
| phone | varchar(20) | optional |
| password | varchar | PBKDF2/Argon2 hash (Django) |
| is_active, is_staff, is_superuser | bool | `is_superuser` = Super Admin |
| date_joined, last_login | timestamptz | |

### accounts_role / accounts_permission / accounts_role_permissions
`Role(code unique, name, scope ∈ {organization, branch}, is_system)`, `Permission(codename unique, description)`.
Seeded by data migration (see `docs/architecture/02-rbac.md`).

### accounts_staffassignment
`(user FK, organization FK, branch FK null, role FK, is_active)`. Unique `(user, organization, branch, role)` with `NULLS NOT DISTINCT` (PostgreSQL 15+). Check: a branch-scoped role requires `branch`.

### organizations_organization (SD)
`name, slug (unique live), legal_name, email, phone, website, tax_id, status ∈ {active, suspended}`.

### organizations_organizationsetting / branches_branchsetting
Key/value: `(owner FK, key, value jsonb)`, unique `(owner, key)`.

### branches_branch (SD)
`organization FK, name, slug (unique per org, live), description, address_line1/2, city, state, postal_code, country, latitude, longitude, phone, email, timezone, status ∈ {draft, active, inactive}, is_public`. Indexes: `(organization, status)`, `city`.

### branches_operatinghours
`branch FK, weekday 0–6, opens_at, closes_at, is_closed`. Unique `(branch, weekday)`. Check: `is_closed OR closes_at > opens_at`.

### spaces_facility
`organization FK null (null = platform-wide), code, name, icon, applies_to ∈ {branch, room, seat, any}`. Unique `(organization, code)`.

### spaces_seatcategory
`organization FK null (null = system default), code, name, is_premium, color, sort_order`. Seeded defaults: standard, premium, window, private_cubicle, group_study, examination.

### spaces_floor (SD)
`branch FK, name, level int, description`. Unique live `(branch, level)`.

### spaces_room (SD)
`branch FK (denorm), floor FK, name, number, category, length, width, height decimal(8,2), unit ∈ {m, ft, cm}, capacity int, status ∈ {active, inactive, maintenance}`. Unique live `(floor, number)`. Checks: positive dimensions.

### spaces_studyzone (SD)
`branch FK (denorm), room FK, code, name, description`. Unique live `(room, code)`.

### spaces_seat (SD)
`branch FK (denorm), floor FK (denorm), room FK, zone FK null, category FK, seat_number, layout_key (stable 2D/3D id), x, y, width, height, rotation (cm / degrees), tier ∈ {standard, premium}, has_power_socket, is_active, maintenance_status ∈ {ok, under_maintenance}, notes`.
Unique live `(room, seat_number)` and `(room, layout_key)`. Indexes `(branch, is_active)`, `(room, category)`.

### audit_auditlog
`actor FK null, organization FK null, branch FK null, action, entity_type, entity_id, changes jsonb, ip, user_agent, created_at`. Indexes `(organization, created_at)`, `(entity_type, entity_id)`. Never updated or deleted by the app.

## Milestone 2 tables (implemented)

| Table | Key columns and constraints |
|---|---|
| `layouts_layout` | `room` one-to-one, `branch` (denormalised), `draft_document` jsonb, `draft_revision`, `draft_updated_by`, `draft_source_template_version` FK, `published_version` FK |
| `layouts_layoutversion` | `layout` FK, `version_number` (unique per layout), `document` jsonb (immutable), `notes`, `seat_count`, `object_count`, `created_by`, `source_template_version` FK |
| `layouts_layoutobject` | `version` FK, `object_id` (unique per version), `object_type` (indexed), `seat` FK (nullable), geometry, `properties` jsonb |
| `layouts_seatingtemplate` (SD) | `organization` FK null (platform), `branch` FK null, `name` unique live per (organization, branch) with `NULLS NOT DISTINCT`, `arrangement_type`, `current_version` FK |
| `layouts_templateversion` | `template` FK, `version_number` unique per template, `document` jsonb, `notes`, `seat_count` |

## Milestones 4–9 tables (implemented)

| Table | Key columns and constraints |
|---|---|
| `availability_seatallocation` | `seat` FK, `room`/`branch` (denormalised), `period tstzrange [)`, `kind ∈ {hold, booking, event, membership, maintenance}`, `is_active`, `expires_at` (holds), `user`, `source_type`/`source_id`, `released_at`, `release_reason`. **`EXCLUDE USING gist (seat_id WITH =, period WITH &&) WHERE (is_active)`** (`seat_no_overlap`, needs `btree_gist`); check: holds have an expiry; partial GiST index `(room, period) WHERE is_active` |
| `pricing_pricingrule` | `organization`, `branch?`, `room?`, `seat_category?`, `tier`, `duration_unit`, `price decimal(12,2) ≥ 0`, `currency`, `tax_percent`, `priority`, `valid_from/until`, `is_active` |
| `pricing_promocode` | unique `(upper(code), organization)`, `discount_type`, `value` (percent ≤ 100), `max_discount`, `min_subtotal`, validity window, `max_redemptions`, `per_user_limit` |
| `bookings_booking` | `reference` unique, `organization`/`branch`, `user`, `created_by`, `status`, `payment_status`, `duration_unit`, `quantity`, `starts_at`/`ends_at`, money columns, `promo_code`, `hold_expires_at`, `parent` + `relation` (extension/renewal), `recurrence` jsonb, `quote_snapshot` jsonb |
| `bookings_bookingitem` | `booking`, `seat`, `room`, **`allocation` one-to-one**, `starts_at`/`ends_at`, `units`, `unit_price`, `amount`, `discount`, `tax`, `covered_by` jsonb (membership) |
| `bookings_bookingstatushistory` | `booking`, `from_status`, `to_status`, `actor`, `note` |
| `bookings_idempotencyrecord` | unique `(user, key, endpoint)`, stored response |
| `payments_payment` | `reference` unique, `payable_type` + `payable_id` (booking, membership, event registration), `amount > 0`, `status`, `method`, `gateway`, **`gateway_order_id` unique, `gateway_payment_id` unique**, `refunded_amount ≤ amount`, `verified_by` |
| `payments_refund` | `payment`, `amount > 0`, `status`, `gateway_refund_id` unique |
| `payments_invoice` / `payments_invoicesequence` | invoice one-to-one with payment; `number` unique per organization (`INV-YYYY-NNNNNN`, from a row-locked per-org/year sequence); seller, buyer and lines snapshotted |
| `payments_paymentwebhooklog` | **`event_id` unique** (idempotency), `payload` jsonb, `signature_valid`, `processed`, `error` |
| `memberships_membershipplan` | `organization`, `branch?`, `seat_mode ∈ {flexible, assigned}`, `seat_category?`, duration, price, tax, `hours_quota`, `daily_hours_limit`, `max_pause_days`, `is_public` |
| `memberships_membership` | `reference`, `user`, `plan`, `branch`, `status`, `starts_at < ends_at`, `assigned_seat?`, **`allocation` one-to-one (assigned seats)**, money, `hold_expires_at`, pause tracking, `renewed_from` |
| `memberships_membershipentitlement` / `…history` | entitlements granted (`seat_access`, `assigned_seat`, `hours_quota`, `daily_hours`); lifecycle log |
| `events_eventcategory` | platform (`organization` NULL) or organization categories, unique `(organization, code)` |
| `events_eventtemplate` / `events_eventtemplateversion` | versioned settings; version pins an optional seating `TemplateVersion` |
| `events_event` | `reference`, `room` (branch/org denormalised), `template_version?`, schedule (`starts_at < ends_at`), capacity, price, `seat_selection`, `status`, registration window |
| `events_eventlayout` | one-to-one with event: **frozen** `document` jsonb, `source ∈ {room, template, none}` |
| `events_eventregistration` | `reference`, `event`, `user`, `status`, `seat_object_id`/`seat_number`, money, `hold_expires_at`. Partial unique: one active registration per `(event, user)` and per `(event, seat_object_id)` |
| `notifications_notificationtemplate` | unique `(organization, code, channel)` NULLS NOT DISTINCT; Django-template subject/body |
| `notifications_notification` / `…log` | one row per user × channel (`in_app`, `email`, `whatsapp`), `status`, `read_at`, related object; one log row per delivery attempt |
| `attendance_checkinrecord` | `branch`, `user`, `kind`, `booking_item?`/`membership?`/`registration?`, `subject_id`, `checked_in_at`, `checked_out_at`, `method`. **Partial unique `(kind, subject_id) WHERE checked_out_at IS NULL`**: no double check-in |

Events block seat time with one `event` allocation per room seat at publish. Assigned-seat memberships hold one `membership` allocation for their period. Because both live in the same ledger as bookings, the exclusion constraint guarantees none of them can overlap.
