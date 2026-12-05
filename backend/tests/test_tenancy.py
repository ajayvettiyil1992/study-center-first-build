"""Organization sites: subdomains + custom domains, scoping, per-organization accounts (3b),
per-organization payment accounts (1a), branding, dedicated mode."""

import hashlib
import hmac
import io
import json

import pytest
from asgiref.sync import async_to_sync
from channels.testing import WebsocketCommunicator
from django.core.cache import cache
from django.test import override_settings
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.payments import gateways
from apps.payments.models import OrganizationPaymentSettings, Payment
from apps.pricing.models import PricingRule
from apps.tenancy import services as tenancy_services
from apps.tenancy.models import OrganizationDomain, SiteSettings

from .conftest import PASSWORD, assign, make_user
from .test_bookings import tomorrow_at

pytestmark = pytest.mark.django_db

A, B = "org-a.localhost", "org-b.localhost"


@pytest.fixture(autouse=True)
def _clear_cache():
    cache.clear()
    gateways.reset_gateway_cache()
    yield
    gateways.reset_gateway_cache()


def on(host, user=None):
    c = APIClient(HTTP_HOST=host)
    if user is not None:
        c.force_authenticate(user)
    return c


def login(host, email, password=PASSWORD):
    return APIClient(HTTP_HOST=host).post("/api/v1/auth/login/", {"email": email, "password": password},
                                          format="json")


# ── resolution ───────────────────────────────────────────────────────────
def test_every_organization_gets_a_subdomain_and_site(world):
    assert set(OrganizationDomain.objects.values_list("domain", flat=True)) >= {A, B}
    assert OrganizationDomain.objects.get(domain=A).is_primary
    r = on(A).get("/api/v1/site/")
    assert r.data["mode"] == "organization" and r.data["organization"]["slug"] == "org-a"
    assert on("localhost").get("/api/v1/site/").data["mode"] == "platform"
    assert on("nobody.localhost").get("/api/v1/site/").status_code == 404
    assert on("evil.example.com").get("/api/v1/site/").status_code == 404
    # Renaming the slug moves the subdomain.
    org = world["org_a"]
    org.slug = "org-alpha"
    org.save()
    assert on("org-alpha.localhost").get("/api/v1/site/").status_code == 200
    assert on(A).get("/api/v1/site/").status_code == 404


def test_the_site_says_what_kind_of_business_the_organization_is(world):
    org = world["org_a"]
    assert on(A).get("/api/v1/site/").data["organization"]["business_type"] == "other"
    org.business_type = "parking"
    org.save()
    assert on(A).get("/api/v1/site/").data["organization"]["business_type"] == "parking"


def test_suspended_organization_site_is_unavailable(world):
    world["org_b"].status = "suspended"
    world["org_b"].save()
    r = on(B).get("/api/v1/public/branches/")
    assert r.status_code == 403 and r.json()["error"]["code"] == "site_unavailable"


@override_settings(DEDICATED_ORGANIZATION="org-b")
def test_dedicated_mode_serves_one_organization_on_any_host(world):
    for host in ("testserver", "study.whatever.test"):
        r = on(host).get("/api/v1/site/")
        assert r.data["organization"]["slug"] == "org-b" and r.data["dedicated"] is True
    names = {b["name"] for b in on("testserver").get("/api/v1/public/branches/").data["results"]}
    assert names == {"B Branch 1", "B Branch 2"}


# ── scoping ──────────────────────────────────────────────────────────────
def test_public_catalogue_is_scoped_to_the_site(world):
    names = lambda host: {b["name"] for b in on(host).get("/api/v1/public/branches/").data["results"]}  # noqa: E731
    assert names(A) == {"A Branch 1", "A Branch 2"}
    assert names(B) == {"B Branch 1", "B Branch 2"}
    assert names("localhost") == {"A Branch 1", "A Branch 2", "B Branch 1", "B Branch 2"}
    # An organization can stay off the platform's shared listing.
    SiteSettings.objects.filter(organization=world["org_b"]).update(list_on_platform=False)
    assert names("localhost") == {"A Branch 1", "A Branch 2"}
    assert names(B) == {"B Branch 1", "B Branch 2"}
    # Another organization's branch is not reachable through this site.
    assert on(A).get(f"/api/v1/public/branches/{world['branch_b1'].id}/").status_code == 404


