"""Base settings shared by every environment. Values come from environment variables."""

from datetime import timedelta
from pathlib import Path

import environ

BASE_DIR = Path(__file__).resolve().parent.parent.parent

env = environ.Env()
environ.Env.read_env(BASE_DIR / ".env", overwrite=False)

SECRET_KEY = env("DJANGO_SECRET_KEY")
DEBUG = env.bool("DJANGO_DEBUG", default=False)
# Host validation is done by apps.tenancy.middleware (platform hosts, <org>.PLATFORM_DOMAIN and verified
# custom domains from the database), so Django's static list allows every host.
ALLOWED_HOSTS = ["*"]
CSRF_TRUSTED_ORIGINS = env.list("DJANGO_CSRF_TRUSTED_ORIGINS", default=[])

DJANGO_APPS = [
    "django.contrib.admin",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    "django.contrib.postgres",
]
THIRD_PARTY_APPS = [
    "rest_framework",
    "rest_framework_simplejwt.token_blacklist",
    "django_filters",
    "drf_spectacular",
    "corsheaders",
    "django_celery_beat",
    "channels",
]
LOCAL_APPS = [
    "apps.core",
    "apps.accounts",
    "apps.organizations",
    "apps.branches",
    "apps.spaces",
    "apps.audit",
    "apps.layouts",
    "apps.availability",
    "apps.pricing",
    "apps.onboarding",
    "apps.bookings",
    "apps.payments",
    "apps.memberships",
    "apps.events",
    "apps.notifications",
    "apps.realtime",
    "apps.attendance",
    "apps.tenancy",
    "apps.analytics",
    "apps.billing",
    "apps.support",
]
INSTALLED_APPS = DJANGO_APPS + THIRD_PARTY_APPS + LOCAL_APPS

MIDDLEWARE = [
    "apps.tenancy.middleware.TenantMiddleware",
    "django.middleware.security.SecurityMiddleware",
    "corsheaders.middleware.CorsMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

ROOT_URLCONF = "config.urls"
WSGI_APPLICATION = "config.wsgi.application"
ASGI_APPLICATION = "config.asgi.application"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [BASE_DIR / "templates"],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
            ],
        },
    },
]

DATABASES = {"default": env.db("DATABASE_URL")}
DATABASES["default"]["ATOMIC_REQUESTS"] = False
DATABASES["default"]["CONN_MAX_AGE"] = env.int("DB_CONN_MAX_AGE", default=60)
DATABASES["default"]["CONN_HEALTH_CHECKS"] = True

DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"
AUTH_USER_MODEL = "accounts.User"
# Accounts are separate per organization site, so email is unique per organization, not globally.
AUTHENTICATION_BACKENDS = ["apps.tenancy.accounts.SiteEmailBackend"]
SILENCED_SYSTEM_CHECKS = ["auth.W004"]

PASSWORD_HASHERS = [
    "django.contrib.auth.hashers.PBKDF2PasswordHasher",
    "django.contrib.auth.hashers.PBKDF2SHA1PasswordHasher",
]
AUTH_PASSWORD_VALIDATORS = [
    {"NAME": "django.contrib.auth.password_validation.UserAttributeSimilarityValidator"},
    {"NAME": "django.contrib.auth.password_validation.MinimumLengthValidator", "OPTIONS": {"min_length": 8}},
    {"NAME": "django.contrib.auth.password_validation.CommonPasswordValidator"},
    {"NAME": "django.contrib.auth.password_validation.NumericPasswordValidator"},
]

LANGUAGE_CODE = "en-us"
TIME_ZONE = "UTC"
USE_I18N = True
USE_TZ = True

STATIC_URL = "/django-static/"
STATIC_ROOT = env("DJANGO_STATIC_ROOT", default=str(BASE_DIR / "staticfiles"))
MEDIA_URL = "/media/"
MEDIA_ROOT = env("DJANGO_MEDIA_ROOT", default=str(BASE_DIR / "media"))
# Files only signed-in people with access may download (ticket attachments); never served by the web server.
PRIVATE_MEDIA_ROOT = env("DJANGO_PRIVATE_MEDIA_ROOT", default=str(BASE_DIR / "private_media"))
FILE_UPLOAD_MAX_MEMORY_SIZE = 5 * 1024 * 1024
DATA_UPLOAD_MAX_MEMORY_SIZE = 5 * 1024 * 1024

# ── Cache / Redis ───────────────────────────────────────────────
REDIS_URL = env("REDIS_URL", default="redis://localhost:6379/0")
CACHES = {
    "default": {
        "BACKEND": "django_redis.cache.RedisCache",
        "LOCATION": REDIS_URL,
        "OPTIONS": {"CLIENT_CLASS": "django_redis.client.DefaultClient"},
        "KEY_PREFIX": "scp",
    }
}

