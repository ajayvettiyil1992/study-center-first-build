"""Sign in with Google: an OAuth 2.0 / OpenID Connect authorisation-code flow run by the server.

Every organization has its own site (a subdomain or a custom domain), but Google only accepts exact,
pre-registered redirect URIs. So all sites share one callback on the platform's main site:

1. `start` (on the organization's site) sets a short-lived nonce cookie there and sends the browser to
   Google with a signed `state` naming the site to come back to.
2. Google returns to `callback` (on the main site). It exchanges the code for an ID token, checks it,
   parks the verified profile in the cache under a one-time code and sends the browser back to its site.
3. `finish` (on the organization's site again) takes the profile, checks the nonce cookie, so only the
   browser that started the flow can finish it, finds or creates the account allowed on that site,
   and starts the session exactly like a password sign-in (refresh cookie on that site).

Accounts are per site (see apps.tenancy.accounts): a Google account signs in to the existing account
for its verified email on this site, or a new customer account is created for this site.
"""

from __future__ import annotations

import base64
import json
import secrets
import time
import urllib.error
import urllib.parse
import urllib.request

from django.conf import settings
from django.contrib.auth.models import update_last_login
from django.core import signing
from django.core.cache import cache
from django.db import IntegrityError, transaction
from django.http import HttpResponseRedirect
from django.utils import timezone
from drf_spectacular.utils import extend_schema
from rest_framework.permissions import AllowAny
from rest_framework.views import APIView
from rest_framework_simplejwt.tokens import RefreshToken

from apps.audit import services as audit

from .models import ExternalLogin, User

AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"  # noqa: S105 - an endpoint, not a secret
ISSUERS = ("accounts.google.com", "https://accounts.google.com")
STATE_SALT = "accounts.google.state"
STATE_MAX_AGE = 600
HANDOFF_SECONDS = 120
NONCE_COOKIE = "scp_google"
COOKIE_PATH = "/api/v1/auth/google/"