def test_staff_and_super_admins_only_see_the_site_organization(world):
    root = world["superuser"]
    assert on("localhost", root).get("/api/v1/branches/").data["count"] == 4
    assert on(A, root).get("/api/v1/branches/").data["count"] == 2
    assert on(A, root).get(f"/api/v1/branches/{world['branch_b1'].id}/").status_code == 404
    # Org A's admin (a platform account with a role in A) may manage A from A's site, not from B's.
    assert login(A, world["org_admin_a"].email).status_code == 200
    assert login(B, world["org_admin_a"].email).status_code == 400
    token = login("localhost", world["org_admin_a"].email).data["access"]
    r = APIClient(HTTP_HOST=B).get("/api/v1/branches/", HTTP_AUTHORIZATION=f"Bearer {token}")
    assert r.status_code == 401


# ── accounts per organization (3b) ───────────────────────────────────────
def test_customers_register_separately_with_each_organization(world):
    body = {"email": "Asha@Example.test", "full_name": "Asha", "password": "Student-pass-2026!"}
    ra = on(A).post("/api/v1/auth/register/", body, format="json")
    rb = on(B).post("/api/v1/auth/register/", {**body, "password": "Other-pass-2026!"}, format="json")
    assert ra.status_code == rb.status_code == 201
    a_user, b_user = User.objects.get(pk=ra.data["user"]["id"]), User.objects.get(pk=rb.data["user"]["id"])
    assert a_user.organization == world["org_a"] and b_user.organization == world["org_b"] and a_user != b_user
    assert on(A).post("/api/v1/auth/register/", body, format="json").status_code == 400  # same site twice
    # Each site signs in its own account; passwords are independent.
    assert login(A, "asha@example.test", "Student-pass-2026!").status_code == 200
    assert login(B, "asha@example.test", "Student-pass-2026!").status_code == 400
    assert login(B, "asha@example.test", "Other-pass-2026!").status_code == 200
    assert login("localhost", "asha@example.test", "Student-pass-2026!").status_code == 400
    # A token from site A is useless on site B or the main site.
    token = login(A, "asha@example.test", "Student-pass-2026!").data["access"]
    for host, expected in ((A, 200), (B, 401), ("localhost", 401)):
        r = APIClient(HTTP_HOST=host).get("/api/v1/auth/me/", HTTP_AUTHORIZATION=f"Bearer {token}")
        assert r.status_code == expected, host
    # Refreshing on another site fails too (the cookie is host-only; checked server-side as well).
    c = APIClient(HTTP_HOST=A)
    c.post("/api/v1/auth/login/", {"email": "asha@example.test", "password": "Student-pass-2026!"}, format="json")
    cookie = c.cookies["scp_refresh"].value
    other = APIClient(HTTP_HOST=B)
    other.cookies["scp_refresh"] = cookie
    assert other.post("/api/v1/auth/refresh/").status_code == 401


def test_platform_customer_accounts_cannot_sign_in_on_an_organization_site(world):
    assert login("localhost", world["customer"].email).status_code == 200
    assert login(A, world["customer"].email).status_code == 400


def test_organization_accounts_only_transact_with_their_organization(shop, world):
    asha = User.objects.create_user(email="asha@example.test", password=PASSWORD, full_name="Asha",
                                    organization=world["org_a"])
    PricingRule.objects.create(organization=world["org_b"], name="B hourly", duration_unit="hour", price=10)
    from apps.spaces.models import Seat
    b_seat = Seat.objects.get(room=world["room_b1"])
    body = {"seats": [str(b_seat.id)], "start": tomorrow_at(10).isoformat(), "duration_unit": "hour",
            "quantity": 1, "customer": str(asha.id)}
    r = on("localhost", world["superuser"]).post("/api/v1/bookings/", body, format="json")
    assert r.status_code == 400 and "another organization" in str(r.data)
    body["seats"] = [str(shop["seats"]["A01"].id)]
    assert on(A, world["reception_a1"]).post("/api/v1/bookings/", body, format="json").status_code == 201


def test_staff_create_customers_inside_their_organization(world):
    rec = on(A, world["reception_a1"])
    r = rec.post("/api/v1/customers/", {"email": "walkin@example.test", "full_name": "Walk In"}, format="json")
    assert r.status_code == 201 and str(r.data["organization"]) == str(world["org_a"].id)
    User.objects.create_user(email="walkin@example.test", password=PASSWORD, full_name="B's walk-in",
                             organization=world["org_b"])
    found = rec.get("/api/v1/customers/", {"email": "walkin@example.test"}).data["results"]
    assert [c["full_name"] for c in found] == ["Walk In"]
    assert rec.post("/api/v1/customers/", {"email": "walkin@example.test", "full_name": "Again"},
                    format="json").status_code == 400


