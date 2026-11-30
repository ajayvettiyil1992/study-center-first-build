# Milestones 3–11 report

This report covers the 3D view, the booking engine, payments, memberships, events, real-time updates and notifications, QR check-in, reports, and the M11 hardening work.

## Delivered

| Milestone | Backend | Frontend |
|---|---|---|
| **M3** 3D visualization | (uses the M2 layout document and `/public/room-layouts/`) | `src/three/`: pure scene builder (`scene.ts`, `units.ts`) plus an R3F renderer with one InstancedMesh per part type, `frameloop="demand"`, perspective, isometric and top cameras, orbit and pan, seat picking and hover labels, full screen, cut-away walls, and a WebGL fallback. Shown in the designer (3D button), the admin **3D Preview**, and the customer room page. Lazy-loaded chunk. |
| **M4** Availability, pricing, bookings | `availability` ledger with the GiST exclusion constraint; holds that expire, released lazily inside each claim and eagerly by Celery; availability query; strategies `first_fit`, `premium_first`, `zone_cluster`; maintenance blocks. `pricing`: most-specific rule wins, per-line tax, promo codes with usage limits serialised by row lock, membership coverage hook. `bookings`: hourly, day, week, month and custom bookings, multi-seat (atomic), weekly or daily recurrence, cancel with a refund policy, extend, renew, staff bookings for customers, `Idempotency-Key`, status history, per-branch policy (`booking_policy` setting), seat-removal guard for layout publishing. | Customer room page: time picker in the branch timezone, live 2D seat map, 3D toggle, server quote, promo code, book, then pay. Account: my bookings, booking detail with hold countdown, pay, cancel, extend, renew, QR pass and invoice. Admin: Bookings (filters, detail, new booking for a customer on the seat map, desk payment, cancel with refund %), Pricing (rules, promo codes), Customers, Settings (booking policy). |
| **M5** Payments | Gateway protocol. `RazorpayGateway` (SDK) and `SimulatedGateway` (same HMAC-SHA256 signatures; refused in production). Orders priced by the payable; signature-verified capture; webhooks with signature check and event-id idempotency; automatic refund when a hold was lost before payment; partial and full refunds; desk payments; reconciliation job; invoices numbered per organization and year, rendered as PDF with ReportLab. Generic *payable* registry (booking, membership, event registration). | `useCheckout()` opens Razorpay Checkout, or a test dialog when using the simulated gateway. Admin Payments: refunds, invoices. Account: payments and invoices. |
| **M6** Memberships | Plans (flexible or assigned seat, quotas, daily limits, pause allowance), purchase (assigned seats claim the ledger for the whole period), activation on payment, renew (same seat), staff extension, pause/resume (adds the paused days, extends the seat claim), cancel, expiry job. Flexible plans make covered hourly bookings free through the pricing coverage hook. | Plans on the branch page with purchase flow; account memberships (pay, pause, resume, renew, usage); admin Members and Plans (sell, desk payment, extend, pause, resume, renew, cancel). |
| **M7** Events | Categories (seeded), versioned templates (pin a seating template version), events with a state machine, frozen `EventLayout`, publishing blocks the room in the ledger (409 lists conflicts), registrations with capacity and seat choice or auto-assignment serialised per event, paid registrations through payments, cancellations refund, an event cancellation refunds everyone. | Public Events list and detail with seat choice; account My events; admin Events (create, from template, publish, close or reopen, cancel, registrations, register a customer, desk payment) and Event templates (new version on every edit). |
| **M8** Real-time and notifications | Channels consumer `ws/rooms/{id}/availability/` fed by the ledger's after-commit listener (Redis layer); JWT via `?token=`. Domain-event bus (handlers run after commit) → notification templates (platform defaults with organization overrides) → in-app, email (Celery, retries, delivery log), WhatsApp adapter interface. Reminders for bookings (1 h), events (24 h) and membership expiry (3 days). | `useRoomLive()` with backoff and refetch on change (no client-side availability decisions); notification bell and inbox; admin Notifications (templates, delivery log). |
| **M9** QR check-in | Signed passes (`SC1.` + Django signer, own salt), resolve and verify with time windows and status rechecked on every scan, check-in and check-out, DB-enforced single open check-in, staff limited to the pass's branch. | Passes on the account page (QR generated locally); admin Check-in: camera scanning with jsQR, typed-code fallback, who is in now, last 24 h. |
| **M10** Reports | Revenue (gross, refunds, net, by source and method), occupancy and room utilisation from operating hours, most-booked seats, bookings (status, cancellation rate, renewals, extensions), memberships (active, new, renewal rate), events (registrations, attendance, revenue), consolidated multi-branch summary. CSV through `?format=csv`. Live admin overview. | Reports page: filters, stat tiles, charts (validated palette, one axis, hover tooltips, table view on every chart, CSV export); overview tiles. |
| **M11** Hardening | Booking-policy endpoint; `has_seat_map` on public rooms; `swagger_fake_view` guards; Daphne for websockets in `runserver`; extended `[DEMO]` seed (published layouts, prices, plans, an event). Docs: API, database, deployment runbook. | Code splitting for heavy screens (three.js, recharts, Konva, jsQR, account pages); a seat map that can't be clicked while it shows the previous time window. |

