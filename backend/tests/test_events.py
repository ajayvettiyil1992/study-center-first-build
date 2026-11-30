"""Milestone 7: events, event templates, registrations (WF7, WF8, critical event/membership exclusion)."""

from datetime import timedelta
from decimal import Decimal

import pytest
from django.utils import timezone

from apps.availability.models import SeatAllocation
from apps.events import services
from apps.events.models import Event, EventRegistration
from apps.layouts.models import SeatingTemplate
from apps.memberships.models import MembershipPlan
from apps.payments.models import Refund
from apps.pricing.models import PricingRule
from apps.spaces.models import Seat

from .conftest import client_for, make_user
from .test_bookings import book, tomorrow_at
from .test_memberships import buy, pay_membership

pytestmark = pytest.mark.django_db


def seat(obj_id, number, x):
    return {"id": obj_id, "type": "seat", "seatNumber": number, "x": x, "y": 200, "width": 60, "height": 60,
            "rotation": 0, "properties": {"category": "standard"}}


@pytest.fixture
def hall(world):
    """Room A1 designed and published with 3 seats; hourly pricing configured."""
    room = world["room_a1"]
    mgr = client_for(world["manager_a1"])
    doc = {"layout_version": 1, "unit": "cm", "room": {"width": 1000, "height": 800}, "grid": {"size": 10},
           "objects": [seat("s1", "A01", 100), seat("s2", "A02", 300), seat("s3", "A03", 500)]}
    assert mgr.put(f"/api/v1/layouts/{room.id}/draft/", {"document": doc, "base_revision": 0},
                   format="json").status_code == 200
    assert mgr.post(f"/api/v1/layouts/{room.id}/publish/", {}, format="json").status_code == 201
    PricingRule.objects.create(organization=world["org_a"], name="Hourly", duration_unit="hour", price=50)
    world["mgr"] = mgr
    return world


def create_event(c, room, **extra):
    body = {"room": str(room.id), "title": "Mock test", "starts_at": tomorrow_at(10, days=3).isoformat(),
            "ends_at": tomorrow_at(13, days=3).isoformat(), "capacity": 10, "price": "200",
            "seat_selection": "choose", **extra}
    r = c.post("/api/v1/events/", body, format="json")
    assert r.status_code == 201, r.content
    return r.data


def test_wf7_create_publish_register_and_pay(hall):
    mgr, room = hall["mgr"], hall["room_a1"]
    ev = create_event(mgr, room)
    assert ev["status"] == "draft" and ev["layout"]["seat_count"] == 3 and ev["capacity_effective"] == 3
    r = mgr.post(f"/api/v1/events/{ev['id']}/publish/")
    assert r.status_code == 200 and r.data["status"] == "published"
    assert SeatAllocation.objects.filter(source_id=ev["id"], kind="event", is_active=True).count() == 3

    # The room is blocked: hourly bookings during the event are refused.
    a01 = Seat.objects.get(room=room, seat_number="A01")
    assert book(client_for(hall["customer"]), [a01], tomorrow_at(11, days=3), quantity=1).status_code == 409

    alice, bob = client_for(hall["customer"]), client_for(make_user("bob@example.test"))
    listed = alice.get("/api/v1/public/events/").data["results"]
    assert [e["id"] for e in listed] == [ev["id"]]
    reg = alice.post("/api/v1/my/event-registrations/", {"event": ev["id"], "seat": "s2"}, format="json")
    assert reg.status_code == 201, reg.content
    assert reg.data["seat_number"] == "A02" and reg.data["status"] == "pending_payment"
    assert alice.post("/api/v1/my/event-registrations/", {"event": ev["id"]}, format="json").status_code == 409
    assert bob.post("/api/v1/my/event-registrations/", {"event": ev["id"], "seat": "s2"},
                    format="json").status_code == 409
    seating = bob.get(f"/api/v1/public/events/{ev['id']}/seating/").data
    assert seating["taken"] == ["s2"]

    checkout = alice.post("/api/v1/payments/orders/", {"kind": "event_registration", "id": reg.data["id"]},
                          format="json").data
    assert checkout["amount"] == 20000
    sim = alice.post("/api/v1/payments/simulate/", {"order_id": checkout["order_id"]}, format="json").data
    assert alice.post("/api/v1/payments/verify/", sim, format="json").data["status"] == "captured"
    assert EventRegistration.objects.get(pk=reg.data["id"]).status == "confirmed"

    # Fill the remaining seats, then the event is full.
    assert bob.post("/api/v1/my/event-registrations/", {"event": ev["id"]}, format="json").data["seat_number"] == "A01"
    carol = client_for(make_user("carol@example.test"))
    assert carol.post("/api/v1/my/event-registrations/", {"event": ev["id"]}, format="json").status_code == 201
    full = client_for(make_user("dave@example.test")).post("/api/v1/my/event-registrations/", {"event": ev["id"]},
                                                           format="json")
    assert full.status_code == 409 and "full" in full.data["error"]["message"]

    regs = mgr.get(f"/api/v1/events/{ev['id']}/registrations/").data
    assert len(regs) == 3
    # Attendee cancels 3 days out → full refund.
    r = alice.post(f"/api/v1/my/event-registrations/{reg.data['id']}/cancel/")
    assert r.status_code == 200 and r.data["refund_percent"] == 100
    assert Refund.objects.get().amount == Decimal("200.00")


