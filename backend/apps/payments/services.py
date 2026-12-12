"""Payment service. The client is never trusted: an order amount comes from the payable, and a
payment is only captured after a verified signature (checkout) or a verified webhook. Capture is
idempotent on the gateway order / payment ids, so a checkout callback and a webhook for the same
payment can arrive in either order, or twice.
"""

from __future__ import annotations

import json
import logging
from datetime import timedelta
from decimal import Decimal

from django.conf import settings
from django.db import IntegrityError, transaction
from django.utils import timezone

from apps.core.domain_events import emit

from . import payables
from .gateways import (GatewayError, GatewayUnavailable, gateway_for_payment, get_gateway, platform_gateway,
                       select_gateway)
from .models import Invoice, InvoiceSequence, Payment, PaymentWebhookLog, Refund

log = logging.getLogger(__name__)
Status = Payment.Status
PENDING_EXTENSION = timedelta(minutes=15)


class PaymentError(Exception):
    def __init__(self, message: str, code: str = "payment_error", status: int = 400):
        super().__init__(message)
        self.code = code
        self.status = status


def to_minor(amount: Decimal) -> int:
    return int((amount * 100).quantize(Decimal("1")))


def payments_for(kind: str, obj_id):
    return Payment.objects.filter(payable_type=kind, payable_id=obj_id)


# ── orders and checkout ──────────────────────────────────────────────────
@transaction.atomic
def create_order(user, kind: str, obj_id) -> tuple[Payment, dict]:
    adapter = payables.get(kind)
    obj = adapter.load(obj_id)
    if obj is None:
        raise PaymentError("Not found.", "not_found", 404)
    info = adapter.describe(obj)
    if info.user_id != user.id:
        raise PaymentError("Not found.", "not_found", 404)
    if not info.payable:
        raise PaymentError(info.reason or "This item cannot be paid for now.", "conflict", 409)
    if payments_for(kind, obj_id).filter(status__in=[Status.CAPTURED, Status.PARTIALLY_REFUNDED]).exists():
        raise PaymentError("This has already been paid.", "conflict", 409)
    try:
        gateway, account = select_gateway(info.organization_id)
    except GatewayUnavailable as exc:
        raise PaymentError(str(exc), "payments_unavailable", 409) from exc
    # Reuse an open order for the same amount (double click, page reload).
    payment = payments_for(kind, obj_id).filter(status=Status.PENDING, amount=info.amount,
                                                gateway=gateway.name, gateway_account=account).first()
    if payment is None:
        payment = Payment.objects.create(
            organization_id=info.organization_id, branch_id=info.branch_id, user_id=info.user_id,
            payable_type=kind, payable_id=obj_id, description=info.title[:255], amount=info.amount,
            currency=info.currency, gateway=gateway.name, gateway_account=account,
        )
        try:
            order = gateway.create_order(amount_minor=to_minor(info.amount), currency=info.currency,
                                         receipt=payment.reference, notes={"payment": payment.reference, "kind": kind})
        except GatewayError as exc:
            payment.status, payment.failure_reason = Status.FAILED, str(exc)[:255]
            payment.save(update_fields=["status", "failure_reason", "updated_at"])
            raise PaymentError(str(exc), "gateway_error", 502) from exc
        payment.gateway_order_id = order["id"]
        payment.status = Status.PENDING
        payment.save(update_fields=["gateway_order_id", "status", "updated_at"])
    adapter.on_pending(obj, payment)
    checkout = {
        "payment": str(payment.id), "reference": payment.reference, "gateway": gateway.name,
        "order_id": payment.gateway_order_id, "amount": to_minor(payment.amount), "currency": payment.currency,
        "name": settings.PLATFORM_NAME, "description": info.title,
        "prefill": {"name": user.full_name, "email": user.email, "contact": user.phone},
        **gateway.public_config(),
    }
    return payment, checkout


