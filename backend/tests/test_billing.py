"""Platform billing: fee models per branch and parking area, the monthly ledger, and spaces open to a list."""

import io
from decimal import Decimal

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile

from apps.billing import services
from apps.billing.models import AllowedUser, FeeEntry, FeeStatement, SpaceBillingPlan
from apps.bookings.models import Booking
from apps.payments.models import OrganizationPaymentSettings, Payment
from apps.spaces.models import Room

from .conftest import client_for, make_user
from .test_bookings import book, tomorrow_at
from .test_payments import pay

pytestmark = pytest.mark.django_db

SPACES = "/api/v1/billing/spaces/"


def set_plan(c, branch, model, room=None, access="public"):
    return c.post(SPACES, {"branch": str(branch.id), "room": str(room.id) if room else None, "model": model,
                           "access": access}, format="json")


def paid_booking(shop, seat="A01", customer=None, hour=10):
    c = client_for(customer or shop["customer"])
    b = book(c, [shop["seats"][seat]], tomorrow_at(hour)).data
    _, r = pay(c, b["id"])
    assert r.status_code == 200, r.content
    return Payment.objects.get(pk=r.data["id"])


# ── revenue share ────────────────────────────────────────────────────────
def test_a_payment_through_the_platform_owes_five_percent_by_default(shop):
    p = paid_booking(shop)  # ₹118 through the (simulated) platform account
    fee = FeeEntry.objects.get(payment=p)
    assert fee.kind == "revenue_share" and fee.rate == Decimal("5.00") and fee.amount == Decimal("5.90")


def test_own_account_and_desk_payments_owe_the_lower_rate(shop, world):
    p = paid_booking(shop)
    FeeEntry.objects.all().delete()
    OrganizationPaymentSettings.objects.create(organization=world["org_a"], key_id="rzp_test_x",
                                               key_secret_encrypted="x")
    Payment.objects.filter(pk=p.pk).update(gateway="razorpay", gateway_account="own")
    p.refresh_from_db()
    assert services.on_payment_captured(p).amount == Decimal("2.95")  # 2.5 % of ₹118

    rec = client_for(world["reception_a1"])
    r = rec.post("/api/v1/bookings/", {"seats": [str(shop["seats"]["A02"].id)], "start": tomorrow_at(14).isoformat(),
                                       "duration_unit": "hour", "quantity": 1, "customer": str(world["customer"].id)},
                 format="json")
    cash = rec.post("/api/v1/payments/offline/", {"kind": "booking", "id": r.data["id"], "method": "cash"}, format="json")
    assert FeeEntry.objects.get(payment_id=cash.data["id"]).rate == Decimal("2.50")


def test_a_refund_gives_back_its_share(shop):
    c = client_for(shop["customer"])
    b = book(c, [shop["seats"]["A01"]], tomorrow_at(10, days=5)).data
    pay(c, b["id"])
    c.post(f"/api/v1/my/bookings/{b['id']}/cancel/", {"reason": "sick"}, format="json")
    kinds = dict(FeeEntry.objects.values_list("kind", "amount"))
    assert kinds == {"revenue_share": Decimal("5.90"), "refund_reversal": Decimal("-5.90")}


def test_an_individual_pays_the_rate_the_super_admin_sets(shop, world):
    org = world["org_a"]
    org.tenant_kind = "individual"
    org.save()
    root = client_for(world["superuser"])
    r = root.patch(f"/api/v1/billing/terms/{org.id}/", {"platform_gateway_rate": "7.5"}, format="json")
    assert r.status_code == 200 and r.data["effective_models"] == ["revenue_share"]
    assert FeeEntry.objects.get(payment=paid_booking(shop)).amount == Decimal("8.85")
    # an individual cannot move to a subscription
    assert set_plan(client_for(world["org_admin_a"]), world["branch_a1"], "subscription").status_code == 400


def test_only_the_super_admin_sets_terms_and_kind(world):
    org = world["org_a"]
    admin = client_for(world["org_admin_a"])
    assert admin.get(f"/api/v1/billing/terms/{org.id}/").status_code == 200
    assert admin.patch(f"/api/v1/billing/terms/{org.id}/", {"own_gateway_rate": "0"}, format="json").status_code == 403
    assert admin.patch(f"/api/v1/organizations/{org.id}/", {"tenant_kind": "individual"},
                       format="json").status_code == 400
    assert client_for(world["customer"]).get(f"/api/v1/billing/terms/{org.id}/").status_code == 403


