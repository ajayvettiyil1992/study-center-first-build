"""Connects bookings to the payments module (payments never imports bookings)."""

import zoneinfo

from django.db import transaction
from django.utils import timezone

from apps.availability import services as availability
from apps.payments import payables
from apps.payments.services import PENDING_EXTENSION, refund_percent

from . import services
from .models import Booking

KIND = "booking"


def _load(obj_id):
    return Booking.objects.select_related("branch", "user").filter(pk=obj_id).first()


def _describe(b: Booking) -> payables.PayableInfo:
    now = timezone.now()
    payable, reason = True, ""
    if b.status != Booking.Status.PENDING_PAYMENT:
        payable, reason = False, f"This booking is {b.get_status_display().lower()}."
    elif b.total <= 0:
        payable, reason = False, "Nothing to pay."
    elif b.hold_expires_at and b.hold_expires_at <= now:
        payable, reason = False, "The seat hold expired. Please book again."
    tz = zoneinfo.ZoneInfo(b.branch.timezone)
    lines = []
    for item in b.items.select_related("seat", "room"):
        s, e = item.starts_at.astimezone(tz), item.ends_at.astimezone(tz)
        when = f"{s:%d %b %Y %H:%M}–{e:%H:%M}" if s.date() == e.date() else f"{s:%d %b %Y} – {e:%d %b %Y}"
        label = f"Seat {item.seat.seat_number}, room {item.room.number} · {when}"
        if item.covered_by:
            label += f" (covered: {item.covered_by.get('label', 'membership')})"
        lines.append({"description": label, "quantity": item.units, "unit_price": str(item.unit_price),
                      "amount": str(item.amount - item.discount), "tax": str(item.tax)})
    return payables.PayableInfo(
        organization_id=b.organization_id, branch_id=b.branch_id, user_id=b.user_id, amount=b.total,
        currency=b.currency, title=f"Booking {b.reference} · {b.branch.name}", payable=payable, reason=reason,
        lines=lines, subtotal=b.subtotal, discount=b.discount_total, tax=b.tax_total,
    )


def _on_pending(b: Booking, payment) -> None:
    """Keep the seats while the customer is in the gateway's checkout."""
    until = max(b.hold_expires_at or timezone.now(), timezone.now() + PENDING_EXTENSION)
    with transaction.atomic():
        allocations = [i.allocation for i in b.items.select_related("allocation") if i.allocation_id]
        availability.extend_holds(allocations, until)
        Booking.objects.filter(pk=b.pk, status=Booking.Status.PENDING_PAYMENT).update(hold_expires_at=until)


def _on_captured(b: Booking, payment) -> None:
    try:
        services.confirm_booking(b, note=f"Paid ({payment.reference})")
    except services.HoldLost as exc:
        raise payables.PayableLost(str(exc)) from exc
    except services.BookingStateError as exc:
        raise payables.PayableLost(str(exc)) from exc


def _on_failed(b: Booking, payment) -> None:
    return None  # the hold simply expires; the customer may retry until then


def _on_refunded(b: Booking, payment) -> None:
    status = (Booking.PaymentStatus.REFUNDED if payment.refunded_amount >= payment.amount
              else Booking.PaymentStatus.PARTIALLY_REFUNDED)
    Booking.objects.filter(pk=b.pk).update(payment_status=status)


def _refund_on_cancel(booking: Booking, percent: int, actor) -> None:
    refund_percent(KIND, booking.id, percent, reason=f"Booking {booking.reference} cancelled", actor=actor)


def register() -> None:
    payables.register(payables.PayableAdapter(KIND, _load, _describe, _on_pending, _on_captured, _on_failed,
                                              _on_refunded))
    services.on_cancelled(_refund_on_cancel)
