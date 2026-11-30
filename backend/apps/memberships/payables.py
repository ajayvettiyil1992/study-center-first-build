from django.db import transaction
from django.utils import timezone

from apps.availability import services as availability
from apps.payments import payables
from apps.payments.services import PENDING_EXTENSION

from . import services
from .models import Membership

KIND = "membership"


def _load(obj_id):
    return Membership.objects.select_related("plan", "branch", "user", "assigned_seat").filter(pk=obj_id).first()


def _describe(m: Membership) -> payables.PayableInfo:
    payable, reason = True, ""
    if m.status != Membership.Status.PENDING_PAYMENT:
        payable, reason = False, f"This membership is {m.get_status_display().lower()}."
    elif m.hold_expires_at and m.hold_expires_at <= timezone.now():
        payable, reason = False, "The reservation expired. Please start again."
    seat = f", seat {m.assigned_seat.seat_number}" if m.assigned_seat_id else ""
    title = f"Membership {m.reference} · {m.plan.name}{seat}"
    return payables.PayableInfo(
        organization_id=m.organization_id, branch_id=m.branch_id, user_id=m.user_id, amount=m.total,
        currency=m.currency, title=title, payable=payable, reason=reason,
        lines=[{"description": f"{m.plan.name}{seat} · {m.starts_at:%d %b %Y} – {m.ends_at:%d %b %Y}",
                "quantity": 1, "unit_price": str(m.amount), "amount": str(m.amount), "tax": str(m.tax)}],
        subtotal=m.amount, tax=m.tax,
    )


def _on_pending(m: Membership, payment) -> None:
    until = max(m.hold_expires_at or timezone.now(), timezone.now() + PENDING_EXTENSION)
    with transaction.atomic():
        if m.allocation_id:
            availability.extend_holds([m.allocation], until)
        Membership.objects.filter(pk=m.pk, status=Membership.Status.PENDING_PAYMENT).update(hold_expires_at=until)


def _on_captured(m: Membership, payment) -> None:
    try:
        services.activate(m, note=f"Paid ({payment.reference})")
    except services.MembershipError as exc:
        raise payables.PayableLost(str(exc)) from exc


def _noop(m, payment) -> None:
    return None


def register() -> None:
    payables.register(payables.PayableAdapter(KIND, _load, _describe, _on_pending, _on_captured, _noop, _noop))
