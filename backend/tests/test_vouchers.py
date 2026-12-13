"""Vouchers: promo codes limited in time (N days) and/or to selected customers, offered at checkout and shown
when a pass is scanned."""
from datetime import timedelta
from decimal import Decimal

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile
from django.utils import timezone

from apps.bookings import services as booking_services
from apps.bookings.models import Booking
from apps.memberships.models import Membership, MembershipPlan
from apps.pricing.models import PromoCode

from .conftest import client_for, make_user
from .test_attendance import confirmed_booking, my_pass
from .test_bookings import book, tomorrow_at

pytestmark = pytest.mark.django_db


def quote(c, shop, seat="A01", **extra):
    return c.post("/api/v1/quotes/", {"seats": [str(shop["seats"][seat].id)], "start": tomorrow_at(10).isoformat(),
                                      "duration_unit": "hour", "quantity": 2, **extra}, format="json")


def voucher(shop, code="WELCOME", **extra):
    return PromoCode.objects.create(organization=shop["org_a"], code=code, discount_type="percent", value=20,
                                    show_at_checkout=True, **extra)


def offered(c, shop, **extra):
    r = quote(c, shop, **extra)
    assert r.status_code == 200, r.content
    return {v["code"]: v for v in r.data["vouchers"]}


def test_n_days_from_a_start(shop):
    start = timezone.now() - timedelta(days=2)
    v = voucher(shop, valid_from=start, valid_days=3)
    assert v.valid_until == start + timedelta(days=3)
    c = client_for(shop["customer"])
    assert offered(c, shop)["WELCOME"]["discount"] == "20.00"  # 20 % of 2 h × ₹50

    PromoCode.objects.filter(pk=v.pk).update(valid_until=timezone.now() - timedelta(minutes=1))
    assert "WELCOME" not in offered(c, shop)
    r = book(c, [shop["seats"]["A01"]], tomorrow_at(10), promo_code="welcome")
    assert r.status_code == 400 and "expired" in str(r.data)

    # Created through the API: a start date and a number of days.
    admin = client_for(shop["org_admin_a"])
    r = admin.post("/api/v1/promo-codes/", {"organization": str(shop["org_a"].id), "code": "JAN15",
                                            "discount_type": "fixed", "value": "30", "valid_days": 15,
                                            "valid_from": "2027-01-01T00:00:00+05:30"}, format="json")
    assert r.status_code == 201, r.content
    assert r.data["valid_until"].startswith("2027-01-15T18:30")  # 16 Jan, 00:00 IST


def test_selected_customers_by_list_and_upload(shop):
    v = voucher(shop, audience="selected")
    alice, bob = shop["customer"], make_user("bob@example.test")
    assert "WELCOME" not in offered(client_for(alice), shop)
    r = book(client_for(alice), [shop["seats"]["A01"]], tomorrow_at(10), promo_code="WELCOME")
    assert r.status_code == 400 and "isn't available on your account" in str(r.data)

    admin = client_for(shop["org_admin_a"])
    r = admin.post(f"/api/v1/promo-codes/{v.id}/recipients/",
                   {"recipients": [{"email": "Customer@Example.test", "name": "Alice"}]}, format="json")
    assert r.status_code == 201 and r.data["added"] == 1
    assert "WELCOME" in offered(client_for(alice), shop)
    assert "WELCOME" not in offered(client_for(bob), shop)

    # A spreadsheet adds Bob and someone who hasn't signed up yet; a bad row is reported.
    csv = "Email,Name\nbob@example.test,Bob\nlater@example.test,Later\nnot-an-email,X\n"
    r = admin.post(f"/api/v1/promo-codes/{v.id}/recipients/upload/",
                   {"file": SimpleUploadedFile("list.csv", csv.encode())}, format="multipart")
    assert r.status_code == 200, r.content
    assert r.data["added"] == 2 and r.data["total"] == 3 and r.data["invalid"][0]["row"] == 4
    assert "WELCOME" in offered(client_for(bob), shop)
    later = make_user("later@example.test")
    assert "WELCOME" in offered(client_for(later), shop)

    # Replace keeps only the file's people.
    r = admin.post(f"/api/v1/promo-codes/{v.id}/recipients/upload/",
                   {"file": SimpleUploadedFile("list.csv", b"Email\nbob@example.test\n"), "mode": "replace"},
                   format="multipart")
    assert r.data["removed"] == 2 and r.data["total"] == 1
    assert "WELCOME" not in offered(client_for(alice), shop)
    row = v.recipients.get()
    assert admin.delete(f"/api/v1/promo-codes/{v.id}/recipients/{row.id}/").status_code == 204
    template = admin.get(f"/api/v1/promo-codes/{v.id}/recipients/template/")
    assert template.status_code == 200 and b"Email,Name" in template.content

    # Staff without pricing rights can't touch the list.
    rec = client_for(shop["reception_a1"])
    assert rec.post(f"/api/v1/promo-codes/{v.id}/recipients/", {"email": "x@example.test"},
                    format="json").status_code in (403, 404)


