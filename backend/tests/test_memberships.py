"""Milestone 6: memberships (WF6)."""

from datetime import timedelta
from decimal import Decimal

import pytest
from django.utils import timezone

from apps.availability.models import SeatAllocation
from apps.memberships import services
from apps.memberships.models import Membership, MembershipPlan

from .conftest import client_for, make_user
from .test_bookings import book, tomorrow_at
from .test_payments import pay

pytestmark = pytest.mark.django_db


@pytest.fixture
def plans(shop):
    org, branch = shop["org_a"], shop["branch_a1"]
    shop["flex"] = MembershipPlan.objects.create(organization=org, name="Flexi month", price=Decimal("1000"),
                                                 hours_quota=3, daily_hours_limit=2, max_pause_days=10)
    shop["fixed"] = MembershipPlan.objects.create(organization=org, branch=branch, name="Reserved seat",
                                                  seat_mode="assigned", price=Decimal("2000"),
                                                  tax_percent=Decimal("18"))
    return shop


def buy(c, plan, branch, days=0, seat=None):
    start = tomorrow_at(0, days=days).date().isoformat()  # branch-local (IST) date
    body = {"plan": str(plan.id), "branch": str(branch.id), "start_date": start}
    if seat:
        body["seat"] = str(seat.id)
    return c.post("/api/v1/my/memberships/", body, format="json")


def pay_membership(c, membership_id):
    checkout = c.post("/api/v1/payments/orders/", {"kind": "membership", "id": membership_id}, format="json").data
    sim = c.post("/api/v1/payments/simulate/", {"order_id": checkout["order_id"]}, format="json").data
    return c.post("/api/v1/payments/verify/", sim, format="json")


def test_public_plans_are_listed_per_branch(plans):
    from rest_framework.test import APIClient

    r = APIClient().get("/api/v1/public/membership-plans/", {"branch": str(plans["branch_a1"].id)})
    assert {p["name"] for p in r.data} == {"Flexi month", "Reserved seat"}
    r = APIClient().get("/api/v1/public/membership-plans/", {"branch": str(plans["branch_a2"].id)})
    assert [p["name"] for p in r.data] == ["Flexi month"]


def test_flexible_membership_covers_hourly_bookings_within_limits(plans):
    c = client_for(plans["customer"])
    r = buy(c, plans["flex"], plans["branch_a1"])
    assert r.status_code == 201, r.content
    assert r.data["status"] == "pending_payment" and r.data["total"] == "1000.00"
    assert pay_membership(c, r.data["id"]).data["status"] == "captured"
    assert Membership.objects.get(pk=r.data["id"]).status == "active"

    seats = plans["seats"]
    covered = book(c, [seats["A01"]], tomorrow_at(10), quantity=2)
    assert covered.status_code == 201
    assert covered.data["total"] == "0.00" and covered.data["status"] == "confirmed"
    assert covered.data["items"][0]["covered_by"]["kind"] == "membership"
    # Daily limit (2 h) used up → the next hour on the same day is charged.
    same_day = book(c, [seats["A02"]], tomorrow_at(14), quantity=1)
    assert same_day.data["total"] == "59.00"
    # Another day: one more covered hour (quota 3), then quota exhausted.
    assert book(c, [seats["A01"]], tomorrow_at(10, days=2), quantity=1).data["total"] == "0.00"
    assert book(c, [seats["A01"]], tomorrow_at(12, days=2), quantity=1).data["total"] == "59.00"
    detail = c.get(f"/api/v1/my/memberships/{r.data['id']}/").data
    assert detail["usage"]["hours_used"] == 3 and len(detail["history"]) == 2


def test_assigned_seat_membership_reserves_the_seat(plans):
    c = client_for(plans["customer"])
    p01 = plans["seats"]["P01"]
    r = buy(c, plans["fixed"], plans["branch_a1"], seat=p01)
    assert r.status_code == 201, r.content
    assert r.data["seat_number"] == "P01" and r.data["total"] == "2360.00"
    assert pay_membership(c, r.data["id"]).status_code == 200
    m = Membership.objects.get(pk=r.data["id"])
    assert m.status == "active" and m.allocation.kind == SeatAllocation.Kind.MEMBERSHIP
    # Nobody can book the seat during the membership, not even the member (it is already theirs).
    other = client_for(make_user("bob@example.test"))
    assert book(other, [p01], tomorrow_at(10, days=3)).status_code == 409
    # A second assigned membership on the same seat is refused.
    assert buy(other, plans["fixed"], plans["branch_a1"], seat=p01).status_code == 409