# ── domains (2a) ─────────────────────────────────────────────────────────
def test_custom_domain_lifecycle(world, monkeypatch):
    admin = on(A, world["org_admin_a"])
    org_id = world["org_a"].id
    assert admin.post(f"/api/v1/organizations/{org_id}/domains/", {"domain": "x.localhost"},
                      format="json").status_code == 400  # platform addresses are automatic
    r = admin.post(f"/api/v1/organizations/{org_id}/domains/", {"domain": "https://Study.AcmeLibrary.test/"},
                   format="json")
    assert r.status_code == 201, r.content
    row = r.data
    assert row["domain"] == "study.acmelibrary.test" and not row["is_verified"]
    assert row["dns"]["verification"]["name"] == "_scp-verify.study.acmelibrary.test"
    assert on("study.acmelibrary.test").get("/api/v1/site/").status_code == 404  # not verified yet
    assert APIClient().get("/api/v1/tenancy/domain-check/", {"domain": "study.acmelibrary.test"}).status_code == 404
    assert admin.post(f"/api/v1/domains/{row['id']}/make-primary/").status_code == 400

    monkeypatch.setattr(tenancy_services, "txt_records", lambda name: [])
    failed = admin.post(f"/api/v1/domains/{row['id']}/verify/").data
    assert not failed["is_verified"] and "not found" in failed["last_check_error"]
    token = row["dns"]["verification"]["value"]
    monkeypatch.setattr(tenancy_services, "txt_records",
                        lambda name: [token] if name == "_scp-verify.study.acmelibrary.test" else [])
    assert admin.post(f"/api/v1/domains/{row['id']}/verify/").data["is_verified"]
    assert on("study.acmelibrary.test").get("/api/v1/site/").data["organization"]["slug"] == "org-a"
    assert APIClient().get("/api/v1/tenancy/domain-check/", {"domain": "study.acmelibrary.test"}).status_code == 200
    assert admin.post(f"/api/v1/domains/{row['id']}/make-primary/").data["is_primary"]
    assert on(A).get("/api/v1/site/").data["primary_url"].startswith("https://study.acmelibrary.test")

    # Org B cannot touch it; the subdomain cannot be removed; removing the custom domain restores the subdomain.
    assert on(B, make_superuser_on_b(world)).delete(f"/api/v1/domains/{row['id']}/").status_code == 404
    sub = OrganizationDomain.objects.get(domain=A)
    assert admin.delete(f"/api/v1/domains/{sub.id}/").status_code == 400
    assert admin.delete(f"/api/v1/domains/{row['id']}/").status_code == 204
    assert on("study.acmelibrary.test").get("/api/v1/site/").status_code == 404
    assert OrganizationDomain.objects.get(domain=A).is_primary
    # Branch managers (no organization.manage) can look but not change.
    assert on(A, world["manager_a1"]).post(f"/api/v1/organizations/{org_id}/domains/", {"domain": "y.test"},
                                           format="json").status_code == 403


def make_superuser_on_b(world):
    admin_b = make_user("admin.b@example.test")
    assign(admin_b, world["org_b"], "org_admin")
    return admin_b


# ── branding and defaults ────────────────────────────────────────────────
def test_branding_logo_and_defaults(world):
    from PIL import Image

    admin = on(A, world["org_admin_a"])
    url = f"/api/v1/organizations/{world['org_a'].id}/site-settings/"
    buf = io.BytesIO()
    Image.new("RGB", (8, 8), "#123456").save(buf, "PNG")
    buf.seek(0)
    buf.name = "logo.png"
    r = admin.patch(url, {"display_name": "Acme Library", "primary_color": "#0f766e", "logo": buf,
                          "default_timezone": "Asia/Dubai", "default_currency": "aed"}, format="multipart")
    assert r.status_code == 200, r.content
    assert r.data["logo_url"] and r.data["default_currency"] == "AED"
    assert admin.patch(url, {"primary_color": "teal"}, format="json").status_code == 400
    site = on(A).get("/api/v1/site/").data
    assert site["branding"]["name"] == "Acme Library" and site["branding"]["primary_color"] == "#0f766e"
    assert site["branding"]["logo_url"].endswith(".png")
    # New branches and prices inherit the organization's defaults.
    b = admin.post("/api/v1/branches/", {"organization": str(world["org_a"].id), "name": "Dubai Center"},
                   format="json")
    assert b.status_code == 201 and b.data["timezone"] == "Asia/Dubai"
    p = admin.post("/api/v1/pricing-rules/", {"organization": str(world["org_a"].id), "name": "Hourly",
                                              "duration_unit": "hour", "price": "20"}, format="json")
    assert p.data["currency"] == "AED"