## Verification

| Check | Result |
|---|---|
| `pytest` on PostgreSQL 16 | ✅ **135 passed**: 79 earlier, 56 new. Includes a real 6-thread concurrent-claim test (exactly one winner), the exclusion constraint without the service, a lint test that only `availability.services` writes the ledger, the critical event/membership exclusion test, webhook idempotency, a lost-hold auto refund, tenant isolation for every new module, and a WebSocket round trip through the ASGI app. |
| `ruff`, `makemigrations --check` | ✅ clean |
| `vitest` | ✅ 38 passed (new: 3D scene and units, timezone conversion, booking period maths) |
| `tsc` strict, `vite build` | ✅ |
| **Playwright** (Chromium, Django, PostgreSQL) | ✅ **7 passed**, stable across consecutive runs: WF2 and WF3 (earlier), **WF4 + WF9** (book and pay online while a second visitor's map turns *held* then *booked* over the websocket), **WF5** (reception booking for a walk-in with a cash payment), **WF6 + WF10** (membership purchase, then QR check-in, with a duplicate refused), **WF7** (event registration with seat choice and payment), **WF12 + M3** (reports and 3D preview render). |
| Production compose stack rebuilt | ✅ All services healthy; migrations applied on a clean volume; worker registered all 8 tasks; beat started the database scheduler. Through Nginx: WebSocket `seat.status` pushes for a booking; desk booking priced by the server, cash payment captured, invoice PDF served; online payment correctly reported unavailable without Razorpay keys. |

## Bugs found and fixed during verification

| Found by | Issue | Fix |
|---|---|---|
| Backend tests | `SELECT … FOR UPDATE` with `select_related` on a nullable FK fails in PostgreSQL | Lock only the owning row (`select_for_update(of=("self",))`) |
| Full test run | Transactional tests flush seed data (roles, categories) that later transactional tests need | `serialized_rollback=True` |
| Playwright | The seat map kept showing the *previous* time window while the new one loaded, so a seat could be picked from stale data | Map is dimmed and inert while availability is placeholder data (customer and staff) |
| Playwright | A superuser's exact-email customer lookup returned every customer | An exact email always narrows to that account (test added) |
| Visual review | The reports default range used the UTC date, cutting off "today" in IST near midnight | Local calendar dates |
| Visual review | Long room names collided on the utilisation chart | Short labels with the full name in the tooltip |
| Playwright | The 10/min login throttle tripped during the suite | Raised only for the E2E server process |

## Known limitations and follow-ups

* **Razorpay against the live service is not exercised here.** No keys or network were available. The adapter uses the official SDK, and its signature checks share the scheme the simulated gateway proves end to end. Do one test-mode payment and one refund before go-live (see the deployment runbook).
* **WhatsApp** has an adapter interface only. Notifications on that channel are logged as *skipped* until `WHATSAPP_PROVIDER` names an implementation.
* **Maintenance blocks** are API-only (`/availability/blocks/`); there is no admin screen yet.
* Customers registered by staff without a password cannot sign in online. The platform has no password-reset flow yet.
* Occupancy reports are computed in Python per seat and day. That suits branch-scale data; very large estates would want SQL aggregation or a nightly rollup table.
* Public catalogue responses are not cached. A short cache would reduce load but delay newly published branches; it's left as a deployment decision.
* The main JS chunk is about 620 kB (about 190 kB gzipped); heavy features are already split out.
