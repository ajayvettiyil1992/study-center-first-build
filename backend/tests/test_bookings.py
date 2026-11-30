"""Milestone 4: availability ledger, pricing, booking engine (WF4 pre-payment, WF5, concurrency)."""

import re
import threading
import zoneinfo
from datetime import datetime, time, timedelta
from decimal import Decimal
from pathlib import Path

import pytest
from django.db import IntegrityError, connection, transaction
from django.utils import timezone

from apps.availability import services as availability
from apps.availability.models import SeatAllocation
from apps.bookings import services as booking_services
from apps.bookings.models import Booking
from apps.branches.models import OperatingHours
from apps.layouts.models import Layout
from apps.pricing.models import PricingRule, PromoCode
from apps.spaces.models import Seat, SeatCategory

from .conftest import client_for, make_user

pytestmark = pytest.mark.django_db
IST = zoneinfo.ZoneInfo("Asia/Kolkata")


def tomorrow_at(hour, minute=0, days=1):
    d = timezone.now().astimezone(IST).date() + timedelta(days=days)
    return datetime.combine(d, time(hour, minute), tzinfo=IST)


@pytest.fixture
def shop(world):
    """Org A branch 1 gets 6 seats (2 premium, zone-less) and hourly/daily prices."""
    room = world["room_a1"]
    std = world["category"]
    premium = SeatCategory.objects.get(organization=None, code="premium")
    seats = [world["seat_a1"]]
    for i, (num, cat, x) in enumerate([("A02", std, 100), ("A03", std, 200), ("A04", std, 300),
                                       ("P01", premium, 600), ("P02", premium, 700)]):
        seats.append(Seat.objects.create(room=room, category=cat, seat_number=num, x=x, y=100,
                                         tier="premium" if cat == premium else "standard", layout_key=f"k{i}"))
    org = world["org_a"]
    PricingRule.objects.create(organization=org, name="Hourly", duration_unit="hour", price=Decimal("50"),
                               tax_percent=Decimal("18"))
    PricingRule.objects.create(organization=org, name="Premium hourly", duration_unit="hour", price=Decimal("80"),
                               seat_category=premium, tax_percent=Decimal("18"))
    PricingRule.objects.create(organization=org, branch=world["branch_a1"], name="Day pass", duration_unit="day",
                               price=Decimal("300"))
    world["seats"] = {s.seat_number: s for s in seats}
    return world


def book(c, seats, start, unit="hour", quantity=2, **extra):
    return c.post("/api/v1/my/bookings/", {"seats": [str(s.id) for s in seats], "start": start.isoformat(),
                                           "duration_unit": unit, "quantity": quantity, **extra}, format="json")


# ── ledger guarantees ────────────────────────────────────────────────────
def test_exclusion_constraint_blocks_overlap_even_without_the_service(shop):
    seat = shop["seats"]["A01"]
    start = tomorrow_at(10)
    rng = availability.make_range(start, start + timedelta(hours=2))
    SeatAllocation.objects.create(seat=seat, room=seat.room, branch=seat.branch, period=rng, kind="booking")
    with pytest.raises(IntegrityError), transaction.atomic():
        SeatAllocation.objects.create(seat=seat, room=seat.room, branch=seat.branch, kind="booking",
                                      period=availability.make_range(start + timedelta(hours=1),
                                                                     start + timedelta(hours=3)))
    # Back-to-back ([) bounds) and inactive rows are fine.
    SeatAllocation.objects.create(seat=seat, room=seat.room, branch=seat.branch, kind="booking",
                                  period=availability.make_range(start + timedelta(hours=2),
                                                                 start + timedelta(hours=3)))
    SeatAllocation.objects.create(seat=seat, room=seat.room, branch=seat.branch, kind="booking", is_active=False,
                                  period=rng)


