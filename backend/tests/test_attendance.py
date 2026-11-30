"""Milestone 9: QR passes, check-in/out, duplicate prevention (WF10)."""

from datetime import timedelta

import pytest
from django.utils import timezone

from apps.attendance import services
from apps.bookings import services as booking_services
from apps.bookings.models import Booking, BookingItem

from .conftest import client_for, make_user
from .test_bookings import book, tomorrow_at

pytestmark = pytest.mark.django_db


def confirmed_booking(shop, starts_in=timedelta(minutes=10)):
    b = Booking.objects.get(pk=book(client_for(shop["customer"]), [shop["seats"]["A01"]], tomorrow_at(10)).data["id"])
    booking_services.confirm_booking(b)
    start = timezone.now() + starts_in
    Booking.objects.filter(pk=b.pk).update(starts_at=start, ends_at=start + timedelta(hours=2))
    BookingItem.objects.filter(booking=b).update(starts_at=start, ends_at=start + timedelta(hours=2))
    return b


def my_pass(c, reference):
    passes = c.get("/api/v1/attendance/my-passes/").data
    return next(p for p in passes if p["reference"] == reference)


def test_wf10_scan_check_in_duplicate_and_check_out(shop):
    b = confirmed_booking(shop)
    customer = client_for(shop["customer"])
    p = my_pass(customer, b.reference)
    assert p["token"].startswith("SC1.") and "customer" not in p and p["seat"].startswith("A01")

    rec = client_for(shop["reception_a1"])
    scan = rec.post("/api/v1/attendance/scan/", {"token": p["token"]}, format="json")
    assert scan.status_code == 200, scan.content
    assert scan.data["can_check_in"] and scan.data["customer"]["email"] == shop["customer"].email

    first = rec.post("/api/v1/attendance/check-in/", {"token": p["token"]}, format="json")
    assert first.status_code == 201 and first.data["kind"] == "booking"
    dup = rec.post("/api/v1/attendance/check-in/", {"token": p["token"]}, format="json")
    assert dup.status_code == 409 and dup.data["error"]["code"] == "already_checked_in"
    assert rec.post("/api/v1/attendance/scan/", {"token": p["token"]}, format="json").data["can_check_in"] is False

    out = rec.post("/api/v1/attendance/check-out/", {"token": p["token"]}, format="json")
    assert out.status_code == 200 and out.data["checked_out_at"]
    # After leaving, the customer may come back in during the booking.
    assert rec.post("/api/v1/attendance/check-in/", {"token": p["token"]}, format="json").status_code == 201
    records = rec.get("/api/v1/attendance/records/").data["results"]
    assert len(records) == 2


def test_tampered_forged_and_foreign_passes_are_refused(shop, world):
    b = confirmed_booking(shop)
    token = my_pass(client_for(shop["customer"]), b.reference)["token"]
    rec = client_for(shop["reception_a1"])
    tampered = token[:-3] + ("aaa" if not token.endswith("aaa") else "bbb")
    assert rec.post("/api/v1/attendance/scan/", {"token": tampered}, format="json").status_code == 400
    assert rec.post("/api/v1/attendance/scan/", {"token": "hello"}, format="json").status_code == 400
    forged = services.make_token("booking", b.id, make_user("mallory@example.test").id)
    assert rec.post("/api/v1/attendance/scan/", {"token": forged}, format="json").status_code == 404
    # Staff of another branch cannot use the pass.
    from .conftest import assign
    rec_a2 = make_user("reception.a2@example.test")
    assign(rec_a2, world["org_a"], "receptionist", world["branch_a2"])
    assert client_for(rec_a2).post("/api/v1/attendance/check-in/", {"token": token},
                                   format="json").status_code == 404
    # Customers cannot check themselves in.
    assert client_for(shop["customer"]).post("/api/v1/attendance/check-in/", {"token": token},
                                             format="json").status_code == 404


def test_time_window_and_cancellation_are_enforced(shop):
    early = confirmed_booking(shop, starts_in=timedelta(hours=5))
    token = my_pass(client_for(shop["customer"]), early.reference)["token"]
    rec = client_for(shop["reception_a1"])
    r = rec.post("/api/v1/attendance/check-in/", {"token": token}, format="json")
    assert r.status_code == 409 and "Too early" in r.data["error"]["message"]
    Booking.objects.filter(pk=early.pk).update(status="cancelled")
    r = rec.post("/api/v1/attendance/check-in/", {"token": token}, format="json")
    assert r.status_code == 409 and "cancelled" in r.data["error"]["message"]


def test_membership_pass_checks_in(plans):
    from .test_memberships import buy, pay_membership

    c = client_for(plans["customer"])
    m = buy(c, plans["flex"], plans["branch_a1"]).data
    pay_membership(c, m["id"])
    p = my_pass(c, m["reference"])
    rec = client_for(plans["reception_a1"])
    r = rec.post("/api/v1/attendance/check-in/", {"token": p["token"], "method": "manual"}, format="json")
    assert r.status_code == 201 and r.data["kind"] == "membership" and r.data["method"] == "manual"
