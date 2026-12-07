"""Parking: bays drawn in the designer become bookable seats, priced by vehicle, booked with a vehicle number."""

from decimal import Decimal

import pytest

from apps.bookings.models import Booking
from apps.layouts.document import validate_structure
from apps.pricing.models import PricingRule
from apps.spaces.models import Floor, Room, Seat, SeatCategory

from .conftest import client_for
from .test_bookings import book, tomorrow_at
from .test_layouts import doc, load, save, url

pytestmark = pytest.mark.django_db


def bay(obj_id, number, x, y=100, vehicle="car"):
    w, h = (250, 500) if vehicle == "car" else (100, 200)
    return {"id": obj_id, "type": "parking_bay", "seatNumber": number, "x": x, "y": y, "width": w, "height": h,
            "rotation": 0, "properties": {"vehicle": vehicle}}


@pytest.fixture
def lot(world):
    """A basement parking area in org A branch 1, drawn and published with two car bays and one for a bike."""
    floor = Floor.objects.create(branch=world["branch_a1"], name="Basement", level=-1)
    room = Room.objects.create(floor=floor, name="Basement parking", number="P1", category=Room.Category.PARKING,
                               length=20, width=12)
    c = client_for(world["manager_a1"])
    document = doc(
        bay("bay-1", "P01", 100), bay("bay-2", "P02", 400), bay("bay-3", "T01", 800, vehicle="two_wheeler"),
        {"id": "lane-1", "type": "lane", "x": 0, "y": 700, "width": 2000, "height": 500, "rotation": 0},
        {"id": "pillar-1", "type": "pillar", "x": 1500, "y": 200, "width": 60, "height": 60, "rotation": 0},
        width=2000, height=1200,
    )
    assert load(c, room)["draft"]["revision"] == 0
    saved = save(c, room, document, 0)
    assert saved.status_code == 200, saved.content
    pub = c.post(url(room, "publish/"), {"notes": "Bays"}, format="json")
    assert pub.status_code == 201, pub.content
    world["lot"] = room
    world["bays"] = {s.seat_number: s for s in Seat.objects.filter(room=room).select_related("category")}
    org = world["org_a"]
    PricingRule.objects.create(organization=org, name="Car hourly", duration_unit="hour", price=Decimal("40"),
                               seat_category=SeatCategory.objects.get(organization=None, code="car_bay"))
    PricingRule.objects.create(organization=org, name="Bike hourly", duration_unit="hour", price=Decimal("15"),
                               seat_category=SeatCategory.objects.get(organization=None, code="two_wheeler_bay"))
    return world


def test_a_bay_needs_a_number_and_a_known_vehicle():
    assert validate_structure(doc(bay("b", "P01", 100))).valid
    unnumbered = bay("b", "P01", 100)
    del unnumbered["seatNumber"]
    assert not validate_structure(doc(unnumbered)).valid
    boat = bay("b", "P01", 100)
    boat["properties"]["vehicle"] = "boat"
    assert not validate_structure(doc(boat)).valid


def test_publishing_turns_bays_into_seats_of_their_vehicle(lot):
    bays = lot["bays"]
    assert set(bays) == {"P01", "P02", "T01"}  # lanes and pillars are drawn, not booked
    assert bays["P01"].category.code == "car_bay"
    assert bays["T01"].category.code == "two_wheeler_bay"
    # reopening the published area draws the bays again as bays
    c = client_for(lot["manager_a1"])
    kinds = {o["seatNumber"]: (o["type"], o["properties"]["vehicle"])
             for o in load(c, lot["lot"])["draft"]["document"]["objects"] if o.get("seatNumber")}
    assert kinds == {"P01": ("parking_bay", "car"), "P02": ("parking_bay", "car"),
                     "T01": ("parking_bay", "two_wheeler")}


