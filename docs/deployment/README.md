# Deployment (Ubuntu VPS / AWS EC2)

## Topology

`docker-compose.yml` runs these services:

| Service | Image | Role |
|---|---|---|
| `nginx` | built from `infrastructure/docker/frontend.Dockerfile` | Serves the SPA, reverse-proxies `/api`, `/ws` and `/django-admin` to `backend`, serves Django static and media files |
| `backend` | built from `infrastructure/docker/backend.Dockerfile` | Django ASGI app (gunicorn + uvicorn workers) on :8000 |
| `migrate` | same image as `backend` | One-shot step: `migrate`, `sync_roles`, `collectstatic`. Must succeed before `backend`, `worker` and `beat` start. |
| `worker` / `beat` | same image as `backend` | Celery worker and scheduler |
| `db` | postgres:16-alpine | Data stored in the `pgdata` volume |
| `redis` | redis:7-alpine | Cache, Celery broker and (from M8) the Channels layer. Uses AOF persistence. |

The frontend and backend images build independently. To host the SPA on a CDN instead, serve `frontend/dist` and keep `/api` on the same origin through a proxy; the refresh cookie is `SameSite=Strict`.

## First deployment

```bash
# Ubuntu 22.04/24.04
sudo apt-get update && sudo apt-get install -y docker.io docker-compose-v2 git
git clone <repo> /opt/study-center && cd /opt/study-center
cp .env.example .env          # set DJANGO_SECRET_KEY, POSTGRES_PASSWORD, DATABASE_URL, hosts
docker compose up -d --build
docker compose exec backend python manage.py createsuperuser
```

Health checks:
* `GET /nginx-health` checks Nginx.
* `GET /api/v1/health/` checks liveness.
* `GET /api/v1/health/ready/` checks the database and Redis; it returns 503 when either is degraded.

## TLS

Choose one:
1. Terminate TLS at an AWS ALB or Cloudflare and forward HTTP to port 80. Django trusts `X-Forwarded-Proto` (`SECURE_PROXY_SSL_HEADER`).
2. Add a `listen 443 ssl` server block to `infrastructure/nginx/default.conf` with certificates (for example Certbot) and publish port 443.

Once HTTPS works everywhere, set `DJANGO_HSTS_SECONDS=31536000` and keep `AUTH_COOKIE_SECURE=true`.

## Upgrades

```bash
git pull && docker compose up -d --build      # migrate runs automatically before backend restarts
```

## Backups

`infrastructure/scripts/backup-db.sh` writes a `pg_dump -Fc` file to `$BACKUP_DIR` (default `/var/backups/study-center`) and prunes files older than `$RETENTION_DAYS` (default 14). Schedule it with cron and copy the files off the host (for example to S3 with a lifecycle policy). Also back up the `media` volume once uploads are introduced.

To restore:
```bash
docker compose exec -T db pg_restore -U study_center -d study_center --clean < db-YYYYMMDD-HHMMSS.dump
```

## Organization sites (subdomains, custom domains, dedicated installs)

Each organization gets its own booking website. Customer accounts are separate per organization.

| Address | Serves |
|---|---|
| `PLATFORM_DOMAIN` (e.g. `study.example.com`) | The platform's main site: all listed centers, and the super-admin console |
| `<slug>.PLATFORM_DOMAIN` | One organization: its branding, centers, events, plans, and its own customer accounts. Created automatically from the organization slug |
| A verified custom domain (e.g. `book.acmelibrary.com`) | The same organization site on the organization's own domain |