def verify_checkout(user, order_id: str, payment_id: str, signature: str) -> Payment:
    payment = Payment.objects.filter(gateway_order_id=order_id, user=user).first()
    if payment is None:
        raise PaymentError("Payment order not found.", "not_found", 404)
    if not gateway_for_payment(payment).verify_payment_signature(order_id, payment_id, signature):
        log.warning("Invalid payment signature for %s", payment.reference)
        raise PaymentError("The payment could not be verified. If money was taken it will be reconciled "
                           "automatically.", "invalid_signature", 400)
    return capture(payment, payment_id)


def capture(payment: Payment, gateway_payment_id: str | None, *, method: str = Payment.Method.ONLINE) -> Payment:
    """Mark captured and fulfil the payable. Idempotent. Refunds automatically if fulfilment fails."""
    with transaction.atomic():
        payment = Payment.objects.select_for_update().get(pk=payment.pk)
        if payment.status in (Status.CAPTURED, Status.PARTIALLY_REFUNDED, Status.REFUNDED):
            return payment
        payment.status = Status.CAPTURED
        payment.method = method
        payment.captured_at = timezone.now()
        if gateway_payment_id:
            payment.gateway_payment_id = gateway_payment_id
        payment.failure_reason = ""
        payment.save(update_fields=["status", "method", "captured_at", "gateway_payment_id", "failure_reason",
                                    "updated_at"])
        adapter = payables.get(payment.payable_type)
        obj = adapter.load(payment.payable_id)
        lost = None
        try:
            with transaction.atomic():
                adapter.on_captured(obj, payment)
        except payables.PayableLost as exc:
            lost = exc
        if lost is None:
            issue_invoice(payment, adapter.describe(obj))
            from apps.billing.services import on_payment_captured

            on_payment_captured(payment)  # the platform's share, when the space pays by share of revenue
            emit("payment.captured", payment=payment)
    if lost is not None:
        log.warning("Payable lost for %s: %s; refunding", payment.reference, lost)
        refund(payment, payment.amount, reason=f"Automatic refund: {lost}", actor=None)
        payment.refresh_from_db()
        payment.note = str(lost)[:255]
        payment.save(update_fields=["note", "updated_at"])
    return payment


def mark_failed(payment: Payment, reason: str) -> Payment:
    with transaction.atomic():
        payment = Payment.objects.select_for_update().get(pk=payment.pk)
        if payment.status not in (Status.CREATED, Status.PENDING):
            return payment
        payment.status, payment.failure_reason = Status.FAILED, reason[:255]
        payment.save(update_fields=["status", "failure_reason", "updated_at"])
        adapter = payables.get(payment.payable_type)
        obj = adapter.load(payment.payable_id)
        if obj is not None:
            adapter.on_failed(obj, payment)
    return payment


@transaction.atomic
def record_offline(staff, kind: str, obj_id, method: str, note: str = "") -> Payment:
    if method == Payment.Method.ONLINE:
        raise PaymentError("Choose how the customer paid at the desk.", "validation_error")
    adapter = payables.get(kind)
    obj = adapter.load(obj_id)
    if obj is None:
        raise PaymentError("Not found.", "not_found", 404)
    info = adapter.describe(obj)
    if not info.payable:
        raise PaymentError(info.reason or "This item cannot be paid for now.", "conflict", 409)
    if payments_for(kind, obj_id).filter(status__in=[Status.CAPTURED, Status.PARTIALLY_REFUNDED]).exists():
        raise PaymentError("This has already been paid.", "conflict", 409)
    # Close any open online order so a late gateway callback cannot charge twice.
    for open_payment in payments_for(kind, obj_id).filter(status__in=[Status.CREATED, Status.PENDING]):
        open_payment.status, open_payment.failure_reason = Status.FAILED, "Superseded by an offline payment"
        open_payment.save(update_fields=["status", "failure_reason", "updated_at"])
    payment = Payment.objects.create(
        organization_id=info.organization_id, branch_id=info.branch_id, user_id=info.user_id, payable_type=kind,
        payable_id=obj_id, description=info.title[:255], amount=info.amount, currency=info.currency,
        gateway="offline", method=method, verified_by=staff, note=note[:255],
    )
    return capture(payment, None, method=method)


