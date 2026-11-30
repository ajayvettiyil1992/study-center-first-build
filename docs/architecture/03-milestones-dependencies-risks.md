# Milestones, Dependencies and Risks

## Development milestones

Each milestone ends with migrations applied, automated tests passing, docs updated, and the
listed acceptance workflows verified. "Done" means the backend API, the connected UI, and the tests all work.

| # | Milestone | Scope | Acceptance workflows |
|---|---|---|---|
| **M1** | Platform foundation | Repo scaffold, Docker dev and prod compose, Django split settings, core base models, custom User, JWT with rotation, RBAC (Role/Permission/StaffAssignment), Organizations, Branches, Operating hours, Floors, Rooms, Zones, Seats, Seat categories, Facilities, bulk seat generation, audit log, OpenAPI. React scaffold, auth, admin shell, CRUD screens for every M1 entity, public branch catalogue. | WF1 (setup), WF11 (part: scoped branch management) |
| **M2** | 2D floor-plan designer and seating templates | `layouts` app: versioned JSONB documents, server JSON-schema validation, publish → seat sync. Konva editor: walls, doors, windows, partitions, furniture, seats, multi-select, transform, snap, align, group, undo/redo, row/column generator, numbering patterns. Seating templates with versions, duplicate, apply, and save-as-template. | WF2 (2D part), WF3 |
| **M3** | 3D visualization | R3F renderer generated from the layout document: perspective, isometric and top cameras, orbit controls, seat picking and highlighting, full-screen, instanced meshes. Admin preview and customer room explorer. | WF2 (3D part) |
| **M4** | Availability, pricing and booking engine | `availability` ledger with GiST exclusion, holds with expiry, availability query API, allocation strategies (first-fit, premium-first, zone-cluster), pricing rules and quotes, promo codes, bookings (hourly to custom range, multi-seat atomic, recurring), cancel/extend/renew, policies. Customer booking flow UI with live seat map. | WF4 (pre-payment), WF5, critical concurrency test |
| **M5** | Payments | Gateway interface, Razorpay test mode, order creation, checkout, signature verification, webhooks with idempotency, failure handling, refunds, receipts and invoice PDFs. | WF4 (complete) |
| **M6** | Memberships | Plans, subscriptions, entitlements (assigned-seat vs. flexible), renewal, extension, pause/resume, history, expiry jobs. | WF6 |
| **M7** | Events and event templates | Event CRUD and lifecycle state machine, templates with versioning, frozen EventLayout, room blocks via availability, registrations, seat selection/auto-allocation, capacity. | WF7, WF8, critical event/membership exclusion test |
| **M8** | Real-time and notifications | Channels room groups, seat status broadcasts, Celery email notifications with templates and logs, reminders, WhatsApp adapter interface. | WF9 |
| **M9** | QR check-in and attendance | Signed QR tokens, scan/verify, check-in/out, duplicate prevention, receptionist UI with camera scanning. | WF10 |
| **M10** | Analytics, reporting and admin overview | Revenue, occupancy, utilisation, popular seats, renewals, cancellations; filters; CSV; charts. | WF11 (consolidated reports), WF12 |
| **M11** | Customer website, E2E and production hardening | Remaining customer pages and polish, Playwright suite for all 12 workflows, rate-limit tuning, caching, backups, deployment runbook. | All workflows end to end |

## Dependency list

### Backend (`backend/requirements/`)
| Package | Purpose |
|---|---|
| Django 5.2 LTS | framework (supports Python 3.10–3.13; images use 3.12) |
| djangorestframework 3.16 | REST API |
| djangorestframework-simplejwt 5.5 | JWT with rotation and blacklist |
| drf-spectacular 0.28 | OpenAPI / Swagger |
| django-filter 25 | filtering |
| django-cors-headers 4 | CORS (only for cross-origin deployments) |
| django-environ 0.12 | environment configuration |
| psycopg 3 (binary) | PostgreSQL driver |
| redis 5, django-redis 5 | cache and broker client |
| celery 5.5, django-celery-beat 2.8 | background jobs and schedules (M1 config, used from M4) |
| channels 4, channels-redis 4 | WebSockets (M8) |
| uvicorn, gunicorn | ASGI serving |
| jsonschema 4 | layout document validation (M2) |
| razorpay 1.4 | payments (M5) |
| qrcode, Pillow, weasyprint or reportlab | QR codes and invoices (M5/M9) |
| pytest, pytest-django, factory-boy, pytest-cov, ruff | tests and lint |

### Frontend (`frontend/package.json`)
react 18.3, react-dom, react-router-dom 6, @tanstack/react-query 5, zustand 5, react-hook-form 7, zod 3, @hookform/resolvers, tailwindcss 3.4, tailwindcss-animate, class-variance-authority, clsx, tailwind-merge, @radix-ui/* (shadcn primitives), lucide-react, sonner (toasts), konva + react-konva (M2), three + @react-three/fiber + @react-three/drei (M3), recharts (M10), vitest, @testing-library/react, jsdom, @playwright/test (M11).

## Risk assessment

| Risk | Impact | Likelihood | Mitigation |
|---|---|---|---|
| Double booking under concurrency | Critical | Medium | GiST exclusion constraint on a single ledger, `SELECT … FOR UPDATE` on holds, a real concurrent-threads test against PostgreSQL in CI. Never test with SQLite. |
| Divergent availability logic across modules | High | High (if left unmanaged) | Only `availability.services` writes `SeatAllocation`. A lint test fails if another app imports the model's manager for writes. |
| Tenant data leakage | Critical | Medium | One scoped-viewset base, 404 on out-of-scope rows, isolation test suite per endpoint. |
| Layout edits breaking existing bookings | High | Medium | Versioned immutable layouts. Publishing soft-deactivates removed seats only if they have no future allocations, and otherwise refuses with a 409 listing the conflicts. |
| Payment state drift (client says paid, gateway disagrees) | High | Medium | Server-side signature verification plus webhook reconciliation, idempotent on gateway ids, hold extended while payment is pending, Celery reconciliation job. |
| 3D performance on low-end devices | Medium | Medium | Instanced meshes, primitive geometry (no heavy GLTF by default), demand frame loop, 2D-first UX with 3D opt-in. |
| Timezone bugs in bookings | High | Medium | Store `timestamptz`. Each branch has an IANA timezone. All day/week/month boundaries are computed in the branch's timezone on the server. |
| Scope creep / milestone overrun | Medium | High | Vertical milestones with explicit acceptance workflows. Nothing is marked done without tests. |
| Local toolchain mismatch (dev machine has Python 3.10) | Low | Present | Django 5.2 supports 3.10. Docker images and CI use 3.12. Code avoids 3.11+-only syntax. |
| Razorpay availability in dev | Low | Medium | Gateway adapter interface plus a signature-compatible test harness. Real test-mode keys come from env and are never committed. |