@pytest.mark.django_db(transaction=True, serialized_rollback=True)
def test_concurrent_claims_for_one_seat_have_exactly_one_winner(world):
    seat = world["seat_a1"]
    start = tomorrow_at(9)
    results, barrier = [], threading.Barrier(6)

    def worker():
        try:
            barrier.wait()
            availability.claim([availability.ClaimRequest(seat, start, start + timedelta(hours=3))], "booking")
            results.append("ok")
        except availability.SeatUnavailable:
            results.append("taken")
        finally:
            connection.close()

    threads = [threading.Thread(target=worker) for _ in range(6)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert sorted(results) == ["ok"] + ["taken"] * 5
    assert SeatAllocation.objects.filter(seat=seat, is_active=True).count() == 1


def test_only_the_availability_service_writes_allocations():
    """Divergent-availability risk: no other module may create or update SeatAllocation rows."""
    root = Path(__file__).resolve().parent.parent / "apps"
    pattern = re.compile(r"SeatAllocation\.objects\.(create|bulk_create|update|update_or_create|get_or_create)|"
                         r"SeatAllocation\(")
    offenders = [str(p) for p in root.rglob("*.py")
                 if "migrations" not in p.parts and p.parent.name != "availability" and pattern.search(p.read_text())]
    assert offenders == []


# ── pricing ──────────────────────────────────────────────────────────────
def test_quote_uses_most_specific_rule_and_adds_tax(shop):
    c = client_for(shop["customer"])
    r = c.post("/api/v1/quotes/", {"seats": [str(shop["seats"]["A01"].id), str(shop["seats"]["P01"].id)],
                                   "start": tomorrow_at(10).isoformat(), "duration_unit": "hour", "quantity": 2},
               format="json")
    assert r.status_code == 200, r.content
    lines = {line["seat_number"]: line for line in r.data["lines"]}
    assert lines["A01"]["amount"] == "100.00" and lines["P01"]["amount"] == "160.00"
    assert r.data["subtotal"] == "260.00" and r.data["tax"] == "46.80" and r.data["total"] == "306.80"


def test_quote_without_a_rule_fails_instead_of_inventing_a_price(shop):
    c = client_for(shop["customer"])
    r = c.post("/api/v1/quotes/", {"seats": [str(shop["seats"]["A01"].id)], "start": tomorrow_at(10).isoformat(),
                                   "duration_unit": "week", "quantity": 1}, format="json")
    assert r.status_code == 400
    assert "No price is configured" in str(r.data)


def test_promo_code_limits(shop):
    PromoCode.objects.create(organization=shop["org_a"], code="half", discount_type="percent", value=50,
                             per_user_limit=1, max_redemptions=5)
    c = client_for(shop["customer"])
    r = book(c, [shop["seats"]["A01"]], tomorrow_at(10), promo_code="HALF")
    assert r.status_code == 201, r.content
    assert r.data["discount_total"] == "50.00" and r.data["total"] == "59.00"  # (100-50) * 1.18
    again = book(c, [shop["seats"]["A02"]], tomorrow_at(14), promo_code="half")
    assert again.status_code == 400 and "already used" in str(again.data)


# ── booking flow ─────────────────────────────────────────────────────────
def test_customer_books_and_holds_seat_then_others_are_refused(shop):
    alice, bob = shop["customer"], make_user("bob@example.test")
    a01 = shop["seats"]["A01"]
    r = book(client_for(alice), [a01], tomorrow_at(10))
    assert r.status_code == 201, r.content
    assert r.data["status"] == "pending_payment" and r.data["hold_expires_at"]
    assert r.data["items"][0]["seat_number"] == "A01"

    avail = client_for(bob).get(f"/api/v1/availability/rooms/{a01.room_id}/",
                                {"start": tomorrow_at(10).isoformat(), "end": tomorrow_at(12).isoformat()})
    status = {s["seat_number"]: s["status"] for s in avail.data["seats"]}
    assert status["A01"] == "held" and status["A02"] == "available"
    mine = client_for(alice).get(f"/api/v1/availability/rooms/{a01.room_id}/",
                                 {"start": tomorrow_at(10).isoformat(), "end": tomorrow_at(12).isoformat()})
    assert {s["seat_number"]: s["status"] for s in mine.data["seats"]}["A01"] == "mine"

    clash = book(client_for(bob), [a01], tomorrow_at(11))
    assert clash.status_code == 409 and "A01" in clash.data["error"]["message"]

    # Hold lapses → Bob can book.
    Booking.objects.filter(pk=r.data["id"]).update(hold_expires_at=timezone.now() - timedelta(seconds=1))
    SeatAllocation.objects.filter(source_id=r.data["id"]).update(expires_at=timezone.now() - timedelta(seconds=1))
    assert book(client_for(bob), [a01], tomorrow_at(11)).status_code == 201
    assert booking_services.expire_due_bookings() == 1
    assert Booking.objects.get(pk=r.data["id"]).status == "expired"


def test_multi_seat_booking_is_all_or_nothing(shop):
    s = shop["seats"]
    assert book(client_for(make_user("x@example.test")), [s["A02"]], tomorrow_at(10)).status_code == 201
    r = book(client_for(shop["customer"]), [s["A01"], s["A02"], s["A03"]], tomorrow_at(10))
    assert r.status_code == 409
    assert not SeatAllocation.objects.filter(seat__in=[s["A01"], s["A03"]], is_active=True).exists()


def test_zero_total_booking_is_confirmed_immediately(shop):
    PromoCode.objects.create(organization=shop["org_a"], code="FREE", discount_type="percent", value=100)
    r = book(client_for(shop["customer"]), [shop["seats"]["A01"]], tomorrow_at(10), promo_code="free")
    assert r.status_code == 201
    assert r.data["status"] == "confirmed" and r.data["payment_status"] == "not_required"
    assert SeatAllocation.objects.get(source_id=r.data["id"]).kind == "booking"


def test_day_pass_covers_whole_local_days(shop):
    r = book(client_for(shop["customer"]), [shop["seats"]["A01"]], tomorrow_at(15), unit="day", quantity=2)
    assert r.status_code == 201, r.content
    start = datetime.fromisoformat(r.data["starts_at"].replace("Z", "+00:00")).astimezone(IST)
    end = datetime.fromisoformat(r.data["ends_at"].replace("Z", "+00:00")).astimezone(IST)
    assert start.time() == time(0, 0) and (end - start) == timedelta(days=2)
    assert r.data["total"] == "600.00"


def test_operating_hours_slots_and_past_times_are_enforced(shop):
    c = client_for(shop["customer"])
    a01 = shop["seats"]["A01"]
    day = tomorrow_at(0).weekday()
    OperatingHours.objects.create(branch=shop["branch_a1"], weekday=day, opens_at=time(8), closes_at=time(20))
    assert book(c, [a01], tomorrow_at(7)).status_code == 400
    assert book(c, [a01], tomorrow_at(19)).status_code == 400  # 19:00 + 2h passes closing
    assert book(c, [a01], tomorrow_at(10, 15)).status_code == 400  # not on a 30-minute boundary
    assert book(c, [a01], tomorrow_at(10, days=-2)).status_code == 400
    assert book(c, [a01], tomorrow_at(18)).status_code == 201


def test_weekly_recurring_booking_creates_one_item_per_occurrence(shop):
    r = book(client_for(shop["customer"]), [shop["seats"]["A01"]], tomorrow_at(18), quantity=1,
             recurrence={"frequency": "weekly", "count": 4})
    assert r.status_code == 201, r.content
    starts = [datetime.fromisoformat(i["starts_at"].replace("Z", "+00:00")) for i in r.data["items"]]
    assert len(starts) == 4 and all(b - a == timedelta(days=7) for a, b in zip(starts, starts[1:], strict=False))
    assert r.data["total"] == "236.00"


def test_cancel_extend_and_renew(shop):
    c = client_for(shop["customer"])
    a01 = shop["seats"]["A01"]
    pending = book(c, [a01], tomorrow_at(10)).data
    r = c.post(f"/api/v1/my/bookings/{pending['id']}/cancel/", {"reason": "changed plans"}, format="json")
    assert r.status_code == 200 and r.data["booking"]["status"] == "cancelled"
    assert not SeatAllocation.objects.filter(source_id=pending["id"], is_active=True).exists()

    hourly = Booking.objects.get(pk=book(c, [a01], tomorrow_at(10, days=3)).data["id"])
    booking_services.confirm_booking(hourly)
    ext = c.post(f"/api/v1/my/bookings/{hourly.id}/extend/", {"quantity": 1}, format="json")
    assert ext.status_code == 201, ext.content
    assert ext.data["relation"] == "extension" and ext.data["starts_at"] == hourly.ends_at.isoformat().replace(
        "+00:00", "Z")

    day = Booking.objects.get(pk=book(c, [a01], tomorrow_at(0, days=5), unit="day", quantity=1).data["id"])
    booking_services.confirm_booking(day)
    renewal = c.post(f"/api/v1/my/bookings/{day.id}/renew/", {}, format="json")
    assert renewal.status_code == 201 and renewal.data["relation"] == "renewal"
    # Confirmed, 5 days out → free cancellation with a full refund.
    r = c.post(f"/api/v1/my/bookings/{day.id}/cancel/", {}, format="json")
    assert r.status_code == 200 and r.data["refund_percent"] == 100


def test_auto_allocation_strategies(shop):
    c = client_for(shop["customer"])
    base = {"room": str(shop["room_a1"].id), "start": tomorrow_at(10).isoformat(), "duration_unit": "hour",
            "quantity": 1}
    r = c.post("/api/v1/my/bookings/auto-allocate/", {**base, "count": 2, "strategy": "premium_first"},
               format="json")
    assert r.status_code == 201, r.content
    assert sorted(i["seat_number"] for i in r.data["items"]) == ["P01", "P02"]
    r = c.post("/api/v1/my/bookings/auto-allocate/", {**base, "count": 3, "strategy": "zone_cluster"}, format="json")
    assert r.status_code == 201
    assert sorted(i["seat_number"] for i in r.data["items"]) in (["A01", "A02", "A03"], ["A02", "A03", "A04"])
    r = c.post("/api/v1/my/bookings/auto-allocate/", {**base, "count": 5}, format="json")
    assert r.status_code == 409


def test_idempotency_key_replays_the_first_response(shop):
    c = client_for(shop["customer"])
    payload = {"seats": [str(shop["seats"]["A01"].id)], "start": tomorrow_at(10).isoformat(),
               "duration_unit": "hour", "quantity": 1}
    first = c.post("/api/v1/my/bookings/", payload, format="json", HTTP_IDEMPOTENCY_KEY="abc-123")
    second = c.post("/api/v1/my/bookings/", payload, format="json", HTTP_IDEMPOTENCY_KEY="abc-123")
    assert first.status_code == second.status_code == 201
    assert first.data["id"] == second.data["id"] and Booking.objects.count() == 1


def test_maintenance_block_makes_seats_unavailable(shop):
    mgr = client_for(shop["manager_a1"])
    a01 = shop["seats"]["A01"]
    r = mgr.post("/api/v1/availability/blocks/", {"seats": [str(a01.id)], "start": tomorrow_at(8).isoformat(),
                                                    "end": tomorrow_at(12).isoformat(), "note": "Fixing lamp"},
                 format="json")
    assert r.status_code == 201, r.content
    assert book(client_for(shop["customer"]), [a01], tomorrow_at(10)).status_code == 409
    assert mgr.delete(f"/api/v1/availability/blocks/{r.data[0]['id']}/").status_code == 204
    assert book(client_for(shop["customer"]), [a01], tomorrow_at(10)).status_code == 201


# ── staff and isolation ──────────────────────────────────────────────────
def test_staff_book_for_customers_and_cannot_cross_tenants(shop, world):
    rec = client_for(world["reception_a1"])
    payload = {"seats": [str(shop["seats"]["A01"].id)], "start": tomorrow_at(10).isoformat(),
               "duration_unit": "hour", "quantity": 1, "customer": str(world["customer"].id)}
    r = rec.post("/api/v1/bookings/", payload, format="json")
    assert r.status_code == 201, r.content
    assert r.data["customer"]["email"] == world["customer"].email
    booking_id = r.data["id"]
    # The customer sees it as their own.
    assert client_for(world["customer"]).get(f"/api/v1/my/bookings/{booking_id}/").status_code == 200
    # Another customer does not.
    assert client_for(make_user("eve@example.test")).get(f"/api/v1/my/bookings/{booking_id}/").status_code == 404
    # Staff from org B can neither see it nor book org A's seats.
    from .conftest import assign
    b_admin = make_user("admin.b@example.test")
    assign(b_admin, world["org_b"], "org_admin")
    cb = client_for(b_admin)
    assert cb.get(f"/api/v1/bookings/{booking_id}/").status_code == 404
    assert cb.post("/api/v1/bookings/", {**payload, "start": tomorrow_at(14).isoformat()},
                   format="json").status_code == 404
    # Customers known to the receptionist include this customer.
    emails = [c["email"] for c in rec.get("/api/v1/customers/").data["results"]]
    assert world["customer"].email in emails
    assert client_for(world["customer"]).get("/api/v1/bookings/").data["count"] == 0


def test_pricing_rules_are_scoped(shop, world):
    mgr = client_for(world["manager_a1"])  # branch manager has no pricing.manage
    assert mgr.get("/api/v1/pricing-rules/").data["count"] == 0
    admin = client_for(world["org_admin_a"])
    r = admin.post("/api/v1/pricing-rules/", {"organization": str(world["org_a"].id), "name": "Weekly",
                                              "duration_unit": "week", "price": "1500"}, format="json")
    assert r.status_code == 201, r.content
    bad = admin.post("/api/v1/pricing-rules/", {"organization": str(world["org_a"].id), "name": "X",
                                                "duration_unit": "week", "price": "1",
                                                "room": str(world["room_b1"].id)}, format="json")
    assert bad.status_code == 400


def test_publishing_a_layout_cannot_remove_a_booked_seat(shop):
    a01 = shop["seats"]["A01"]
    booking = Booking.objects.get(pk=book(client_for(shop["customer"]), [a01], tomorrow_at(10)).data["id"])
    booking_services.confirm_booking(booking)
    room = shop["room_a1"]
    mgr = client_for(shop["manager_a1"])
    layout = mgr.get(f"/api/v1/layouts/{room.id}/").data
    doc = layout["draft"]["document"]
    doc["objects"] = [o for o in doc["objects"] if o.get("seatNumber") != "A01"]
    assert mgr.put(f"/api/v1/layouts/{room.id}/draft/", {"document": doc, "base_revision": 0},
                   format="json").status_code == 200
    r = mgr.post(f"/api/v1/layouts/{room.id}/publish/", {}, format="json")
    assert r.status_code == 409 and "A01" in str(r.data)
    assert Layout.objects.get(room=room).published_version is None


def test_booking_policy_is_configurable_per_branch(shop, world):
    url = f"/api/v1/branches/{world['branch_a1'].id}/booking-policy/"
    mgr = client_for(world["manager_a1"])
    assert mgr.get(url).data["policy"]["hold_minutes"] == 10
    assert mgr.put(url, {"policy": {"hold_minutes": 0}}, format="json").status_code == 400
    assert mgr.put(url, {"policy": {"bogus": 1}}, format="json").status_code == 400
    r = mgr.put(url, {"policy": {"hold_minutes": 5, "min_duration_minutes": 120}}, format="json")
    assert r.status_code == 200 and r.data["policy"]["hold_minutes"] == 5
    assert client_for(world["reception_a1"]).put(url, {"policy": {"hold_minutes": 6}},
                                                 format="json").status_code == 403
    c = client_for(shop["customer"])
    assert book(c, [shop["seats"]["A01"]], tomorrow_at(10), quantity=1).status_code == 400  # 2 h minimum now
    r = book(c, [shop["seats"]["A01"]], tomorrow_at(10), quantity=2)
    hold = datetime.fromisoformat(r.data["hold_expires_at"].replace("Z", "+00:00"))
    assert hold - timezone.now() < timedelta(minutes=5, seconds=5)


def test_customer_lookup_by_exact_email_narrows_for_everyone(shop, world):
    walk_in = make_user("walkin@example.test")
    for user in (world["superuser"], world["reception_a1"]):
        r = client_for(user).get("/api/v1/customers/", {"email": "WALKIN@example.test"})
        assert [c["email"] for c in r.data["results"]] == [walk_in.email]
    # Without the exact email, a receptionist only sees customers known to their branch.
    assert walk_in.email not in [c["email"] for c in client_for(world["reception_a1"]).get(
        "/api/v1/customers/").data["results"]]
