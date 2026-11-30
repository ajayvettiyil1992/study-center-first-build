import pytest
from django.conf import settings

from .conftest import PASSWORD, make_user

COOKIE = settings.AUTH_REFRESH_COOKIE["name"]
pytestmark = pytest.mark.django_db


def test_register_creates_customer_and_sets_httponly_refresh_cookie(api):
    r = api.post("/api/v1/auth/register/", {"email": "New@Example.test", "full_name": "New User",
                                            "password": PASSWORD})
    assert r.status_code == 201, r.content
    assert r.data["user"]["email"] == "new@example.test"
    assert r.data["user"]["is_staff_member"] is False
    assert "access" in r.data
    cookie = r.cookies[COOKIE]
    assert cookie["httponly"] and cookie["samesite"] == "Strict" and cookie["path"] == "/api/v1/auth/"
    assert "refresh" not in r.data  # never exposed to JavaScript


def test_register_rejects_duplicate_email_case_insensitively(api):
    make_user("dup@example.test")
    r = api.post("/api/v1/auth/register/", {"email": "DUP@example.test", "full_name": "X", "password": PASSWORD})
    assert r.status_code == 400
    assert r.data["error"]["code"] == "validation_error"
    assert "email" in r.data["error"]["fields"]


def test_register_rejects_weak_password(api):
    r = api.post("/api/v1/auth/register/", {"email": "weak@example.test", "full_name": "W", "password": "12345678"})
    assert r.status_code == 400
    assert "password" in r.data["error"]["fields"] or "non_field_errors" in r.data["error"]["fields"]


def test_login_success_and_failure(api):
    make_user("login@example.test")
    bad = api.post("/api/v1/auth/login/", {"email": "login@example.test", "password": "wrong-pass"})
    assert bad.status_code == 400
    ok = api.post("/api/v1/auth/login/", {"email": "LOGIN@example.test", "password": PASSWORD})
    assert ok.status_code == 200
    assert COOKIE in ok.cookies
    api.credentials(HTTP_AUTHORIZATION=f"Bearer {ok.data['access']}")
    me = api.get("/api/v1/auth/me/")
    assert me.status_code == 200 and me.data["email"] == "login@example.test"


def test_refresh_rotates_and_blacklists_old_token(api):
    from datetime import timedelta

    from django.utils import timezone
    from rest_framework_simplejwt.token_blacklist.models import BlacklistedToken

    make_user("rot@example.test")
    api.post("/api/v1/auth/login/", {"email": "rot@example.test", "password": PASSWORD})
    old = api.cookies[COOKIE].value

    first = api.post("/api/v1/auth/refresh/")
    assert first.status_code == 200 and "access" in first.data
    new = api.cookies[COOKIE].value
    assert new != old
    assert BlacklistedToken.objects.count() == 1  # the old token is blacklisted by rotation

    # Lost-response grace: replaying the just-rotated token shortly afterwards still works.
    api.cookies[COOKIE] = old
    assert api.post("/api/v1/auth/refresh/").status_code == 200

    # After the grace window the rotated token is dead.
    BlacklistedToken.objects.update(blacklisted_at=timezone.now() - timedelta(minutes=5))
    api.cookies[COOKIE] = old
    replay = api.post("/api/v1/auth/refresh/")
    assert replay.status_code == 401


def test_forged_or_access_token_is_not_accepted_as_refresh(api):
    user = make_user("forge@example.test")
    from rest_framework_simplejwt.tokens import RefreshToken

    api.cookies[COOKIE] = str(RefreshToken.for_user(user).access_token)  # wrong token type
    assert api.post("/api/v1/auth/refresh/").status_code == 401
    api.cookies[COOKIE] = "not-a-jwt"
    assert api.post("/api/v1/auth/refresh/").status_code == 401


def test_logout_blacklists_refresh(api):
    make_user("out@example.test")
    api.post("/api/v1/auth/login/", {"email": "out@example.test", "password": PASSWORD})
    token = api.cookies[COOKIE].value
    assert api.post("/api/v1/auth/logout/").status_code == 204
    api.cookies[COOKIE] = token
    assert api.post("/api/v1/auth/refresh/").status_code == 401


def test_me_requires_auth(api):
    r = api.get("/api/v1/auth/me/")
    assert r.status_code == 401
    assert r.data["error"]["code"] == "not_authenticated"


def test_me_lists_assignments_and_permissions(world):
    from .conftest import client_for

    r = client_for(world["manager_a1"]).get("/api/v1/auth/me/")
    assert r.status_code == 200
    assert r.data["is_staff_member"] is True
    [a] = r.data["assignments"]
    assert a["role"] == "branch_manager" and a["branch"]["id"] == str(world["branch_a1"].id)
    assert "spaces.manage" in a["permissions"] and "branches.create" not in a["permissions"]


def test_change_password(world):
    from .conftest import client_for

    c = client_for(world["customer"])
    bad = c.post("/api/v1/auth/change-password/", {"current_password": "nope", "new_password": "An0ther-pass!"})
    assert bad.status_code == 400
    assert c.post("/api/v1/auth/change-password/",
                  {"current_password": PASSWORD, "new_password": "An0ther-pass!"}).status_code == 204
    world["customer"].refresh_from_db()
    assert world["customer"].check_password("An0ther-pass!")