def test_booking_policy_inherits_from_the_organization(world):
    admin = on(A, world["org_admin_a"])
    assert admin.put(f"/api/v1/organizations/{world['org_a'].id}/booking-policy/",
                     {"policy": {"hold_minutes": 20, "free_cancellation_hours": 48}}, format="json").status_code == 200
    branch_url = f"/api/v1/branches/{world['branch_a1'].id}/booking-policy/"
    data = admin.get(branch_url).data
    assert data["policy"]["hold_minutes"] == 20 and data["defaults"]["free_cancellation_hours"] == 48
    admin.put(branch_url, {"policy": {"hold_minutes": 5}}, format="json")
    assert admin.get(branch_url).data["policy"]["hold_minutes"] == 5
    assert admin.get(f"/api/v1/branches/{world['branch_a2'].id}/booking-policy/").data["policy"]["hold_minutes"] == 20


def test_emails_are_sent_in_the_organization_name(world):
    from apps.notifications.channels import sender_for
    from apps.notifications.models import Notification

    SiteSettings.objects.filter(organization=world["org_a"]).update(display_name="Acme Library")
    n = Notification(user=world["customer"], organization=world["org_a"], code="x", channel="email", title="t",
                     body="b")
    assert sender_for(n).startswith('"Acme Library" <') or sender_for(n).startswith("Acme Library <")


# ── payments on the organization's own account (1a) ──────────────────────
def save_keys(world, webhook="whsec-a"):
    r = on(A, world["org_admin_a"]).put(
        f"/api/v1/organizations/{world['org_a'].id}/payment-settings/",
        {"mode": "test", "key_id": "rzp_test_AAA", "key_secret": "secret-a", "webhook_secret": webhook},
        format="json")
    assert r.status_code == 200, r.content
    return r.data


def test_payment_keys_are_encrypted_and_never_returned(world):
    admin = on(A, world["org_admin_a"])
    url = f"/api/v1/organizations/{world['org_a'].id}/payment-settings/"
    assert admin.get(url).data["configured"] is False
    bad = admin.put(url, {"mode": "live", "key_id": "rzp_test_AAA", "key_secret": "x"}, format="json")
    assert bad.status_code == 400
    data = save_keys(world)
    assert data["has_key_secret"] and "secret-a" not in json.dumps(data)
    assert data["webhook_url"].endswith("/api/v1/payments/webhooks/razorpay/org-a/")
    row = OrganizationPaymentSettings.objects.get(organization=world["org_a"])
    assert "secret-a" not in row.key_secret_encrypted and row.key_secret == "secret-a"
    # Updating without re-entering the secret keeps it.
    admin.put(url, {"mode": "test", "key_id": "rzp_test_BBB"}, format="json")
    row.refresh_from_db()
    assert row.key_id == "rzp_test_BBB" and row.key_secret == "secret-a"
    # Receptionists and other organizations cannot read them.
    assert on(A, world["reception_a1"]).get(url).status_code == 403
    assert on(B, make_superuser_on_b(world)).get(url).status_code == 404


def test_orders_use_the_organizations_own_razorpay_account(shop, world, monkeypatch):
    save_keys(world)
    created = []

    def fake_order(self, *, amount_minor, currency, receipt, notes):
        created.append(self.key_id)
        return {"id": f"order_rzp_{len(created)}", "amount": amount_minor, "currency": currency}

    monkeypatch.setattr(gateways.RazorpayGateway, "create_order", fake_order)
    from .test_bookings import book
    c = APIClient(HTTP_HOST="localhost")
    c.force_authenticate(world["customer"])
    b = book(c, [shop["seats"]["A01"]], tomorrow_at(10)).data
    checkout = c.post("/api/v1/payments/orders/", {"kind": "booking", "id": b["id"]}, format="json")
    assert checkout.status_code == 201, checkout.content
    assert checkout.data["gateway"] == "razorpay" and checkout.data["key_id"] == "rzp_test_AAA"
    assert created == ["rzp_test_AAA"]
    # The signature is checked with *this organization's* secret.
    sig = hmac.new(b"secret-a", f"{checkout.data['order_id']}|pay_1".encode(), hashlib.sha256).hexdigest()
    r = c.post("/api/v1/payments/verify/", {"order_id": checkout.data["order_id"], "payment_id": "pay_1",
                                            "signature": sig}, format="json")
    assert r.status_code == 200 and r.data["status"] == "captured"