def test_segments(shop):
    alice = shop["customer"]
    new = voucher(shop, "FIRST", audience="selected", segment_new_customers=True)
    loyal = voucher(shop, "LOYAL", audience="selected", segment_min_bookings=1)
    plan = MembershipPlan.objects.create(organization=shop["org_a"], name="Flexi", price=Decimal("1000"))
    members = voucher(shop, "MEMBER", audience="selected")
    members.segment_plans.add(plan)
    c = client_for(alice)
    assert set(offered(c, shop)) == {"FIRST"}

    b = Booking.objects.get(pk=book(c, [shop["seats"]["A02"]], tomorrow_at(14)).data["id"])
    booking_services.confirm_booking(b)
    assert set(offered(c, shop)) == {"LOYAL"}

    now = timezone.now()
    Membership.objects.create(user=alice, plan=plan, organization=shop["org_a"], branch=shop["branch_a1"],
                              status="active", starts_at=now - timedelta(days=1), ends_at=now + timedelta(days=20),
                              amount=Decimal("1000"), total=Decimal("1000"))
    assert set(offered(c, shop)) == {"LOYAL", "MEMBER"}


def test_used_up_vouchers_disappear_and_hidden_codes_still_work(shop):
    voucher(shop, per_user_limit=1)
    PromoCode.objects.create(organization=shop["org_a"], code="SECRET", discount_type="fixed", value=10)
    c = client_for(shop["customer"])
    assert set(offered(c, shop)) == {"WELCOME"}  # SECRET isn't shown, only typed
    assert book(c, [shop["seats"]["A01"]], tomorrow_at(10), promo_code="WELCOME").status_code == 201
    assert offered(c, shop) == {}
    assert book(c, [shop["seats"]["A02"]], tomorrow_at(10), promo_code="SECRET").status_code == 201


def test_staff_quote_offers_the_customers_vouchers(shop):
    v = voucher(shop, audience="selected")
    v.recipients.create(email=shop["customer"].email)
    staff = client_for(shop["org_admin_a"])
    assert "WELCOME" in offered(staff, shop, customer=str(shop["customer"].id))
    assert "WELCOME" not in offered(staff, shop)  # priced for the staff member themselves


def test_scan_shows_the_applied_voucher(shop):
    voucher(shop, description="Welcome offer")
    c = client_for(shop["customer"])
    b = Booking.objects.get(pk=book(c, [shop["seats"]["A02"]], tomorrow_at(10), promo_code="WELCOME").data["id"])
    booking_services.confirm_booking(b)
    start = timezone.now() + timedelta(minutes=10)
    Booking.objects.filter(pk=b.pk).update(starts_at=start, ends_at=start + timedelta(hours=2))
    b.items.update(starts_at=start, ends_at=start + timedelta(hours=2))
    p = my_pass(c, b.reference)
    scan = client_for(shop["reception_a1"]).post("/api/v1/attendance/scan/", {"token": p["token"]}, format="json")
    assert scan.status_code == 200, scan.content
    assert scan.data["vouchers"] == [{"code": "WELCOME", "description": "Welcome offer", "discount": "20.00",
                                      "currency": "INR", "booking": b.reference, "extension": False}]

    plain = confirmed_booking(shop)
    p = my_pass(c, plain.reference)
    scan = client_for(shop["reception_a1"]).post("/api/v1/attendance/scan/", {"token": p["token"]}, format="json")
    assert scan.data["vouchers"] == []


def test_plans_from_another_org_are_refused(shop):
    other = MembershipPlan.objects.create(organization=shop["org_b"], name="B plan", price=Decimal("10"))
    r = client_for(shop["org_admin_a"]).post("/api/v1/promo-codes/", {
        "organization": str(shop["org_a"].id), "code": "X1", "discount_type": "fixed", "value": "5",
        "audience": "selected", "segment_plans": [str(other.id)]}, format="json")
    assert r.status_code == 400 and "segment_plans" in str(r.data)


