"""Booking types per floor (hourly … half-yearly), floor pricing, renaming seats and setting categories."""

from datetime import timedelta
from decimal import Decimal

import pytest
from django.utils import timezone

from apps.bookings.policy import build_schedule
from apps.layouts.models import Layout, LayoutObject
from apps.memberships.models import MembershipPlan
from apps.memberships.services import period_for
from apps.pricing.models import PricingRule
from apps.spaces.models import Floor, Room, Seat, SeatCategory

from .conftest import client_for
from .test_bookings import IST, book
from .test_layouts import doc, load, save, seat, url

pytestmark = pytest.mark.django_db


def err(r) -> str:
    e = r.data["error"]
    return " ".join([e.get("message", "")] + [m for msgs in (e.get("fields") or {}).values() for m in msgs])


def start_date(days=2):
    return (timezone.now().astimezone(IST) + timedelta(days=days)).replace(hour=0, minute=0, second=0,
                                                                         microsecond=0)


# ── six booking types ────────────────────────────────────────────────────
def test_quarterly_and_half_yearly_run_whole_calendar_months(world):
    branch = world["branch_a1"]
    s = start_date()
    q = build_schedule(branch, start=s, unit="quarter", quantity=1)
    h = build_schedule(branch, start=s, unit="halfyear", quantity=2)
    first = s.date()
    q_end, h_end = q.periods[0][1].astimezone(IST).date(), h.periods[0][1].astimezone(IST).date()
    assert (q_end.year * 12 + q_end.month) - (first.year * 12 + first.month) == 3
    assert (h_end.year * 12 + h_end.month) - (first.year * 12 + first.month) == 12
    assert q.pricing_unit == "quarter" and h.units_per_period == [2]


def test_book_quarterly_and_renew(shop):
    org = shop["org_a"]
    PricingRule.objects.create(organization=org, name="Quarter", duration_unit="quarter", price=Decimal("12000"))
    c = client_for(shop["customer"])
    r = book(c, [shop["seats"]["A02"]], start_date(), unit="quarter", quantity=1)
    assert r.status_code == 201, r.content
    assert r.data["duration_unit"] == "quarter" and Decimal(r.data["subtotal"]) == Decimal("12000")
    assert r.data["actions"]["can_renew"] is False  # not paid yet, but the unit itself is renewable
    from apps.bookings.policy import PERIOD_UNITS

    assert "quarter" in PERIOD_UNITS and "halfyear" in PERIOD_UNITS


def test_a_floor_takes_only_the_types_it_offers(shop):
    floor = shop["floor_a1"]
    floor.booking_units = ["month", "quarter"]
    floor.save()
    c = client_for(shop["customer"])
    r = book(c, [shop["seats"]["A02"]], start_date(), unit="day", quantity=1)
    assert r.status_code == 400
    assert "does not take daily bookings" in err(r)
    # the quote endpoint says the same, so the customer learns before paying
    quote = c.post("/api/v1/quotes/", {"seats": [str(shop["seats"]["A02"].id)],
                                               "start": start_date().isoformat(), "duration_unit": "day",
                                               "quantity": 1}, format="json")
    assert quote.status_code == 400


def test_floor_booking_types_are_validated_and_ordered(world):
    c = client_for(world["org_admin_a"])
    f = world["floor_a1"]
    ok = c.patch(f"/api/v1/floors/{f.id}/", {"booking_units": ["halfyear", "hour", "month"]}, format="json")
    assert ok.status_code == 200, ok.content
    assert ok.data["booking_units"] == ["hour", "month", "halfyear"]
    assert c.patch(f"/api/v1/floors/{f.id}/", {"booking_units": []}, format="json").status_code == 400
    assert c.patch(f"/api/v1/floors/{f.id}/", {"booking_units": ["year"]}, format="json").status_code == 400
    # a new floor offers every type until someone narrows it
    assert Floor.objects.create(branch=world["branch_a1"], name="Top", level=5).offered_units == [
        "hour", "day", "week", "month", "quarter", "halfyear"]


def test_booking_options_show_offered_and_priced_types(shop):
    floor = shop["floor_a1"]
    floor.booking_units = ["hour", "day", "month"]  # month has no price: left out
    floor.save()
    r = client_for(shop["customer"]).get(f"/api/v1/availability/rooms/{shop['room_a1'].id}/booking-options/")
    assert r.status_code == 200, r.content
    assert [o["unit"] for o in r.data["options"]] == ["hour", "day"]
    assert r.data["options"][0]["from_price"] == "50.00" and r.data["floor"]["name"] == "Ground"


def test_a_floor_rule_beats_a_category_rule_and_loses_to_a_room_rule(shop):
    org, seat_ = shop["org_a"], shop["seats"]["A02"]
    PricingRule.objects.create(organization=org, name="Ground floor", floor=shop["floor_a1"], duration_unit="hour",
                               price=Decimal("45"))
    c = client_for(shop["customer"])

    def price():
        q = c.post("/api/v1/quotes/", {"seats": [str(seat_.id)], "start": (start_date() + timedelta(
            hours=10)).isoformat(), "duration_unit": "hour", "quantity": 1}, format="json")
        assert q.status_code == 200, q.content
        return Decimal(q.data["lines"][0]["unit_price"])

    assert price() == Decimal("45")
    PricingRule.objects.create(organization=org, name="Hall", room=shop["room_a1"], duration_unit="hour",
                               price=Decimal("40"))
    assert price() == Decimal("40")