def test_pause_resume_extend_and_renew(plans):
    c = client_for(plans["customer"])
    r = buy(c, plans["fixed"], plans["branch_a1"], seat=plans["seats"]["P02"])
    pay_membership(c, r.data["id"])
    m = Membership.objects.get(pk=r.data["id"])
    end = m.ends_at

    # This plan does not allow pausing; flexible one does (tested via the service directly).
    assert c.post(f"/api/v1/my/memberships/{m.id}/pause/", {}, format="json").status_code == 409
    mgr = client_for(plans["manager_a1"])
    ext = mgr.post(f"/api/v1/memberships/{m.id}/extend/", {"days": 3, "reason": "AC outage"}, format="json")
    assert ext.status_code == 200, ext.content
    m.refresh_from_db()
    assert m.ends_at == end + timedelta(days=3) and m.allocation.end == m.ends_at

    renewal = c.post(f"/api/v1/my/memberships/{m.id}/renew/", {}, format="json")
    assert renewal.status_code == 201, renewal.content
    assert renewal.data["starts_at"].startswith(m.ends_at.astimezone(timezone.get_current_timezone()).date()
                                                .isoformat()[:4])
    assert renewal.data["seat_number"] == "P02" and renewal.data["status"] == "pending_payment"
    assert c.post(f"/api/v1/my/memberships/{m.id}/renew/", {}, format="json").status_code == 409


def test_pausing_adds_the_paused_days(plans):
    c = client_for(plans["customer"])
    r = buy(c, plans["flex"], plans["branch_a1"])
    pay_membership(c, r.data["id"])
    m = Membership.objects.get(pk=r.data["id"])
    end = m.ends_at
    assert c.post(f"/api/v1/my/memberships/{m.id}/pause/", {}, format="json").data["status"] == "paused"
    # Paused memberships do not cover bookings.
    assert book(c, [plans["seats"]["A01"]], tomorrow_at(10), quantity=1).data["total"] == "59.00"
    Membership.objects.filter(pk=m.pk).update(paused_at=timezone.now() - timedelta(days=4, hours=2))
    resumed = c.post(f"/api/v1/my/memberships/{m.id}/resume/", {}, format="json")
    assert resumed.data["status"] == "active" and resumed.data["paused_days_used"] == 5
    m.refresh_from_db()
    assert m.ends_at == end + timedelta(days=5)


def test_expiry_and_lapsed_reservations(plans):
    c = client_for(plans["customer"])
    active = buy(c, plans["flex"], plans["branch_a1"]).data
    pay_membership(c, active["id"])
    pending = buy(c, plans["fixed"], plans["branch_a1"], seat=plans["seats"]["P01"]).data
    Membership.objects.filter(pk=active["id"]).update(ends_at=timezone.now() - timedelta(minutes=1),
                                                      starts_at=timezone.now() - timedelta(days=30))
    Membership.objects.filter(pk=pending["id"]).update(hold_expires_at=timezone.now() - timedelta(minutes=1))
    assert services.expire_due() == {"expired": 1, "lapsed": 1}
    assert not SeatAllocation.objects.filter(source_id=pending["id"], is_active=True).exists()


def test_staff_sell_memberships_within_scope(plans, world):
    rec = client_for(world["reception_a1"])
    body = {"plan": str(plans["flex"].id), "branch": str(world["branch_a1"].id),
            "start_date": tomorrow_at(0, days=0).date().isoformat(), "customer": str(world["customer"].id)}
    r = rec.post("/api/v1/memberships/", body, format="json")
    assert r.status_code == 201, r.content
    p = rec.post("/api/v1/payments/offline/", {"kind": "membership", "id": r.data["id"], "method": "upi"},
                 format="json")
    assert p.status_code == 201 and Membership.objects.get(pk=r.data["id"]).status == "active"
    # Receptionist of branch A1 cannot sell at A2, and org B staff cannot see the membership.
    assert rec.post("/api/v1/memberships/", {**body, "branch": str(world["branch_a2"].id)},
                    format="json").status_code == 404
    from .conftest import assign
    b_admin = make_user("admin.b@example.test")
    assign(b_admin, world["org_b"], "org_admin")
    assert client_for(b_admin).get(f"/api/v1/memberships/{r.data['id']}/").status_code == 404
    assert world["customer"].email in [x["email"] for x in rec.get("/api/v1/customers/").data["results"]]


def test_wf4_membership_payment_also_works_for_bookings_helper(plans):
    """Sanity: the generic pay() helper from the payments tests works for booking payables."""
    c = client_for(plans["customer"])
    b = book(c, [plans["seats"]["A03"]], tomorrow_at(16), quantity=1).data
    _, r = pay(c, b["id"])
    assert r.data["status"] == "captured"
