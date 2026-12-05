# Seats and Spots (seatsnspots): Management & Virtual Seat Booking Platform

A multi-organization, multi-branch platform for any venue with bookable seats and spots: study halls, coworking desks, parking, offices and party halls. It covers seat booking, memberships,
study events, a 2D floor-plan designer and 3D visualization.

**Stack:** Django 5.2 + DRF + Channels + PostgreSQL 16 + Redis + Celery · React 18 + TypeScript + Vite + Tailwind + shadcn-style UI + TanStack Query + Zustand + React Konva + React Three Fiber + Recharts · Razorpay · Docker + Nginx.

## Status

| Milestone | Scope | State |
|---|---|---|
| **M1** | Platform foundation: auth, RBAC, tenant isolation, organizations, branches, floors, rooms, zones, seats, audit, admin UI, public catalogue, Docker | ✅ Done ([report](docs/architecture/04-milestone-1-report.md)) |
| **M2** | 2D floor-plan designer (React Konva), versioned layouts, seat sync, seating templates | ✅ Done ([report](docs/architecture/06-milestone-2-report.md)) |
| **M3** | 3D visualization (R3F, instanced meshes, 3 cameras, seat picking) | ✅ Done |
| **M4** | Availability ledger (GiST exclusion), pricing, booking engine, live seat map booking flow | ✅ Done |
| **M5** | Payments (Razorpay + signature-compatible simulator), webhooks, refunds, invoice PDFs | ✅ Done |
| **M6** | Memberships (flexible / assigned seat), renew, pause/resume, expiry | ✅ Done |
| **M7** | Events, versioned event templates, frozen layouts, room blocks, registrations | ✅ Done |
| **M8** | Real-time seat status (Channels), notifications (in-app, email, WhatsApp interface), reminders | ✅ Done |
| **M9** | Signed QR passes, check-in/out, camera scanning | ✅ Done |
| **M10** | Reports (revenue, occupancy, bookings, memberships, events, branches), CSV, live overview | ✅ Done |
| **M11** | Customer site, Playwright workflows, booking policy settings, runbook | ✅ Done ([M3–M11 report](docs/architecture/07-milestones-3-11-report.md)) |

The full plan is in [docs/architecture/03-milestones-dependencies-risks.md](docs/architecture/03-milestones-dependencies-risks.md).

## Repository layout

```
backend/            Django project (config/, apps/*, tests/)
frontend/           React SPA (src/app, components, features, layouts, services, stores, types, utils, editor*, three*)
infrastructure/     Dockerfiles, Nginx config, scripts (backup)
docs/               architecture/, database/, api/, deployment/
docker-compose.yml       production-style full stack
docker-compose.dev.yml   PostgreSQL + Redis only, for local development
```
\* `editor/` holds the floor designer (M2); `three/` the 3D renderer (M3). The layout document format is specified in [docs/architecture/05-layout-document.md](docs/architecture/05-layout-document.md).

## Local development

Prerequisites: Docker, Python 3.10+ (images use 3.12), Node 22.

```bash
# 1. Databases
docker compose -f docker-compose.dev.yml up -d          # Postgres :55432, Redis :56379

# 2. Backend
cd backend
python -m venv .venv && .venv/Scripts/activate          # Windows; use .venv/bin/activate on Linux/macOS
pip install -r requirements/dev.txt
cp .env.example .env
python manage.py migrate
python manage.py seed_demo --admin-email admin@demo.local --admin-password 'choose-a-password'   # optional, [DEMO]-labelled data incl. prices, plans, an event
python manage.py runserver 127.0.0.1:8000                # Daphne-backed: serves websockets (/ws/) too
celery -A config worker -l info                          # optional in dev: emails, reminders (another terminal)
celery -A config beat -l info                            # optional in dev: hold expiry, reconciliation, reminders

# 3. Frontend (new terminal)
cd frontend
npm install
npm run dev                                             # http://localhost:5173 (proxies /api to Django)
```

* API docs: http://localhost:5173/api/docs/ (Swagger) · schema at `/api/schema/`
* Organization sites locally: `http://<org-slug>.localhost:5173` (demo data: `http://demo-study-org.localhost:5173`). Manage branding, domains and payment keys in Admin > *Site & domains*.
* Create a platform admin without demo data: `python manage.py createsuperuser`
* Payments in development use the **simulated gateway** (a test dialog with the same server-side signature verification). Set `RAZORPAY_KEY_ID`/`RAZORPAY_KEY_SECRET` to use Razorpay test mode instead. Emails print to the backend console.

## Tests

```bash
cd backend && .venv/Scripts/python -m pytest           # needs the dev Postgres running (never SQLite)
cd backend && .venv/Scripts/ruff check .
cd frontend && npm test && npm run typecheck && npm run build
cd frontend && npx playwright install chromium && npm run e2e   # real-browser E2E; uses its own study_center_e2e database
```

## Production

See [docs/deployment/README.md](docs/deployment/README.md). In short: `cp .env.example .env`, fill in the secrets, then run `docker compose up -d --build`.

## Key design rules

* All business rules live in the backend. The frontend is never trusted for permissions, availability, pricing or payment state.
* Tenant isolation is enforced in one place (`apps/core/viewsets.py` together with `apps/accounts/rbac.py`). Out-of-scope rows return 404.
* Every claim on seat time (holds, bookings, assigned-seat memberships, event room blocks, maintenance) goes through one ledger protected by a PostgreSQL GiST exclusion constraint. Only `apps/availability/services.py` writes it (enforced by a test).
* Prices are computed only on the server; payments are confirmed only after gateway signature verification or a verified webhook.
* Each organization has its own site (`<slug>.PLATFORM_DOMAIN`, a verified custom domain, or a dedicated install), its own customer accounts and its own Razorpay account. On an organization's site every query is limited to that organization, for staff and super admins alike (`apps/tenancy/`, decision D14).
* Modules stay decoupled through registries and after-commit domain events (`payments.payables`, `apps.core.domain_events`, `availability.on_change`).
* No invented business data. Demo data is created only by `seed_demo` and is labelled `[DEMO]`.