# ── Celery ──────────────────────────────────────────────────────
CELERY_BROKER_URL = env("CELERY_BROKER_URL", default=REDIS_URL)
CELERY_RESULT_BACKEND = env("CELERY_RESULT_BACKEND", default=REDIS_URL)
CELERY_TASK_ACKS_LATE = True
CELERY_TASK_REJECT_ON_WORKER_LOST = True
CELERY_WORKER_PREFETCH_MULTIPLIER = 1
CELERY_TIMEZONE = "UTC"
CELERY_BEAT_SCHEDULER = "django_celery_beat.schedulers:DatabaseScheduler"
# Installed into the database scheduler on beat start-up; intervals can then be tuned in Django admin.
CELERY_BEAT_SCHEDULE = {
    "bookings-expire-holds": {"task": "bookings.expire_holds", "schedule": 60.0},
    "bookings-complete-finished": {"task": "bookings.complete_finished", "schedule": 900.0},
    "payments-reconcile": {"task": "payments.reconcile_pending", "schedule": 300.0},
    "memberships-expire": {"task": "memberships.expire_due", "schedule": 600.0},
    "events-advance": {"task": "events.advance", "schedule": 300.0},
    "notifications-reminders": {"task": "notifications.reminders", "schedule": 600.0},
    "notifications-retry": {"task": "notifications.retry_queued", "schedule": 300.0},
    # Closes last month's fee statements; safe to run any number of times (open statements are rebuilt)
    "billing-close-month": {"task": "billing.close_last_month", "schedule": 21600.0},
}

# ── Organization sites (tenancy) ─────────────────────────────────
PLATFORM_NAME = env("PLATFORM_NAME", default="Seats and Spots")
# Organizations are served on <slug>.PLATFORM_DOMAIN; the bare domain is the platform's main site.
PLATFORM_DOMAIN = env("PLATFORM_DOMAIN", default="localhost")
PLATFORM_EXTRA_HOSTS = env.list("PLATFORM_EXTRA_HOSTS", default=["127.0.0.1", "testserver", "backend"])
# Customers point their custom domain's CNAME here.
CUSTOM_DOMAIN_TARGET = env("CUSTOM_DOMAIN_TARGET", default=f"sites.{PLATFORM_DOMAIN}")
# Set to an organization slug to run this installation for that organization only (dedicated mode).
DEDICATED_ORGANIZATION = env("DEDICATED_ORGANIZATION", default="")
PUBLIC_URL_SCHEME = env("PUBLIC_URL_SCHEME", default="https")
PUBLIC_URL_PORT = env("PUBLIC_URL_PORT", default="")
# Encrypts secrets stored in the database (organization gateway keys). Set explicitly in production.
FIELD_ENCRYPTION_KEY = env("FIELD_ENCRYPTION_KEY", default="")

# ── Channels (M8) ───────────────────────────────────────────────
CHANNEL_LAYERS = {
    "default": {"BACKEND": "channels_redis.core.RedisChannelLayer", "CONFIG": {"hosts": [REDIS_URL]}},
}

# ── Notifications (M8) ──────────────────────────────────────────
EMAIL_BACKEND = env("EMAIL_BACKEND", default="django.core.mail.backends.console.EmailBackend")
EMAIL_HOST = env("EMAIL_HOST", default="localhost")
EMAIL_PORT = env.int("EMAIL_PORT", default=587)
EMAIL_HOST_USER = env("EMAIL_HOST_USER", default="")
EMAIL_HOST_PASSWORD = env("EMAIL_HOST_PASSWORD", default="")
EMAIL_USE_TLS = env.bool("EMAIL_USE_TLS", default=True)
DEFAULT_FROM_EMAIL = env("DEFAULT_FROM_EMAIL", default="Seats and Spots <no-reply@localhost>")
NOTIFICATION_CHANNELS = env.list("NOTIFICATION_CHANNELS", default=["in_app", "email"])
WHATSAPP_PROVIDER = env("WHATSAPP_PROVIDER", default="")  # dotted path of a WhatsAppAdapter implementation

# ── Payments (D9) ───────────────────────────────────────────────
RAZORPAY_KEY_ID = env("RAZORPAY_KEY_ID", default="")
RAZORPAY_KEY_SECRET = env("RAZORPAY_KEY_SECRET", default="")
RAZORPAY_WEBHOOK_SECRET = env("RAZORPAY_WEBHOOK_SECRET", default="")
# "razorpay" when keys are configured, otherwise the local simulated gateway (development only).
PAYMENT_GATEWAY = env("PAYMENT_GATEWAY", default="razorpay" if RAZORPAY_KEY_ID else "simulated")
PAYMENT_ALLOW_SIMULATED = env.bool("PAYMENT_ALLOW_SIMULATED", default=False)
# Decision 1a: organizations take payments on their own Razorpay accounts. Only if this is on may an
# organization without keys fall back to the platform's account.
PAYMENT_PLATFORM_FALLBACK = env.bool("PAYMENT_PLATFORM_FALLBACK", default=False)
SIMULATED_GATEWAY_SECRET = env("SIMULATED_GATEWAY_SECRET", default="sim-" + SECRET_KEY[:24])