# ── refunds ──────────────────────────────────────────────────────────────
def refund(payment: Payment, amount: Decimal, *, reason: str, actor) -> Refund:
    amount = Decimal(amount).quantize(Decimal("0.01"))
    with transaction.atomic():
        payment = Payment.objects.select_for_update().get(pk=payment.pk)
        if amount <= 0:
            raise PaymentError("The refund amount must be positive.", "validation_error")
        if amount > payment.refundable_amount:
            raise PaymentError(f"At most {payment.refundable_amount} can be refunded.", "validation_error")
        r = Refund.objects.create(payment=payment, amount=amount, reason=reason[:255],
                                  created_by=actor if getattr(actor, "is_authenticated", False) else None)
        if payment.gateway in ("razorpay", "simulated") and payment.gateway_payment_id:
            try:
                result = gateway_for_payment(payment).refund(payment.gateway_payment_id, to_minor(amount),
                                              {"refund": str(r.id), "reason": reason[:200]})
            except GatewayError as exc:
                r.status = Refund.Status.FAILED
                r.save(update_fields=["status", "updated_at"])
                raise PaymentError(str(exc), "gateway_error", 502) from exc
            r.gateway_refund_id = result.get("id")
            # Razorpay refunds are usually 'processed' immediately; otherwise a webhook finishes them.
            r.status = Refund.Status.PROCESSED if result.get("status") in ("processed", None) else Refund.Status.PENDING
        else:  # offline: cash handed back at the desk
            r.status = Refund.Status.PROCESSED
        if r.status == Refund.Status.PROCESSED:
            r.processed_at = timezone.now()
        r.save(update_fields=["gateway_refund_id", "status", "processed_at", "updated_at"])
        payment.refunded_amount += amount
        payment.status = Status.REFUNDED if payment.refunded_amount >= payment.amount else Status.PARTIALLY_REFUNDED
        payment.save(update_fields=["refunded_amount", "status", "updated_at"])
        from apps.billing.services import on_refund

        on_refund(payment, amount)
        adapter = payables.get(payment.payable_type)
        obj = adapter.load(payment.payable_id)
        if obj is not None:
            adapter.on_refunded(obj, payment)
    emit("payment.refunded", payment=payment, refund=r)
    return r


def refund_percent(kind: str, obj_id, percent: int, *, reason: str, actor) -> list[Refund]:
    """Refund `percent` of every captured payment for a payable (used on cancellation)."""
    out = []
    if percent <= 0:
        return out
    for p in payments_for(kind, obj_id).filter(status__in=[Status.CAPTURED, Status.PARTIALLY_REFUNDED]):
        amount = min(p.refundable_amount, (p.amount * Decimal(percent) / 100).quantize(Decimal("0.01")))
        if amount > 0:
            out.append(refund(p, amount, reason=reason, actor=actor))
    return out


# ── invoices ─────────────────────────────────────────────────────────────
def next_invoice_number(organization_id, issued_at) -> str:
    seq, _ = InvoiceSequence.objects.select_for_update().get_or_create(organization_id=organization_id,
                                                                        year=issued_at.year)
    seq.last_number += 1
    seq.save(update_fields=["last_number"])
    return f"INV-{issued_at.year}-{seq.last_number:06d}"


def issue_invoice(payment: Payment, info: payables.PayableInfo) -> Invoice:
    existing = Invoice.objects.filter(payment=payment).first()
    if existing:
        return existing
    from apps.branches.models import Branch

    branch = Branch.objects.select_related("organization").get(pk=payment.branch_id)
    org = branch.organization
    now = timezone.now()
    lines = info.lines or [{"description": info.title, "quantity": 1, "unit_price": str(payment.amount),
                            "amount": str(payment.amount), "tax": "0.00"}]
    return Invoice.objects.create(
        payment=payment, organization=org, number=next_invoice_number(org.id, now), issued_at=now,
        seller={"name": org.legal_name or org.name, "tax_id": org.tax_id, "email": org.email or branch.email,
                "phone": branch.phone or org.phone, "branch": branch.name,
                "address": ", ".join(x for x in [branch.address_line1, branch.address_line2, branch.city,
                                                 branch.state, branch.postal_code] if x)},
        billed_to={"name": payment.user.full_name, "email": payment.user.email, "phone": payment.user.phone},
        lines=lines, subtotal=info.subtotal or payment.amount, discount=info.discount, tax=info.tax,
        total=payment.amount, currency=payment.currency,
    )


