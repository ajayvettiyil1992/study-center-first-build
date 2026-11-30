"""Milestone 5: payments (WF4 complete), webhooks, refunds, invoices."""

import json
from datetime import timedelta
from decimal import Decimal

import pytest
from django.utils import timezone

from apps.availability.models import SeatAllocation
from apps.bookings.models import Booking
from apps.payments import services
from apps.payments.gateways import get_gateway
from apps.payments.models import Invoice, Payment, PaymentWebhookLog, Refund

from .conftest import client_for, make_user
from .test_bookings import book, tomorrow_at

pytestmark = pytest.mark.django_db


def order(c, booking_id):
    r = c.post("/api/v1/payments/orders/", {"kind": "booking", "id": booking_id}, format="json")
    assert r.status_code == 201, r.content
    return r.data


def pay(c, booking_id):
    checkout = order(c, booking_id)
    sim = c.post("/api/v1/payments/simulate/", {"order_id": checkout["order_id"]}, format="json").data
    return checkout, c.post("/api/v1/payments/verify/", sim, format="json")


def webhook(api, event, payload, event_id, signature=None):
    body = json.dumps({"event": event, "payload": payload}).encode()
    sig = signature if signature is not None else get_gateway().sign_webhook(body)
    return api.post("/api/v1/payments/webhooks/razorpay/", body, content_type="application/json",
                    HTTP_X_RAZORPAY_SIGNATURE=sig, HTTP_X_RAZORPAY_EVENT_ID=event_id)


def test_wf4_book_pay_confirm_and_invoice(shop):
    c = client_for(shop["customer"])
    b = book(c, [shop["seats"]["A01"]], tomorrow_at(10)).data
    checkout, r = pay(c, b["id"])
    assert checkout["amount"] == 11800 and checkout["currency"] == "INR"  # minor units, server-computed
    assert r.status_code == 200, r.content
    assert r.data["status"] == "captured" and r.data["invoice"]["number"].startswith("INV-")
    booking = Booking.objects.get(pk=b["id"])
    assert booking.status == "confirmed" and booking.payment_status == "paid"
    assert SeatAllocation.objects.get(source_id=booking.id).kind == "booking"
    pdf = c.get(f"/api/v1/invoices/{r.data['invoice']['id']}/pdf/")
    assert pdf.status_code == 200 and pdf.content.startswith(b"%PDF")
    # Another user cannot read the invoice or pay someone else's booking.
    eve = client_for(make_user("eve@example.test"))
    assert eve.get(f"/api/v1/invoices/{r.data['invoice']['id']}/pdf/").status_code == 404
    assert eve.post("/api/v1/payments/orders/", {"kind": "booking", "id": b["id"]}, format="json").status_code == 404
    assert c.get("/api/v1/my/payments/").data["count"] == 1


def test_tampered_signature_is_rejected(shop):
    c = client_for(shop["customer"])
    b = book(c, [shop["seats"]["A01"]], tomorrow_at(10)).data
    checkout = order(c, b["id"])
    r = c.post("/api/v1/payments/verify/", {"order_id": checkout["order_id"], "payment_id": "pay_fake",
                                            "signature": "0" * 64}, format="json")
    assert r.status_code == 400 and r.data["error"]["code"] == "invalid_signature"
    assert Booking.objects.get(pk=b["id"]).status == "pending_payment"


def test_order_extends_the_hold_and_is_reused(shop):
    c = client_for(shop["customer"])
    b = book(c, [shop["seats"]["A01"]], tomorrow_at(10)).data
    first, second = order(c, b["id"]), order(c, b["id"])
    assert first["order_id"] == second["order_id"]
    hold = SeatAllocation.objects.get(source_id=b["id"])
    assert hold.expires_at >= timezone.now() + timedelta(minutes=14)


def test_webhook_captures_once_even_with_duplicates_and_checkout(shop, api):
    c = client_for(shop["customer"])
    b = book(c, [shop["seats"]["A01"]], tomorrow_at(10)).data
    checkout = order(c, b["id"])
    payload = {"payment": {"entity": {"id": "pay_wh_1", "order_id": checkout["order_id"], "status": "captured"}}}
    assert webhook(api, "payment.captured", payload, "evt_1").status_code == 200
    assert webhook(api, "payment.captured", payload, "evt_1").data["status"] == "duplicate"
    assert webhook(api, "payment.captured", payload, "evt_2").status_code == 200  # same payment, new event id
    sig = get_gateway().sign(checkout["order_id"], "pay_wh_1")
    r = c.post("/api/v1/payments/verify/", {"order_id": checkout["order_id"], "payment_id": "pay_wh_1",
                                            "signature": sig}, format="json")
    assert r.status_code == 200
    assert Payment.objects.filter(status="captured").count() == 1 and Invoice.objects.count() == 1
    assert Booking.objects.get(pk=b["id"]).status == "confirmed"
    bad = webhook(api, "payment.captured", payload, "evt_3", signature="nope")
    assert bad.status_code == 400 and not PaymentWebhookLog.objects.get(event_id="evt_3").processed