@override_settings(PAYMENT_GATEWAY="razorpay", RAZORPAY_KEY_ID="rzp_test_PLATFORM", RAZORPAY_KEY_SECRET="p",
                   PAYMENT_PLATFORM_FALLBACK=False)
def test_without_its_own_keys_an_organization_cannot_take_online_payments(shop, world):
    from .test_bookings import book
    c = APIClient()
    c.force_authenticate(world["customer"])
    b = book(c, [shop["seats"]["A01"]], tomorrow_at(10)).data
    r = c.post("/api/v1/payments/orders/", {"kind": "booking", "id": b["id"]}, format="json")
    assert r.status_code == 409 and r.data["error"]["code"] == "payments_unavailable"
    assert on(A).get("/api/v1/payments/config/").data["online"] is False
    # Desk payments still work.
    p = on(A, world["reception_a1"]).post("/api/v1/payments/offline/", {"kind": "booking", "id": b["id"],
                                                                         "method": "cash"}, format="json")
    assert p.status_code == 201


def test_organization_webhooks_are_verified_with_its_own_secret(shop, world, monkeypatch):
    save_keys(world, webhook="whsec-a")
    monkeypatch.setattr(gateways.RazorpayGateway, "create_order",
                        lambda self, **kw: {"id": "order_rzp_wh", "amount": kw["amount_minor"]})
    from .test_bookings import book
    c = APIClient()
    c.force_authenticate(world["customer"])
    b = book(c, [shop["seats"]["A01"]], tomorrow_at(10)).data
    c.post("/api/v1/payments/orders/", {"kind": "booking", "id": b["id"]}, format="json")
    body = json.dumps({"event": "payment.captured", "payload": {"payment": {"entity": {
        "id": "pay_wh", "order_id": "order_rzp_wh"}}}}).encode()

    def post(slug, secret, event_id):
        sig = hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()
        return APIClient().post(f"/api/v1/payments/webhooks/razorpay/{slug}/", body, content_type="application/json",
                                HTTP_X_RAZORPAY_SIGNATURE=sig, HTTP_X_RAZORPAY_EVENT_ID=event_id)

    assert post("org-a", "wrong", "e1").status_code == 400
    assert post("org-b", "whsec-a", "e2").status_code in (200, 400)  # B's endpoint never captures A's order
    assert Payment.objects.get(gateway_order_id="order_rzp_wh").status == "pending"
    assert post("org-a", "whsec-a", "e3").status_code == 200
    assert Payment.objects.get(gateway_order_id="order_rzp_wh").status == "captured"


# ── websockets ───────────────────────────────────────────────────────────
@pytest.mark.django_db(transaction=True, serialized_rollback=True)
def test_websocket_subscriptions_respect_the_site(world):
    from config.asgi import application

    room_a = world["room_a1"]

    async def connect(host, origin):
        ws = WebsocketCommunicator(application, f"/ws/rooms/{room_a.id}/availability/",
                                   headers=[(b"host", host.encode()), (b"origin", origin.encode())])
        ok, _ = await ws.connect()
        if ok:
            await ws.disconnect()
        return ok

    async def scenario():
        assert await connect(A, f"http://{A}")
        assert not await connect(B, f"http://{B}")  # A's room is not part of B's site
        assert not await connect(A, "http://evil.example")  # cross-site origin

    async_to_sync(scenario)()


def test_overview_counts_follow_the_site(shop, world):
    root = world["superuser"]
    assert on("localhost", root).get("/api/v1/admin/overview/").data["branches"] == 4
    assert on(A, root).get("/api/v1/admin/overview/").data["branches"] == 2
    assert on(A, root).get("/api/v1/reports/branches/").data["branches"] == 2
