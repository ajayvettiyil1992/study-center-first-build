"""Milestone 10: reports, CSV export, consolidated branch view and overview (WF11, WF12)."""

import csv
import io
from datetime import timedelta
from decimal import Decimal

import pytest
from django.utils import timezone

from apps.payments.models import Payment

from .conftest import client_for
from .test_bookings import book, tomorrow_at
from .test_payments import pay

pytestmark = pytest.mark.django_db


def window(days_ahead=3):
    today = timezone.now().date()
    return {"from": (today - timedelta(days=1)).isoformat(), "to": (today + timedelta(days=days_ahead)).isoformat()}


def test_revenue_bookings_and_occupancy(shop):
    c = client_for(shop["customer"])
    b = book(c, [shop["seats"]["A01"]], tomorrow_at(10), quantity=2).data
    pay(c, b["id"])
    b2 = book(c, [shop["seats"]["A02"]], tomorrow_at(14), quantity=1).data
    pay(c, b2["id"])
    mgr = client_for(shop["manager_a1"])
    p = Payment.objects.get(payable_id=b2["id"])
    assert mgr.post(f"/api/v1/payments/{p.id}/refund/", {"amount": "9.00", "reason": "x"},
                    format="json").status_code == 201

    admin = client_for(shop["org_admin_a"])
    rev = admin.get("/api/v1/reports/revenue/", window()).data
    assert rev["totals"] == {"gross": "177.00", "refunds": "9.00", "net": "168.00", "payments": 2}
    assert rev["by_type"][0]["type"] == "booking"

    bk = admin.get("/api/v1/reports/bookings/", window()).data
    assert bk["totals"]["bookings"] == 2 and bk["totals"]["by_status"] == {"confirmed": 2}

    occ = admin.get("/api/v1/reports/occupancy/", {**window(), "branch": str(shop["branch_a1"].id)}).data
    # 6 seats × 24 h × 5 days available; 3 seat-hours used.
    assert occ["totals"]["seats"] == 6 and occ["totals"]["seat_hours_used"] == 3.0
    assert occ["totals"]["seat_hours_available"] == 6 * 24 * 5
    assert occ["popular_seats"][0] == {"seat": str(shop["seats"]["A01"].id), "seat_number": "A01", "room": "101",
                                       "hours": 2.0}

    summary = admin.get("/api/v1/reports/branches/", window()).data["rows"]
    assert {r["name"]: r["bookings"] for r in summary} == {"A Branch 1": 2, "A Branch 2": 0}


def test_csv_export(shop):
    c = client_for(shop["customer"])
    pay(c, book(c, [shop["seats"]["A01"]], tomorrow_at(10)).data["id"])
    r = client_for(shop["org_admin_a"]).get("/api/v1/reports/revenue/", {**window(), "format": "csv"})
    assert r.status_code == 200 and r["Content-Type"].startswith("text/csv")
    assert "attachment" in r["Content-Disposition"]
    rows = list(csv.DictReader(io.StringIO(r.content.decode())))
    assert rows[0].keys() == {"date", "gross", "refunds", "net"}
    assert sum(Decimal(x["gross"]) for x in rows) == Decimal("118.00")


def test_reports_are_scoped(shop, world):
    c = client_for(shop["customer"])
    pay(c, book(c, [shop["seats"]["A01"]], tomorrow_at(10)).data["id"])
    assert client_for(world["reception_a1"]).get("/api/v1/reports/revenue/").status_code == 403
    assert client_for(world["customer"]).get("/api/v1/reports/revenue/").status_code == 403
    from .conftest import assign, make_user
    b_admin = make_user("admin.b@example.test")
    assign(b_admin, world["org_b"], "org_admin")
    rev = client_for(b_admin).get("/api/v1/reports/revenue/", window()).data
    assert rev["totals"]["gross"] == "0.00"
    assert client_for(b_admin).get("/api/v1/reports/revenue/", {"branch": str(world["branch_a1"].id)}
                                   ).status_code == 404
    assert client_for(world["org_admin_a"]).get("/api/v1/reports/nope/").status_code == 404
    bad = client_for(world["org_admin_a"]).get("/api/v1/reports/revenue/", {"from": "2026-01-10", "to": "2025-01-01"})
    assert bad.status_code == 400


def test_overview_reports_live_figures(shop):
    c = client_for(shop["customer"])
    pay(c, book(c, [shop["seats"]["A01"]], tomorrow_at(10)).data["id"])
    data = client_for(shop["org_admin_a"]).get("/api/v1/admin/overview/").data
    assert data["revenue"] == "118.00" and data["monthly_bookings"] == 1 and data["pending_payments"] == 0
    assert data["occupied_seats"] == 0 and data["active_memberships"] == 0
    # Receptionists hold payments.view for their branch, so they see the same revenue figure.
    rec = client_for(shop["reception_a1"]).get("/api/v1/admin/overview/").data
    assert rec["revenue"] == "118.00"