def test_a_bay_is_booked_with_a_vehicle_number_and_priced_by_vehicle(lot):
    c = client_for(lot["customer"])
    car, bike = lot["bays"]["P01"], lot["bays"]["T01"]

    missing = book(c, [car], tomorrow_at(10))
    assert missing.status_code == 400, missing.content
    assert "vehicle" in str(missing.data).lower()

    r = book(c, [car], tomorrow_at(10), vehicle_number="  kl07  ab 1234 ")
    assert r.status_code == 201, r.content
    assert r.data["vehicle_number"] == "KL07 AB 1234"
    assert Decimal(r.data["subtotal"]) == Decimal("80")  # 2 hours of a car bay

    two_wheeler = book(c, [bike], tomorrow_at(10), vehicle_number="KL 07 X 9")
    assert two_wheeler.status_code == 201, two_wheeler.content
    assert Decimal(two_wheeler.data["subtotal"]) == Decimal("30")

    # someone else cannot take the held bay
    from .conftest import make_user
    clash = book(client_for(make_user("other@example.test")), [car], tomorrow_at(11), vehicle_number="TN 01 A 1")
    assert clash.status_code == 409


def test_seats_still_book_without_a_vehicle_and_extensions_keep_it(lot):
    PricingRule.objects.create(organization=lot["org_a"], name="Seat hourly", duration_unit="hour", price=Decimal("50"))
    c = client_for(lot["customer"])
    seat = book(c, [lot["seat_a1"]], tomorrow_at(10))
    assert seat.status_code == 201, seat.content
    assert seat.data["vehicle_number"] == ""

    from apps.bookings import services
    r = book(c, [lot["bays"]["P02"]], tomorrow_at(14), vehicle_number="KA 01 Z 7")
    booking = Booking.objects.get(pk=r.data["id"])
    Booking.objects.filter(pk=booking.pk).update(status=Booking.Status.CONFIRMED)
    booking.refresh_from_db()
    child = services.extend_booking(booking, quantity=1, actor=lot["customer"])
    assert child.vehicle_number == "KA 01 Z 7"


def test_the_check_in_pass_names_the_vehicle(lot):
    from apps.attendance.services import _booking_subject
    from django.utils import timezone

    r = book(client_for(lot["customer"]), [lot["bays"]["P01"]], tomorrow_at(10), vehicle_number="KL 07 AB 1234")
    subject = _booking_subject(Booking.objects.get(pk=r.data["id"]), timezone.now())
    assert "P01" in subject.seat_label and "KL 07 AB 1234" in subject.seat_label


def test_seat_prices_never_price_parking_bays(lot):
    """A branch-wide seat price must not leak onto the parking area of the same branch, and back."""
    from apps.pricing import services as pricing

    PricingRule.objects.filter(organization=lot["org_a"]).delete()
    seat_rule = PricingRule.objects.create(organization=lot["org_a"], branch=lot["branch_a1"], name="Seats hourly",
                                           duration_unit="hour", price=Decimal("50"))
    assert seat_rule.space_kind == "seats"
    rules = list(pricing.candidate_rules(lot["org_a"].id, "hour"))
    assert pricing.rule_for(lot["seat_a1"], "hour", rules) == seat_rule
    assert pricing.rule_for(lot["bays"]["P01"], "hour", rules) is None  # no parking price: not the seat price

    bay_rule = PricingRule.objects.create(organization=lot["org_a"], branch=lot["branch_a1"], name="Parking hourly",
                                          duration_unit="hour", price=Decimal("30"), space_kind="parking")
    rules = list(pricing.candidate_rules(lot["org_a"].id, "hour"))
    assert pricing.rule_for(lot["bays"]["P01"], "hour", rules) == bay_rule
    assert pricing.rule_for(lot["seat_a1"], "hour", rules) == seat_rule


def test_a_price_rule_for_a_parking_area_is_a_parking_rule(lot):
    c = client_for(lot["org_admin_a"])
    base = {"organization": str(lot["org_a"].id), "name": "P1 hourly", "duration_unit": "hour", "price": "30"}
    r = c.post("/api/v1/pricing-rules/", {**base, "room": str(lot["lot"].id)}, format="json")
    assert r.status_code == 400 and "room" in r.data.get("error", r.data).get("fields", r.data)
    r = c.post("/api/v1/pricing-rules/", {**base, "room": str(lot["lot"].id), "space_kind": "parking"}, format="json")
    assert r.status_code == 201, r.content
    car = SeatCategory.objects.get(organization=None, code="car_bay")
    r = c.post("/api/v1/pricing-rules/", {**base, "seat_category": str(car.id)}, format="json")
    assert r.status_code == 400