# ── REST framework ──────────────────────────────────────────────
REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": (
        "apps.tenancy.accounts.SiteJWTAuthentication",
    ),
    "DEFAULT_PERMISSION_CLASSES": ("rest_framework.permissions.IsAuthenticated",),
    "DEFAULT_RENDERER_CLASSES": ("rest_framework.renderers.JSONRenderer",),
    "DEFAULT_FILTER_BACKENDS": (
        "django_filters.rest_framework.DjangoFilterBackend",
        "rest_framework.filters.SearchFilter",
        "rest_framework.filters.OrderingFilter",
    ),
    "DEFAULT_PAGINATION_CLASS": "apps.core.pagination.StandardPagination",
    "PAGE_SIZE": 20,
    "DEFAULT_SCHEMA_CLASS": "drf_spectacular.openapi.AutoSchema",
    "EXCEPTION_HANDLER": "apps.core.exceptions.api_exception_handler",
    "DEFAULT_THROTTLE_CLASSES": (
        "rest_framework.throttling.AnonRateThrottle",
        "rest_framework.throttling.UserRateThrottle",
        "rest_framework.throttling.ScopedRateThrottle",
    ),
    "DEFAULT_THROTTLE_RATES": {
        "anon": env("THROTTLE_ANON", default="120/min"),
        "user": env("THROTTLE_USER", default="1200/min"),
        "auth": env("THROTTLE_AUTH", default="10/min"),
        # Refresh runs on every page load / tab; it only works with a valid HttpOnly cookie.
        "auth_refresh": env("THROTTLE_AUTH_REFRESH", default="60/min"),
    },
    "TEST_REQUEST_DEFAULT_FORMAT": "json",
}

SIMPLE_JWT = {
    "ACCESS_TOKEN_LIFETIME": timedelta(minutes=env.int("JWT_ACCESS_MINUTES", default=15)),
    "REFRESH_TOKEN_LIFETIME": timedelta(days=env.int("JWT_REFRESH_DAYS", default=7)),
    "ROTATE_REFRESH_TOKENS": True,
    "BLACKLIST_AFTER_ROTATION": True,
    "UPDATE_LAST_LOGIN": True,
    "AUTH_HEADER_TYPES": ("Bearer",),
    "USER_ID_FIELD": "id",
    "USER_ID_CLAIM": "user_id",
}

# A refresh token rotated less than this many seconds ago may be exchanged once more, so a lost
# response (tab closed / reload mid-request) does not log the user out. Logout revocation is exempt.
AUTH_REFRESH_REUSE_GRACE_SECONDS = env.int("AUTH_REFRESH_REUSE_GRACE_SECONDS", default=30)

# Refresh-token cookie (see docs/architecture/01-architecture-overview.md D12)
AUTH_REFRESH_COOKIE = {
    "name": "scp_refresh",
    "path": "/api/v1/auth/",
    "secure": env.bool("AUTH_COOKIE_SECURE", default=not DEBUG),
    "samesite": "Strict",
    "httponly": True,
}

# Google sign-in (OAuth 2.0 / OpenID Connect, server-side redirect flow). Google does not accept wildcard
# origins, so every site (subdomains, custom domains) shares ONE callback on the platform's main site:
# register exactly GOOGLE_OAUTH_REDIRECT_URI as an authorised redirect URI in the Google Cloud console.
# Sign-in with Google is offered only when all three are set.
GOOGLE_OAUTH_CLIENT_ID = env("GOOGLE_OAUTH_CLIENT_ID", default="")
GOOGLE_OAUTH_CLIENT_SECRET = env("GOOGLE_OAUTH_CLIENT_SECRET", default="")
GOOGLE_OAUTH_REDIRECT_URI = env("GOOGLE_OAUTH_REDIRECT_URI", default="")

CORS_ALLOWED_ORIGINS = env.list("CORS_ALLOWED_ORIGINS", default=[])
CORS_ALLOW_CREDENTIALS = True

SPECTACULAR_SETTINGS = {
    "TITLE": "Seats and Spots Platform API",
    "DESCRIPTION": "Management, booking and virtual design platform for venues with bookable seats and spots.",
    "VERSION": "1.0.0",
    "SERVE_INCLUDE_SCHEMA": False,
    "COMPONENT_SPLIT_REQUEST": True,
    "SCHEMA_PATH_PREFIX": r"/api/v1",
}

LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "formatters": {"simple": {"format": "%(asctime)s %(levelname)s %(name)s %(message)s"}},
    "handlers": {"console": {"class": "logging.StreamHandler", "formatter": "simple"}},
    "root": {"handlers": ["console"], "level": env("LOG_LEVEL", default="INFO").strip().upper()},
}