def test_critical_event_and_assigned_membership_never_share_a_seat(hall):
    plan = MembershipPlan.objects.create(organization=hall["org_a"], name="Reserved", seat_mode="assigned",
                                         price=Decimal("1000"))
    a01 = Seat.objects.get(room=hall["room_a1"], seat_number="A01")
    c = client_for(hall["customer"])
    m = buy(c, plan, hall["branch_a1"], seat=a01)
    assert m.status_code == 201
    pay_membership(c, m.data["id"])

    ev = create_event(hall["mgr"], hall["room_a1"])
    r = hall["mgr"].post(f"/api/v1/events/{ev['id']}/publish/")
    assert r.status_code == 409 and r.data["error"]["code"] == "room_unavailable"
    assert [x["seat_number"] for x in r.data["error"]["conflicts"]] == ["A01"]
    assert not SeatAllocation.objects.filter(source_id=ev["id"], is_active=True).exists()
    assert Event.objects.get(pk=ev["id"]).status == "draft"

    # The other way round: a published event blocks a later membership on its seats.
    other_room_event = create_event(hall["mgr"], hall["room_a1"], starts_at=tomorrow_at(10, days=60).isoformat(),
                                    ends_at=tomorrow_at(12, days=60).isoformat())
    a02 = Seat.objects.get(room=hall["room_a1"], seat_number="A02")
    plan_day = MembershipPlan.objects.create(organization=hall["org_a"], name="Day seat", seat_mode="assigned",
                                             duration_unit="day", price=Decimal("100"))
    assert hall["mgr"].post(f"/api/v1/events/{other_room_event['id']}/publish/").status_code == 200
    clash = buy(client_for(make_user("z@example.test")), plan_day, hall["branch_a1"], days=60, seat=a02)
    assert clash.status_code == 409


def test_wf8_event_templates_are_versioned_and_reused(hall):
    mgr = hall["mgr"]
    exam = SeatingTemplate.objects.get(organization=None, arrangement_type="exam_hall")
    body = {"organization": str(hall["org_a"].id), "name": "Weekly mock exam",
            "version": {"title": "Mock exam", "duration_minutes": 180, "capacity": 200, "price": "0",
                        "seat_selection": "auto", "seating_template_version": str(exam.current_version_id),
                        "category": None}}
    t = mgr.post("/api/v1/event-templates/", body, format="json")
    assert t.status_code == 403  # branch managers need an org-wide grant for org templates
    admin = client_for(hall["org_admin_a"])
    t = admin.post("/api/v1/event-templates/", body, format="json")
    assert t.status_code == 201, t.content
    assert t.data["current"]["version_number"] == 1

    start = tomorrow_at(9, days=7)
    ev = mgr.post("/api/v1/events/from-template/", {"template": t.data["id"], "room": str(hall["room_a1"].id),
                                                     "starts_at": start.isoformat()}, format="json")
    assert ev.status_code == 201, ev.content
    assert ev.data["template"]["version_number"] == 1 and ev.data["layout"]["source"] in ("template", "room")
    frozen = Event.objects.get(pk=ev.data["id"]).layout.document

    v2 = admin.post(f"/api/v1/event-templates/{t.data['id']}/versions/",
                    {"title": "Mock exam (new format)", "duration_minutes": 120, "capacity": 50, "price": "100",
                     "seat_selection": "none"}, format="json")
    assert v2.status_code == 201 and v2.data["version_number"] == 2
    # The existing event keeps its pinned version and frozen layout.
    e = Event.objects.get(pk=ev.data["id"])
    assert e.template_version.version_number == 1 and e.layout.document == frozen and e.title == "Mock exam"
    ev2 = mgr.post("/api/v1/events/from-template/", {"template": t.data["id"], "room": str(hall["room_a1"].id),
                                                      "starts_at": tomorrow_at(9, days=14).isoformat()}, format="json")
    assert ev2.data["title"] == "Mock exam (new format)" and ev2.data["price"] == "100.00"
    # Used templates cannot be deleted; nor can the seating template they reference.
    assert admin.delete(f"/api/v1/event-templates/{t.data['id']}/").status_code == 409
    from apps.layouts import services as layout_services
    assert layout_services.template_in_use(exam)