# ── webhooks and reconciliation ──────────────────────────────────────────
def handle_webhook(body: bytes, signature: str, event_id: str, organization=None) -> tuple[int, str]:
    """Organization webhooks (`/webhooks/razorpay/<org>/`) are verified with that organization's secret."""
    try:
        gateway = get_gateway(organization.id) if organization is not None else platform_gateway()
    except Exception:  # noqa: BLE001 - not configured
        return 404, "payments not configured"
    valid = gateway.verify_webhook_signature(body, signature or "")
    try:
        payload = json.loads(body.decode() or "{}")
    except (ValueError, UnicodeDecodeError):
        payload = {}
    event_type = str(payload.get("event", ""))[:64]
    event_id = (event_id or payload.get("id") or "")[:80]
    if not event_id:
        return 400, "missing event id"
    try:
        with transaction.atomic():
            entry = PaymentWebhookLog.objects.create(gateway=gateway.name, event_id=event_id, event_type=event_type,
                                                     payload=payload, signature_valid=valid)
    except IntegrityError:
        return 200, "duplicate"  # already received: idempotent
    if not valid:
        entry.error = "invalid signature"
        entry.save(update_fields=["error"])
        return 400, "invalid signature"
    try:
        entity = (payload.get("payload") or {}).get("payment", {}).get("entity", {})
        order_id = entity.get("order_id")
        payment = Payment.objects.filter(gateway_order_id=order_id).first() if order_id else None
        if payment is not None and organization is not None and payment.organization_id != organization.id:
            payment = None  # another organization's order: ignore
        if event_type in ("payment.captured", "order.paid") and payment:
            capture(payment, entity.get("id"))
        elif event_type == "payment.failed" and payment:
            mark_failed(payment, entity.get("error_description") or "Payment failed at the gateway")
        elif event_type.startswith("refund."):
            refund_entity = (payload.get("payload") or {}).get("refund", {}).get("entity", {})
            r = Refund.objects.filter(gateway_refund_id=refund_entity.get("id")).first()
            if r and event_type == "refund.processed" and r.status != Refund.Status.PROCESSED:
                r.status, r.processed_at = Refund.Status.PROCESSED, timezone.now()
                r.save(update_fields=["status", "processed_at", "updated_at"])
            elif r and event_type == "refund.failed":
                r.status = Refund.Status.FAILED
                r.save(update_fields=["status", "updated_at"])
            payment = r.payment if r else None
        entry.processed = True
        entry.payment = payment
        entry.save(update_fields=["processed", "payment"])
    except Exception as exc:  # noqa: BLE001 - logged; the gateway will retry
        log.exception("webhook processing failed")
        entry.error = str(exc)[:255]
        entry.save(update_fields=["error"])
        return 500, "processing error"
    return 200, "ok"


def reconcile_pending(now=None) -> dict:
    """Ask the gateway about stale pending orders: capture paid ones, fail abandoned ones."""
    now = now or timezone.now()
    stats = {"captured": 0, "failed": 0}
    stale = Payment.objects.filter(status=Status.PENDING, gateway__in=["razorpay", "simulated"],
                                   created_at__lte=now - timedelta(minutes=5))
    for p in stale:
        try:
            gateway = gateway_for_payment(p)
            items = gateway.fetch_order_payments(p.gateway_order_id) if p.gateway_order_id else []
        except Exception:  # noqa: BLE001 - gateway unreachable or no longer configured: retry later
            continue
        paid = next((i for i in items if i.get("status") == "captured"), None)
        if paid:
            capture(p, paid.get("id"))
            stats["captured"] += 1
        elif p.created_at <= now - timedelta(minutes=60):
            mark_failed(p, "No payment received")
            stats["failed"] += 1
    return stats