class GoogleError(Exception):
    """Ends the flow; `code` is passed to the sign-in page, which explains it."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


def enabled() -> bool:
    return bool(settings.GOOGLE_OAUTH_CLIENT_ID and settings.GOOGLE_OAUTH_CLIENT_SECRET
                and settings.GOOGLE_OAUTH_REDIRECT_URI)


def _safe_next(value: str | None) -> str:
    """Only a path on the same site: never `//other.host` or an absolute URL."""
    value = (value or "").strip()
    if not value.startswith("/") or value.startswith("//") or "\\" in value:
        return ""
    return value[:500]


def _origin(request) -> str:
    return f"{request.scheme}://{request.get_host()}"


def _known_origin(origin: str) -> bool:
    from apps.tenancy.resolver import resolve

    parsed = urllib.parse.urlsplit(origin)
    return parsed.scheme in ("http", "https") and bool(parsed.netloc) and resolve(parsed.netloc).known


def _to_login(origin: str, code: str) -> HttpResponseRedirect:
    return HttpResponseRedirect(f"{origin}/login?{urllib.parse.urlencode({'google_error': code})}")


# --- Google ---------------------------------------------------------------------------------------

def exchange_code(code: str) -> dict:
    """Trade the authorisation code for tokens. Returns the ID token's claims.

    The ID token comes straight from Google's token endpoint over TLS, authenticated with our client
    secret, so per OpenID Connect Core 3.1.3.7 its signature need not be re-checked; the claims are.
    """
    body = urllib.parse.urlencode({
        "code": code,
        "client_id": settings.GOOGLE_OAUTH_CLIENT_ID,
        "client_secret": settings.GOOGLE_OAUTH_CLIENT_SECRET,
        "redirect_uri": settings.GOOGLE_OAUTH_REDIRECT_URI,
        "grant_type": "authorization_code",
    }).encode()
    req = urllib.request.Request(TOKEN_URL, data=body, method="POST",
                                 headers={"Content-Type": "application/x-www-form-urlencoded"})
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:  # noqa: S310 - fixed https endpoint
            payload = json.loads(resp.read())
    except (urllib.error.URLError, ValueError, TimeoutError) as exc:
        raise GoogleError("exchange_failed") from exc
    token = payload.get("id_token")
    if not token:
        raise GoogleError("exchange_failed")
    try:
        segment = token.split(".")[1]
        return json.loads(base64.urlsafe_b64decode(segment + "=" * (-len(segment) % 4)))
    except (IndexError, ValueError) as exc:
        raise GoogleError("exchange_failed") from exc


def check_claims(claims: dict, nonce: str) -> dict:
    if claims.get("iss") not in ISSUERS or claims.get("aud") != settings.GOOGLE_OAUTH_CLIENT_ID:
        raise GoogleError("invalid_token")
    if int(claims.get("exp") or 0) < time.time() or claims.get("nonce") != nonce:
        raise GoogleError("invalid_token")
    email = (claims.get("email") or "").strip().lower()
    if not claims.get("sub") or not email:
        raise GoogleError("invalid_token")
    if claims.get("email_verified") not in (True, "true"):
        raise GoogleError("email_unverified")
    return {"sub": str(claims["sub"]), "email": email, "name": (claims.get("name") or "").strip()}


# --- Accounts -------------------------------------------------------------------------------------

def account_for(profile: dict, organization) -> tuple[User, bool]:
    """The account this Google identity signs in as on this site; creates one if there is none.
    Returns (user, created)."""
    from apps.tenancy.accounts import accounts_for_email, can_use_site

    linked = (ExternalLogin.objects.filter(provider=ExternalLogin.GOOGLE, subject=profile["sub"])
              .select_related("user"))
    for link in linked:
        if can_use_site(link.user, organization):
            return link.user, False
        if not link.user.is_active and link.user.organization_id == getattr(organization, "id", None):
            raise GoogleError("account_disabled")

    for user in accounts_for_email(profile["email"], organization):
        if not user.is_active:
            raise GoogleError("account_disabled")
        if can_use_site(user, organization):
            ExternalLogin.objects.get_or_create(provider=ExternalLogin.GOOGLE, subject=profile["sub"], user=user,
                                                defaults={"email": profile["email"]})
            return user, False

    name = profile["name"] or profile["email"].split("@")[0]
    try:
        with transaction.atomic():
            user = User.objects.create_user(email=profile["email"], password=None, full_name=name[:150],
                                            organization=organization)
            ExternalLogin.objects.create(provider=ExternalLogin.GOOGLE, subject=profile["sub"], user=user,
                                         email=profile["email"])
    except IntegrityError:  # created by a parallel request a moment ago
        return account_for(profile, organization)
    return user, True


# --- Views ----------------------------------------------------------------------------------------

class GoogleStartView(APIView):
    """`GET /auth/google/start/?next=/path`: on the site the person signs in to."""

    permission_classes = [AllowAny]
    authentication_classes: list = []
    throttle_scope = "auth"

    @extend_schema(exclude=True)
    def get(self, request):
        origin = _origin(request)
        if not enabled():
            return _to_login(origin, "not_configured")
        nonce = secrets.token_urlsafe(24)
        state = signing.dumps({"o": origin, "n": nonce, "x": _safe_next(request.GET.get("next"))}, salt=STATE_SALT)
        params = {
            "client_id": settings.GOOGLE_OAUTH_CLIENT_ID,
            "redirect_uri": settings.GOOGLE_OAUTH_REDIRECT_URI,
            "response_type": "code",
            "scope": "openid email profile",
            "state": state,
            "nonce": nonce,
            "prompt": "select_account",
        }
        response = HttpResponseRedirect(f"{AUTHORIZE_URL}?{urllib.parse.urlencode(params)}")
        # Lax, not Strict: the browser comes back to `finish` from Google via the main site, a cross-site
        # top-level navigation, and a Strict cookie would not be sent with it.
        response.set_cookie(NONCE_COOKIE, nonce, max_age=STATE_MAX_AGE, path=COOKIE_PATH, httponly=True,
                            secure=settings.AUTH_REFRESH_COOKIE["secure"], samesite="Lax")
        return response


class GoogleCallbackView(APIView):
    """`GET /auth/google/callback/`: Google returns here, on the platform's main site."""

    permission_classes = [AllowAny]
    authentication_classes: list = []
    throttle_scope = "auth"

    @extend_schema(exclude=True)
    def get(self, request):
        try:
            state = signing.loads(request.GET.get("state", ""), salt=STATE_SALT, max_age=STATE_MAX_AGE)
        except signing.BadSignature:
            return _to_login(_origin(request), "expired")
        origin = state.get("o", "")
        if not _known_origin(origin):
            return _to_login(_origin(request), "expired")
        if request.GET.get("error"):  # e.g. access_denied when the person cancels
            return _to_login(origin, "cancelled" if request.GET["error"] == "access_denied" else "failed")
        try:
            profile = check_claims(exchange_code(request.GET.get("code", "")), state.get("n", ""))
        except GoogleError as exc:
            return _to_login(origin, exc.code)
        handoff = secrets.token_urlsafe(32)
        cache.set(f"auth:google:{handoff}", {**profile, "nonce": state["n"], "origin": origin, "next": state.get("x", "")},
                  HANDOFF_SECONDS)
        return HttpResponseRedirect(f"{origin}{COOKIE_PATH}finish/?{urllib.parse.urlencode({'code': handoff})}")


class GoogleFinishView(APIView):
    """`GET /auth/google/finish/?code=…`: back on the site the person signs in to; starts the session."""

    permission_classes = [AllowAny]
    authentication_classes: list = []
    throttle_scope = "auth"

    @extend_schema(exclude=True)
    def get(self, request):
        from .views import _set_refresh_cookie

        origin = _origin(request)
        key = f"auth:google:{request.GET.get('code', '')}"
        data = cache.get(key)
        cache.delete(key)  # one use only
        nonce = request.COOKIES.get(NONCE_COOKIE)
        if not data or data.get("origin") != origin or not nonce or not secrets.compare_digest(nonce, data["nonce"]):
            response = _to_login(origin, "expired")
            response.delete_cookie(NONCE_COOKIE, path=COOKIE_PATH, samesite="Lax")
            return response
        try:
            user, created = account_for(data, getattr(request, "tenant", None))
        except GoogleError as exc:
            response = _to_login(origin, exc.code)
            response.delete_cookie(NONCE_COOKIE, path=COOKIE_PATH, samesite="Lax")
            return response
        ExternalLogin.objects.filter(provider=ExternalLogin.GOOGLE, subject=data["sub"], user=user).update(
            last_used_at=timezone.now(), email=data["email"])
        request.user = user  # so the audit entry names who acted
        audit.record(request, "register_google" if created else "login_google", user)
        update_last_login(None, user)
        refresh = RefreshToken.for_user(user)
        query = urllib.parse.urlencode({"next": data.get("next") or ""})
        response = HttpResponseRedirect(f"{origin}/auth/complete?{query}")
        _set_refresh_cookie(response, str(refresh))
        response.delete_cookie(NONCE_COOKIE, path=COOKIE_PATH, samesite="Lax")
        return response