**DNS and TLS for the platform**
1. Create DNS records `study.example.com` and `*.study.example.com` pointing at the server, plus `sites.study.example.com` as the target customers point their own domains at (`CUSTOM_DOMAIN_TARGET`).
2. HTTPS. Pick one:
   * **Caddy overlay (simplest):** set `ACME_EMAIL`, then run `docker compose -f docker-compose.yml -f docker-compose.caddy.yml up -d`. Caddy issues a certificate per host on first visit, but only after `/api/v1/tenancy/domain-check/` confirms the host is the platform domain, an organization subdomain or a verified custom domain.
   * **Cloudflare:** proxy the wildcard (Cloudflare's certificate covers `*.study.example.com`) and use *Cloudflare for SaaS* custom hostnames for organizations' own domains.
   * **Nginx with a wildcard certificate** (Certbot DNS-01). Custom domains then need their own certificates.
3. Set `PLATFORM_DOMAIN`, `CUSTOM_DOMAIN_TARGET` and `FIELD_ENCRYPTION_KEY` in `.env`.

Django's `ALLOWED_HOSTS` is `*` on purpose: custom domains are added at run time. The tenancy middleware is the host gatekeeper and returns 404 for any host that is not the platform domain, an organization subdomain or a verified custom domain.

**An organization adds its own domain** (Admin > *Site & domains* > *Domains*):
1. Enter the domain. The page shows two records to create: a `TXT` record `_scp-verify.<domain>` holding the token (proves ownership), and a `CNAME` to `CUSTOM_DOMAIN_TARGET` (for an apex domain, an A/ALIAS record to the server IP).
2. Click *Check DNS*. Once verified, the domain serves the site and can be made the **main address** used in emails and links.

**Payments:** each organization enters its own Razorpay keys under *Site & domains* > *Payments* (stored encrypted with `FIELD_ENCRYPTION_KEY`). It also adds the webhook URL shown there, `/api/v1/payments/webhooks/razorpay/<slug>/`, which is verified with that organization's webhook secret. Without keys, that organization's customers can only pay at the desk, unless you set `PAYMENT_PLATFORM_FALLBACK=true`.

**Dedicated installation** for a single organization (its own server and database): deploy the same images with `DEDICATED_ORGANIZATION=<slug>`. Every host then serves that organization, and the platform-wide main site is off.

**Local development:** browsers resolve `*.localhost` to this machine. With the dev servers running, open `http://<slug>.localhost:5173` (for the demo data, `http://demo-study-org.localhost:5173`).

> Do not rotate `FIELD_ENCRYPTION_KEY` without re-entering organizations' Razorpay secrets: stored secrets become unreadable. If it is unset, a key derived from `DJANGO_SECRET_KEY` is used, so changing the secret key has the same effect.

## Operations runbook (M4–M11)

### Scheduled jobs (Celery beat)

Beat installs these into the database scheduler on start-up. Intervals can be changed in Django admin → *Periodic tasks*.

| Task | Every | What it does |
|---|---|---|
| `bookings.expire_holds` | 1 min | Releases lapsed checkout holds and expires their unpaid bookings |
| `bookings.complete_finished` | 15 min | Marks ended bookings as completed |
| `payments.reconcile_pending` | 5 min | Asks the gateway about orders pending > 5 min: captures paid ones, fails ones abandoned for an hour |
| `memberships.expire_due` | 10 min | Expires ended memberships; cancels unpaid ones whose reservation lapsed |
| `events.advance` | 5 min | Moves events to *in progress* / *completed*; expires unpaid registrations |
| `notifications.reminders` | 10 min | Booking (1 h), event (24 h) and membership-expiry (3 days) reminders, sent once each |
| `notifications.retry_queued` | 5 min | Re-delivers notifications that are still queued (broker or SMTP hiccup) |

If `worker`/`beat` are down, the platform stays correct: lapsed holds are also released inside every new claim, and payments are confirmed synchronously at checkout. Only reminders, expiry housekeeping and reconciliation wait.

### Payments go-live

1. Put Razorpay **test** keys in `.env` (`RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`) and restart. `GET /api/v1/payments/config/` should report `"gateway": "razorpay"`.
2. In the Razorpay dashboard add the webhook `https://<host>/api/v1/payments/webhooks/razorpay/` for `payment.captured`, `payment.failed`, `order.paid`, `refund.processed` and `refund.failed`, and put its secret in `RAZORPAY_WEBHOOK_SECRET`. Webhooks are idempotent on the event id (`PaymentWebhookLog`).
3. Run a test payment and a refund end to end, then swap in live keys.

Without keys the server refuses the simulated gateway in production (`PAYMENT_ALLOW_SIMULATED` is false), so online checkout is unavailable but desk payments still work.

### Common incidents

| Symptom | Check |
|---|---|
| Customer charged but booking not confirmed | Payments page → the payment's status. A *Refunded* payment with a note means the hold lapsed and the seat was taken before payment arrived, so the money was returned automatically. A *Pending* payment is captured by the next reconciliation run (or by the webhook). |
| Seats look free but booking says unavailable | Expected under contention: the database exclusion constraint is authoritative. The page refreshes live once the websocket reconnects. |
| No emails | `docker compose logs worker`, then Admin → Notifications → *Delivery log* shows each attempt and its error. |
| Live seat updates stop | `/ws/` must reach the backend through Nginx (already configured) and Redis must be healthy (`/api/v1/health/ready/`). |
| Layout publish refused (409) | The listed seats have upcoming reservations. Move or cancel them first, or keep the seats in the drawing. |

### Booking policy

Per-branch rules (hold time, cancellation refunds, booking limits, check-in window) are edited in Admin → *Settings* and stored as the `booking_policy` branch setting. Defaults are in `backend/apps/bookings/policy.py`.

## Environment variables

See `.env.example` (production) and `backend/.env.example` (development). Secrets must never be committed; `.env` is gitignored.

## Verified

On 2026-11-28 the full stack was built and started locally with `docker compose up -d --build` (on port 8088). Verified: all services healthy; migrate synced roles and collected static files; Celery worker ready; SPA deep links return the app; register sets the refresh cookie and refresh rotates it through Nginx; Swagger and Django static files are served; security headers are present.