# ── subscription and per-customer models ─────────────────────────────────
def test_a_subscription_space_pays_a_flat_fee_and_no_share(shop, world):
    org = world["org_a"]
    terms = services.terms_for(org)
    terms.subscription_amount = Decimal("1999")
    terms.save()
    assert set_plan(client_for(world["org_admin_a"]), world["branch_a1"], "subscription").status_code == 200
    p = paid_booking(shop)
    assert not FeeEntry.objects.filter(payment=p).exists()
    st = services.close_month(org, services.month_of(tomorrow_at(10)))
    assert st.total == Decimal("1999.00")
    # closing again does not double it; a paid statement is left alone
    assert services.close_month(org, st.month).total == Decimal("1999.00")
    services.set_statement_status(st, FeeStatement.Status.PAID)
    terms.subscription_amount = Decimal("1")
    terms.save()
    assert services.close_month(org, st.month).total == Decimal("1999.00")


def test_per_user_counts_each_customer_once(shop, world):
    org = world["org_a"]
    set_plan(client_for(world["org_admin_a"]), world["branch_a1"], "per_user")
    paid_booking(shop, "A01", hour=9)
    paid_booking(shop, "A02", hour=12)  # same customer again
    paid_booking(shop, "A03", customer=make_user("second@example.test"), hour=15)
    month = services.month_of(tomorrow_at(10))
    st = services.close_month(org, month)
    line = FeeEntry.objects.get(kind="per_user")
    assert line.base_amount == 2 and st.total == Decimal("100.00")  # 2 × ₹50


def test_a_parking_area_can_have_its_own_model(shop, world):
    lot = Room.objects.create(floor=world["floor_a1"], name="Basement parking", number="P1",
                              category=Room.Category.PARKING, length=20, width=12)
    admin = client_for(world["org_admin_a"])
    set_plan(admin, world["branch_a1"], "per_user")
    assert set_plan(admin, world["branch_a1"], "subscription", room=lot).status_code == 200
    assert services.model_for(world["branch_a1"].id, lot.id) == "subscription"
    assert services.model_for(world["branch_a1"].id, world["room_a1"].id) == "per_user"
    # an ordinary room cannot
    assert set_plan(admin, world["branch_a1"], "subscription", room=world["room_a1"]).status_code == 400
    rows = admin.get(SPACES).data["spaces"]
    assert [(r["kind"], r["effective_model"]) for r in rows if r["branch"] == str(world["branch_a1"].id)] == [
        ("branch", "per_user"), ("parking", "subscription")]


def test_a_model_outside_the_terms_is_refused(world):
    terms = services.terms_for(world["org_a"])
    terms.allowed_models = ["revenue_share", "subscription"]
    terms.save()
    assert set_plan(client_for(world["org_admin_a"]), world["branch_a1"], "per_user").status_code == 400
    assert set_plan(client_for(world["manager_a1"]), world["branch_a1"], "subscription").status_code == 403


# ── listed users ─────────────────────────────────────────────────────────
@pytest.fixture
def listed(shop):
    shop["branch_a1"].is_public = True
    shop["branch_a1"].save()
    r = set_plan(client_for(shop["org_admin_a"]), shop["branch_a1"], "subscription", access="listed")
    assert r.status_code == 200, r.content
    plan = SpaceBillingPlan.objects.get(pk=r.data["plan"])
    AllowedUser.objects.create(plan=plan, email="Customer@Example.test", name="On the list")
    shop["plan"] = plan
    return shop


def test_a_listed_branch_shows_and_books_only_for_people_on_its_list(listed):
    branch = listed["branch_a1"]
    outsider = make_user("outsider@example.test")
    names = lambda c: {b["id"] for b in c.get("/api/v1/public/branches/").data["results"]}  # noqa: E731
    from rest_framework.test import APIClient

    assert str(branch.id) not in names(APIClient())
    assert str(branch.id) not in names(client_for(outsider))
    assert str(branch.id) in names(client_for(listed["customer"]))
    assert client_for(outsider).get(f"/api/v1/public/branches/{branch.id}/").status_code == 404

    room = listed["room_a1"]
    window = {"start": tomorrow_at(10).isoformat(), "end": tomorrow_at(12).isoformat()}
    assert client_for(outsider).get(f"/api/v1/availability/rooms/{room.id}/", window).status_code == 404
    assert client_for(listed["customer"]).get(f"/api/v1/availability/rooms/{room.id}/", window).status_code == 200

    refused = book(client_for(outsider), [listed["seats"]["A01"]], tomorrow_at(10))
    assert refused.status_code in (403, 404)
    assert book(client_for(listed["customer"]), [listed["seats"]["A01"]], tomorrow_at(10)).status_code == 201
    # staff cannot book someone off the list into it either
    staff = client_for(listed["reception_a1"]).post(
        "/api/v1/bookings/", {"seats": [str(listed["seats"]["A02"].id)], "start": tomorrow_at(14).isoformat(),
                              "duration_unit": "hour", "quantity": 1, "customer": str(outsider.id)}, format="json")
    assert staff.status_code == 403 and "outsider@example.test" in staff.data["error"]["message"]
    assert Booking.objects.count() == 1



