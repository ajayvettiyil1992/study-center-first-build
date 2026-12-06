"""Sign in with Google: one shared callback on the main site, sessions on each organization's own site."""

import time
import urllib.parse

import pytest
from django.core.cache import cache
from django.test import override_settings
from rest_framework.test import APIClient

from apps.accounts import google
from apps.accounts.models import ExternalLogin, User

from .conftest import PASSWORD, make_user

pytestmark = pytest.mark.django_db

A, B = "org-a.localhost", "org-b.localhost"
CLIENT_ID = "client-123.apps.googleusercontent.com"
GOOGLE = override_settings(GOOGLE_OAUTH_CLIENT_ID=CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET="secret",
                           GOOGLE_OAUTH_REDIRECT_URI="http://localhost/api/v1/auth/google/callback/")


@pytest.fixture(autouse=True)
def _setup():
    cache.clear()
    with GOOGLE:
        yield


def _query(url: str) -> dict:
    return dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(url).query))


def sign_in(monkeypatch, host, *, sub="g-1", email="ann@gmail.com", name="Ann Lee", verified=True, next_="",
            claims_override=None):
    """Runs the whole flow in one browser on `host`; returns (browser, final redirect)."""
    browser = APIClient(HTTP_HOST=host)
    start = browser.get("/api/v1/auth/google/start/", {"next": next_} if next_ else {})
    assert start.status_code == 302 and start["Location"].startswith(google.AUTHORIZE_URL)
    params = _query(start["Location"])
    assert params["redirect_uri"] == "http://localhost/api/v1/auth/google/callback/"

    claims = {"iss": "https://accounts.google.com", "aud": CLIENT_ID, "exp": time.time() + 300,
              "nonce": params["nonce"], "sub": sub, "email": email, "email_verified": verified, "name": name,
              **(claims_override or {})}
    monkeypatch.setattr(google, "exchange_code", lambda code: claims)
    # Google sends the browser to the main site's callback, which sends it back to its own site.
    back = APIClient(HTTP_HOST="localhost")
    back.cookies = browser.cookies
    cb = back.get("/api/v1/auth/google/callback/", {"code": "abc", "state": params["state"]})
    assert cb.status_code == 302
    if "/login?" in cb["Location"]:
        return browser, cb["Location"]
    assert cb["Location"].startswith(f"http://{host}/api/v1/auth/google/finish/")
    finish = browser.get(urllib.parse.urlsplit(cb["Location"]).path, _query(cb["Location"]))
    assert finish.status_code == 302
    return browser, finish["Location"]


def test_the_site_says_whether_google_sign_in_is_offered(world):
    assert APIClient(HTTP_HOST=A).get("/api/v1/site/").json()["google_sign_in"] is True
    with override_settings(GOOGLE_OAUTH_CLIENT_ID=""):
        assert APIClient(HTTP_HOST=A).get("/api/v1/site/").json()["google_sign_in"] is False
        r = APIClient(HTTP_HOST=A).get("/api/v1/auth/google/start/")
        assert r["Location"] == f"http://{A}/login?google_error=not_configured"


def test_a_new_google_user_gets_a_customer_account_on_that_site(world, monkeypatch):
    browser, to = sign_in(monkeypatch, A, next_="/account/book")
    assert to == f"http://{A}/auth/complete?next=%2Faccount%2Fbook"
    user = User.objects.get(email="ann@gmail.com")
    assert user.organization == world["org_a"] and user.full_name == "Ann Lee"
    assert not user.has_usable_password()
    assert ExternalLogin.objects.filter(user=user, provider="google", subject="g-1").exists()

    # The refresh cookie set on the site starts the session there.
    access = browser.post("/api/v1/auth/refresh/").json()["access"]
    me = browser.get("/api/v1/auth/me/", HTTP_AUTHORIZATION=f"Bearer {access}").json()
    assert me["email"] == "ann@gmail.com" and me["has_password"] is False


def test_google_signs_in_to_the_existing_account_for_that_email(world, monkeypatch):
    existing = make_user("ann@gmail.com", organization=world["org_a"])
    _, to = sign_in(monkeypatch, A, email="Ann@Gmail.com")
    assert "/auth/complete" in to
    assert User.objects.filter(email__iexact="ann@gmail.com").count() == 1
    assert ExternalLogin.objects.get(subject="g-1").user == existing
    # The password still works too.
    r = APIClient(HTTP_HOST=A).post("/api/v1/auth/login/", {"email": "ann@gmail.com", "password": PASSWORD},
                                    format="json")
    assert r.status_code == 200