def test_payment_after_lost_hold_is_refunded_automatically(shop):
    alice, bob = client_for(shop["customer"]), client_for(make_user("bob@example.test"))
    a01 = shop["seats"]["A01"]
    b = book(alice, [a01], tomorrow_at(10)).data
    checkout = order(alice, b["id"])
    # The hold lapses and Bob takes the seat before Alice's payment arrives.
    SeatAllocation.objects.filter(source_id=b["id"]).update(expires_at=timezone.now() - timedelta(seconds=1))
    Booking.objects.filter(pk=b["id"]).update(hold_expires_at=timezone.now() - timedelta(seconds=1))
    assert book(bob, [a01], tomorrow_at(10)).status_code == 201
    sim = alice.post("/api/v1/payments/simulate/", {"order_id": checkout["order_id"]}, format="json").data
    r = alice.post("/api/v1/payments/verify/", sim, format="json")
    assert r.status_code == 200
    assert r.data["status"] == "refunded" and r.data["refunds"][0]["amount"] == "118.00"
    assert Booking.objects.get(pk=b["id"]).status != "confirmed"


def test_cancelling_a_paid_booking_refunds_by_policy(shop):
    c = client_for(shop["customer"])
    b = book(c, [shop["seats"]["A01"]], tomorrow_at(10, days=5)).data
    pay(c, b["id"])
    r = c.post(f"/api/v1/my/bookings/{b['id']}/cancel/", {"reason": "sick"}, format="json")
    assert r.status_code == 200 and r.data["refund_percent"] == 100
    assert Refund.objects.get().amount == Decimal("118.00")
    assert Booking.objects.get(pk=b["id"]).payment_status == "refunded"


def test_offline_payment_and_refund_permissions(shop, world):
    rec = client_for(world["reception_a1"])
    r = rec.post("/api/v1/bookings/", {"seats": [str(shop["seats"]["A01"].id)], "start": tomorrow_at(10).isoformat(),
                                       "duration_unit": "hour", "quantity": 1, "customer": str(world["customer"].id)},
                 format="json")
    booking_id = r.data["id"]
    p = rec.post("/api/v1/payments/offline/", {"kind": "booking", "id": booking_id, "method": "cash"}, format="json")
    assert p.status_code == 201, p.content
    assert p.data["status"] == "captured" and p.data["verified_by_email"] == world["reception_a1"].email
    assert Booking.objects.get(pk=booking_id).status == "confirmed"
    again = rec.post("/api/v1/payments/offline/", {"kind": "booking", "id": booking_id, "method": "cash"},
                     format="json")
    assert again.status_code == 409
    # Receptionists cannot refund; branch managers can, but not above the amount.
    assert rec.post(f"/api/v1/payments/{p.data['id']}/refund/", {"amount": "10", "reason": "x"},
                    format="json").status_code == 403
    mgr = client_for(world["manager_a1"])
    assert mgr.post(f"/api/v1/payments/{p.data['id']}/refund/", {"amount": "500", "reason": "x"},
                    format="json").status_code == 400
    ok = mgr.post(f"/api/v1/payments/{p.data['id']}/refund/", {"amount": "18.00", "reason": "goodwill"},
                  format="json")
    assert ok.status_code == 201
    assert Payment.objects.get(pk=p.data["id"]).status == "partially_refunded"
    # Staff of other tenants see nothing.
    from .conftest import assign
    other = make_user("admin.b@example.test")
    assign(other, world["org_b"], "org_admin")
    assert client_for(other).get(f"/api/v1/payments/{p.data['id']}/").status_code == 404
    assert client_for(other).post("/api/v1/payments/offline/", {"kind": "booking", "id": booking_id,
                                                                "method": "cash"}, format="json").status_code == 404


def test_reconciliation_fails_abandoned_orders(shop):
    c = client_for(shop["customer"])
    b = book(c, [shop["seats"]["A01"]], tomorrow_at(10)).data
    order(c, b["id"])
    Payment.objects.update(created_at=timezone.now() - timedelta(hours=2))
    assert services.reconcile_pending() == {"captured": 0, "failed": 1}
    assert Payment.objects.get().status == "failed"