def test_lifecycle_rules_and_cancellation(hall):
    mgr = hall["mgr"]
    ev = create_event(mgr, hall["room_a1"], seat_selection="none", price="0")
    assert mgr.post(f"/api/v1/events/{ev['id']}/close-registration/").status_code == 409  # draft
    mgr.post(f"/api/v1/events/{ev['id']}/publish/")
    reg = client_for(hall["customer"]).post("/api/v1/my/event-registrations/", {"event": ev["id"]}, format="json")
    assert reg.data["status"] == "confirmed"  # free event
    assert mgr.patch(f"/api/v1/events/{ev['id']}/", {"starts_at": tomorrow_at(11, days=3).isoformat()},
                     format="json").status_code == 409
    assert mgr.patch(f"/api/v1/events/{ev['id']}/", {"title": "Renamed"}, format="json").data["title"] == "Renamed"
    assert mgr.post(f"/api/v1/events/{ev['id']}/close-registration/").data["status"] == "registration_closed"
    assert client_for(make_user("late@example.test")).post("/api/v1/my/event-registrations/", {"event": ev["id"]},
                                                           format="json").status_code == 409
    r = mgr.post(f"/api/v1/events/{ev['id']}/cancel/", {"reason": "Trainer ill"}, format="json")
    assert r.data["status"] == "cancelled"
    assert EventRegistration.objects.get(pk=reg.data["id"]).status == "cancelled"
    assert not SeatAllocation.objects.filter(source_id=ev["id"], is_active=True).exists()
    assert mgr.post(f"/api/v1/events/{ev['id']}/publish/").status_code == 409

    ev2 = Event.objects.get(pk=create_event(mgr, hall["room_a1"], seat_selection="none",
                                            starts_at=tomorrow_at(10, days=9).isoformat(),
                                            ends_at=tomorrow_at(12, days=9).isoformat())["id"])
    services.publish(ev2, hall["manager_a1"])
    Event.objects.filter(pk=ev2.pk).update(starts_at=timezone.now() - timedelta(hours=1),
                                           ends_at=timezone.now() + timedelta(hours=1))
    assert services.advance_events()["ongoing"] == 1
    Event.objects.filter(pk=ev2.pk).update(ends_at=timezone.now() - timedelta(minutes=1))
    assert services.advance_events()["completed"] == 1


def test_events_are_tenant_scoped(hall, world):
    ev = create_event(hall["mgr"], hall["room_a1"])
    from .conftest import assign
    b_admin = make_user("admin.b@example.test")
    assign(b_admin, world["org_b"], "org_admin")
    cb = client_for(b_admin)
    assert cb.get(f"/api/v1/events/{ev['id']}/").status_code == 404
    assert cb.post("/api/v1/events/", {"room": str(world["room_a1"].id), "title": "x",
                                        "starts_at": tomorrow_at(10, days=3).isoformat(),
                                        "ends_at": tomorrow_at(11, days=3).isoformat(), "capacity": 5},
                   format="json").status_code == 404
    # Drafts are not public.
    assert client_for(world["customer"]).get(f"/api/v1/public/events/{ev['id']}/").status_code == 404