def test_a_parking_area_with_its_own_public_plan_stays_open_in_a_listed_branch(listed):
    """The branch is for listed people only, but its parking has a plan of its own, open to everyone."""
    from rest_framework.test import APIClient

    branch = listed["branch_a1"]
    lot = Room.objects.create(floor=listed["floor_a1"], name="Basement parking", number="P1",
                              category=Room.Category.PARKING, length=20, width=12)
    assert set_plan(client_for(listed["org_admin_a"]), branch, "revenue_share", room=lot).status_code == 200
    outsider = make_user("outsider@example.test")
    window = {"start": tomorrow_at(10).isoformat(), "end": tomorrow_at(12).isoformat()}

    for viewer in (APIClient(), client_for(outsider)):
        r = viewer.get(f"/api/v1/public/branches/{branch.id}/")
        assert r.status_code == 200
        rooms = {room["id"] for f in r.data["floors"] for room in f["rooms"]}
        assert rooms == {str(lot.id)}  # the parking only: the branch's own rooms stay hidden
        assert viewer.get(f"/api/v1/availability/rooms/{lot.id}/", window).status_code != 404
        assert viewer.get(f"/api/v1/availability/rooms/{listed['room_a1'].id}/", window).status_code == 404

    # someone on the list still sees everything
    r = client_for(listed["customer"]).get(f"/api/v1/public/branches/{branch.id}/")
    assert {room["id"] for f in r.data["floors"] for room in f["rooms"]} >= {str(lot.id), str(listed["room_a1"].id)}

    # a parking area that just follows the branch stays hidden with it
    SpaceBillingPlan.objects.filter(room=lot).delete()
    assert client_for(outsider).get(f"/api/v1/public/branches/{branch.id}/").status_code == 404

def test_the_list_is_uploaded_from_excel_or_csv(listed):
    from openpyxl import Workbook

    plan = listed["plan"]
    admin = client_for(listed["org_admin_a"])
    url = f"/api/v1/billing/plans/{plan.id}/upload/"
    wb = Workbook()
    ws = wb.active
    ws.append(["Name", "Email address"])
    ws.append(["Asha", "asha@example.test"])
    ws.append(["Ravi", "RAVI@example.test "])
    ws.append(["Nobody", "not-an-email"])
    ws.append(["Again", "customer@example.test"])
    buf = io.BytesIO()
    wb.save(buf)
    xlsx = SimpleUploadedFile("people.xlsx", buf.getvalue())
    r = admin.post(url, {"file": xlsx}, format="multipart")
    assert r.status_code == 200, r.content
    assert (r.data["added"], r.data["existing"], r.data["total"]) == (2, 1, 3)
    assert r.data["invalid"] == [{"row": 4, "email": "not-an-email", "reason": "Not a valid email address"}]

    csv = SimpleUploadedFile("people.csv", b"Email,Name\nasha@example.test,Asha\n")
    r = admin.post(url, {"file": csv, "mode": "replace"}, format="multipart")
    assert (r.data["removed"], r.data["total"]) == (2, 1)
    assert admin.post(url, {"file": SimpleUploadedFile("x.pdf", b"%PDF")}, format="multipart").status_code == 400
    assert client_for(listed["reception_a1"]).post(url, {"file": csv}, format="multipart").status_code == 404  # no billing access
    template = admin.get(f"/api/v1/billing/plans/{plan.id}/template/")
    assert template.status_code == 200 and b"asha@example.test" in template.content


# ── statements ───────────────────────────────────────────────────────────
def test_the_super_admin_closes_a_month_and_marks_it_paid(shop, world):
    paid_booking(shop)
    month = services.month_of().isoformat()  # a share is billed in the month the money came in
    root = client_for(world["superuser"])
    assert client_for(world["org_admin_a"]).post("/api/v1/billing/statements/close/", {"month": month},
                                                 format="json").status_code == 403
    r = root.post("/api/v1/billing/statements/close/", {"month": month, "organization": str(world["org_a"].id)},
                  format="json")
    assert r.status_code == 200 and r.data[0]["total"] == "5.90"
    st_id = r.data[0]["id"]
    mine = client_for(world["org_admin_a"]).get(f"/api/v1/billing/statements/{st_id}/")
    assert mine.status_code == 200 and len(mine.data["entries"]) == 1
    paid = root.post(f"/api/v1/billing/statements/{st_id}/mark-paid/", {"note": "NEFT 123"}, format="json")
    assert paid.data["status"] == "paid" and paid.data["paid_at"]
    # another tenant's admin sees none of it
    from .conftest import assign
    other = make_user("admin.b@example.test")
    assign(other, world["org_b"], "org_admin")
    assert client_for(other).get(f"/api/v1/billing/statements/{st_id}/").status_code == 404


def test_the_estimate_shows_the_running_month(shop, world):
    paid_booking(shop)
    admin = client_for(world["org_admin_a"])
    e = admin.get("/api/v1/billing/estimate/").data
    assert e["total"] == Decimal("5.90") and e["entries"][0]["kind"] == "revenue_share"
