from django.utils import timezone

from apps.payments import payables
from apps.payments.services import PENDING_EXTENSION, refund_percent

from . import services
from .models import EventRegistration

KIND = "event_registration"


def _load(obj_id):
    return EventRegistration.objects.select_related("event__branch", "user").filter(pk=obj_id).first()


def _describe(r: EventRegistration) -> payables.PayableInfo:
    payable, reason = True, ""
    if r.status != EventRegistration.Status.PENDING_PAYMENT:
        payable, reason = False, f"This registration is {r.get_status_display().lower()}."
    elif r.hold_expires_at and r.hold_expires_at <= timezone.now():
        payable, reason = False, "The reservation expired. Please register again."
    e = r.event
    seat = f", seat {r.seat_number}" if r.seat_number else ""
    return payables.PayableInfo(
        organization_id=e.organization_id, branch_id=e.branch_id, user_id=r.user_id, amount=r.total,
        currency=r.currency, title=f"{e.title} ({r.reference}){seat}", payable=payable, reason=reason,
        lines=[{"description": f"{e.title}{seat} · {e.starts_at:%d %b %Y %H:%M} UTC", "quantity": 1,
                "unit_price": str(r.amount), "amount": str(r.amount), "tax": str(r.tax)}],
        subtotal=r.amount, tax=r.tax,
    )


def _on_pending(r: EventRegistration, payment) -> None:
    until = max(r.hold_expires_at or timezone.now(), timezone.now() + PENDING_EXTENSION)
    EventRegistration.objects.filter(pk=r.pk, status=EventRegistration.Status.PENDING_PAYMENT).update(
        hold_expires_at=until)


def _on_captured(r: EventRegistration, payment) -> None:
    try:
        services.confirm_registration(r)
    except services.EventError as exc:
        raise payables.PayableLost(str(exc)) from exc


def _noop(r, payment) -> None:
    return None


def _refund_on_cancel(reg, percent, actor, reason) -> None:
    refund_percent(KIND, reg.id, percent, reason=reason or f"Registration {reg.reference} cancelled", actor=actor)


def register() -> None:
    payables.register(payables.PayableAdapter(KIND, _load, _describe, _on_pending, _on_captured, _noop, _noop))
    services.on_registration_cancelled(_refund_on_cancel)