def test_a_floor_rule_must_match_its_branch_and_room(world):
    c = client_for(world["org_admin_a"])
    base = {"organization": str(world["org_a"].id), "name": "x", "duration_unit": "halfyear", "price": "1"}
    ok = c.post("/api/v1/pricing-rules/", {**base, "floor": str(world["floor_a1"].id)}, format="json")
    assert ok.status_code == 201, ok.content
    assert ok.data["branch"] == world["branch_a1"].id and ok.data["floor_name"] == "Ground"
    bad = c.post("/api/v1/pricing-rules/", {**base, "floor": str(world["floor_a1"].id),
                                            "room": str(world["room_a2"].id)}, format="json")
    assert bad.status_code == 400


def test_membership_plans_take_quarters_and_half_years(world):
    plan = MembershipPlan.objects.create(organization=world["org_a"], name="Half", duration_unit="halfyear",
                                         duration_count=1, price=Decimal("20000"))
    s, e = period_for(plan, world["branch_a1"], start_date())
    a, b = s.astimezone(IST).date(), e.astimezone(IST).date()
    assert (b.year * 12 + b.month) - (a.year * 12 + a.month) == 6


# ── renaming seats and setting categories ────────────────────────────────
def relabel(c, room, *items):
    return c.post("/api/v1/seats/relabel/", {"room": str(room.id), "seats": list(items)}, format="json")


def test_rename_and_swap_seat_names(shop):
    c = client_for(shop["manager_a1"])
    room, s = shop["room_a1"], shop["seats"]
    r = relabel(c, room, {"id": str(s["A01"].id), "seat_number": "A02"}, {"id": str(s["A02"].id), "seat_number": "A01"})
    assert r.status_code == 200, r.content
    s["A01"].refresh_from_db()
    assert s["A01"].seat_number == "A02"
    dup = relabel(c, room, {"id": str(s["A03"].id), "seat_number": "a04"})
    assert dup.status_code == 400 and "a04" in err(dup).lower()
    assert relabel(c, room, {"id": str(s["A03"].id), "seat_number": "  "}).status_code == 400
    # receptionists cannot rename
    assert relabel(client_for(shop["reception_a1"]), room,
                   {"id": str(s["A03"].id), "seat_number": "X1"}).status_code == 403


def test_rename_and_recategorise_in_a_designed_room_updates_the_layout(world):
    c = client_for(world["manager_a1"])
    room = world["room_a1"]
    key = load(c, room)["draft"]["document"]["objects"][0]["id"]
    save(c, room, doc(seat(key, "A01"), seat("s2", "A02", x=200)), 0)
    assert c.post(url(room, "publish/"), {}, format="json").status_code == 201
    premium = SeatCategory.objects.get(organization=None, code="premium")
    a01 = Seat.objects.get(room=room, layout_key=key)
    r = relabel(c, room, {"id": str(a01.id), "seat_number": "W1", "category": str(premium.id)})
    assert r.status_code == 200, r.content
    layout = Layout.objects.get(room=room)
    drawn = {o["id"]: o for o in layout.draft_document["objects"]}
    assert drawn[key]["seatNumber"] == "W1" and drawn[key]["properties"]["category"] == "premium"
    published = {o["id"]: o for o in layout.published_version.document["objects"]}
    assert published[key]["seatNumber"] == "W1"
    assert LayoutObject.objects.get(version=layout.published_version, object_id=key).label == "W1"
    # publishing again keeps the change instead of undoing it
    rev = load(c, room)["draft"]["revision"]
    save(c, room, layout.draft_document, rev)
    assert c.post(url(room, "publish/"), {}, format="json").status_code == 201
    a01.refresh_from_db()
    assert a01.seat_number == "W1" and a01.category == premium
    # a single seat can be renamed directly too; moving it is still the designer's job
    one = c.patch(f"/api/v1/seats/{a01.id}/", {"seat_number": "W2"})
    assert one.status_code == 200, one.content
    assert Layout.objects.get(room=room).draft_document["objects"][0]["seatNumber"] == "W2"


def test_branch_categories(world):
    c = client_for(world["org_admin_a"])
    r = c.post("/api/v1/seat-categories/", {"organization": str(world["org_a"].id), "branch": str(
        world["branch_a2"].id), "code": "window", "name": "Window", "color": "#22c55e"}, format="json")
    assert r.status_code == 201, r.content
    cat_id = r.data["id"]
    # not usable in another branch
    bad = relabel(c, world["room_a1"], {"id": str(world["seat_a1"].id), "category": cat_id})
    assert bad.status_code == 400 and "only for another branch" in err(bad)
    ok = relabel(c, world["room_a2"], {"id": str(world["seat_a2"].id), "category": cat_id})
    assert ok.status_code == 200, ok.content
    # the list for a branch shows shared categories plus its own
    for_a1 = c.get("/api/v1/seat-categories/", {"for_branch": str(world["branch_a1"].id), "page_size": 100})
    assert cat_id not in [x["id"] for x in for_a1.data["results"]]
    for_a2 = c.get("/api/v1/seat-categories/", {"for_branch": str(world["branch_a2"].id), "page_size": 100})
    row = next(x for x in for_a2.data["results"] if x["id"] == cat_id)
    assert row["seat_count"] == 1 and row["branch_name"] == "A Branch 2"
    # it cannot be moved to a branch whose seats do not use it while seats elsewhere do
    moved = c.patch(f"/api/v1/seat-categories/{cat_id}/", {"branch": str(world["branch_a1"].id)}, format="json")
    assert moved.status_code == 400


def test_parking_bays_keep_parking_categories(world):
    c = client_for(world["org_admin_a"])
    room = world["room_a1"]
    room.category = Room.Category.PARKING
    room.save()
    premium = SeatCategory.objects.get(organization=None, code="premium")
    r = relabel(c, room, {"id": str(world["seat_a1"].id), "category": str(premium.id)})
    assert r.status_code == 400