def test_the_link_survives_a_change_of_google_address(world, monkeypatch):
    sign_in(monkeypatch, A)
    _, to = sign_in(monkeypatch, A, email="ann.new@gmail.com")
    assert "/auth/complete" in to
    assert User.objects.filter(organization=world["org_a"], email__in=["ann@gmail.com", "ann.new@gmail.com"]).count() == 1


def test_accounts_stay_separate_per_organization(world, monkeypatch):
    sign_in(monkeypatch, A)
    sign_in(monkeypatch, B)
    accounts = User.objects.filter(email="ann@gmail.com")
    assert {u.organization_id for u in accounts} == {world["org_a"].id, world["org_b"].id}


def test_staff_on_the_platform_sign_in_with_google_on_their_organization_site(world, monkeypatch):
    staff = world["org_admin_a"]  # a platform account with a staff role in org A
    _, to = sign_in(monkeypatch, A, email=staff.email)
    assert "/auth/complete" in to
    assert ExternalLogin.objects.get(subject="g-1").user == staff


@pytest.mark.parametrize("override, code", [
    ({"email_verified": False}, "email_unverified"),
    ({"aud": "someone-else"}, "invalid_token"),
    ({"nonce": "replayed"}, "invalid_token"),
    ({"exp": 1}, "invalid_token"),
])
def test_untrustworthy_tokens_are_refused(world, monkeypatch, override, code):
    _, to = sign_in(monkeypatch, A, claims_override=override)
    assert to == f"http://{A}/login?google_error={code}"
    assert not User.objects.filter(email="ann@gmail.com").exists()


def test_a_disabled_account_cannot_sign_in_with_google(world, monkeypatch):
    make_user("ann@gmail.com", organization=world["org_a"], is_active=False)
    _, to = sign_in(monkeypatch, A)
    assert to.endswith("google_error=account_disabled")


def test_only_the_browser_that_started_can_finish(world, monkeypatch):
    browser = APIClient(HTTP_HOST=A)
    params = _query(browser.get("/api/v1/auth/google/start/")["Location"])
    monkeypatch.setattr(google, "exchange_code", lambda code: {
        "iss": "accounts.google.com", "aud": CLIENT_ID, "exp": time.time() + 300, "nonce": params["nonce"],
        "sub": "g-1", "email": "ann@gmail.com", "email_verified": True})
    cb = APIClient(HTTP_HOST="localhost").get("/api/v1/auth/google/callback/", {"code": "x", "state": params["state"]})
    finish = urllib.parse.urlsplit(cb["Location"])
    # Someone else's browser, without the nonce cookie, is turned away; the code is then spent.
    stranger = APIClient(HTTP_HOST=A).get(finish.path, _query(cb["Location"]))
    assert stranger["Location"].endswith("google_error=expired")
    again = browser.get(finish.path, _query(cb["Location"]))
    assert again["Location"].endswith("google_error=expired")
    assert not User.objects.filter(email="ann@gmail.com").exists()


def test_a_tampered_state_or_unsafe_next_goes_nowhere(world, monkeypatch):
    r = APIClient(HTTP_HOST="localhost").get("/api/v1/auth/google/callback/", {"code": "x", "state": "forged"})
    assert r["Location"] == "http://localhost/login?google_error=expired"
    _, to = sign_in(monkeypatch, A, next_="//evil.example/steal")
    assert to == f"http://{A}/auth/complete?next="


def test_a_google_only_account_can_set_a_first_password(world, monkeypatch):
    sign_in(monkeypatch, A)
    user = User.objects.get(email="ann@gmail.com")
    c = APIClient(HTTP_HOST=A)
    c.force_authenticate(user)
    assert c.post("/api/v1/auth/change-password/", {"new_password": "An0ther-pass-456"}, format="json").status_code == 204
    user.refresh_from_db()
    assert user.check_password("An0ther-pass-456")
    # From now on the current password is required.
    r = c.post("/api/v1/auth/change-password/", {"new_password": "Th1rd-pass-789"}, format="json")
    assert r.status_code == 400
