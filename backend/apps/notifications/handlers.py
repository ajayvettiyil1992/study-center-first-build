"""Domain events → notifications, and the periodic reminder sweep."""

from datetime import timedelta

from django.utils import timezone

from apps.core.domain_events import subscribe

from .services import already_sent, local, notify


def _booking_ctx(b):
    seats = ", ".join(sorted({i.seat.seat_number for i in b.items.select_related("seat")}))
    return {"reference": b.reference, "branch": b.branch.name, "seats": seats, "total": str(b.total),
            "currency": b.currency, "start": local(b.starts_at, b.branch.timezone),
            "end": local(b.ends_at, b.branch.timezone)}


def booking_confirmed(booking, **_):
    notify(booking.user, "booking_confirmed", _booking_ctx(booking), organization_id=booking.organization_id,
           branch_id=booking.branch_id, related=("booking", booking.id), link=f"/account/bookings/{booking.id}")


def booking_cancelled(booking, refund_percent=0, **_):
    notify(booking.user, "booking_cancelled", {**_booking_ctx(booking), "refund_percent": refund_percent},
           organization_id=booking.organization_id, branch_id=booking.branch_id, related=("booking", booking.id),
           link=f"/account/bookings/{booking.id}")


def payment_captured(payment, **_):
    invoice = getattr(payment, "invoice", None)
    notify(payment.user, "payment_received",
           {"reference": payment.reference, "amount": str(payment.amount), "currency": payment.currency,
            "description": payment.description, "invoice": invoice.number if invoice else ""},
           organization_id=payment.organization_id, branch_id=payment.branch_id, related=("payment", payment.id),
           link="/account/payments")


def payment_refunded(payment, refund, **_):
    notify(payment.user, "payment_refunded",
           {"reference": payment.reference, "amount": str(refund.amount), "currency": payment.currency,
            "reason": refund.reason}, organization_id=payment.organization_id, branch_id=payment.branch_id,
           related=("refund", refund.id), link="/account/payments")


def _membership_ctx(m):
    return {"reference": m.reference, "plan": m.plan.name, "branch": m.branch.name,
            "start": local(m.starts_at, m.branch.timezone), "end": local(m.ends_at, m.branch.timezone),
            "seat": m.assigned_seat.seat_number if m.assigned_seat_id else ""}


def membership_activated(membership, **_):
    notify(membership.user, "membership_activated", _membership_ctx(membership),
           organization_id=membership.organization_id, branch_id=membership.branch_id,
           related=("membership", membership.id), link="/account/memberships")


def _registration_ctx(r):
    e = r.event
    return {"reference": r.reference, "event": e.title, "branch": e.branch.name,
            "room": f"{e.room.number} · {e.room.name}", "seat": r.seat_number,
            "start": local(e.starts_at, e.branch.timezone)}


def registration_confirmed(registration, **_):
    r = registration
    notify(r.user, "event_registered", _registration_ctx(r), organization_id=r.event.organization_id,
           branch_id=r.event.branch_id, related=("event_registration", r.id), link="/account/events")


def registration_cancelled(registration, refund_percent=0, by_event=False, reason="", **_):
    r = registration
    notify(r.user, "event_cancelled" if by_event else "event_registration_cancelled",
           {**_registration_ctx(r), "refund_percent": refund_percent, "reason": reason},
           organization_id=r.event.organization_id, branch_id=r.event.branch_id,
           related=("event_registration", r.id), link="/account/events")


def register() -> None:
    subscribe("booking.confirmed", booking_confirmed)
    subscribe("booking.cancelled", booking_cancelled)
    subscribe("payment.captured", payment_captured)
    subscribe("payment.refunded", payment_refunded)
    subscribe("membership.activated", membership_activated)
    subscribe("event.registration_confirmed", registration_confirmed)
    subscribe("event.registration_cancelled", registration_cancelled)


# ── reminders ────────────────────────────────────────────────────────────
def send_reminders(now=None) -> dict:
    from apps.bookings.models import Booking
    from apps.events.models import EventRegistration
    from apps.memberships.models import Membership

    now = now or timezone.now()
    stats = {"bookings": 0, "events": 0, "memberships": 0}
    for b in Booking.objects.select_related("branch", "user").filter(
            status=Booking.Status.CONFIRMED, starts_at__gt=now, starts_at__lte=now + timedelta(hours=1)):
        if not already_sent("booking_reminder", b.id, b.user):
            notify(b.user, "booking_reminder", _booking_ctx(b), organization_id=b.organization_id,
                   branch_id=b.branch_id, related=("booking", b.id), link=f"/account/bookings/{b.id}")
            stats["bookings"] += 1
    for r in EventRegistration.objects.select_related("event__branch", "event__room", "user").filter(
            status=EventRegistration.Status.CONFIRMED, event__starts_at__gt=now,
            event__starts_at__lte=now + timedelta(hours=24)):
        if not already_sent("event_reminder", r.id, r.user):
            notify(r.user, "event_reminder", _registration_ctx(r), organization_id=r.event.organization_id,
                   branch_id=r.event.branch_id, related=("event_registration", r.id), link="/account/events")
            stats["events"] += 1
    for m in Membership.objects.select_related("plan", "branch", "user", "assigned_seat").filter(
            status=Membership.Status.ACTIVE, ends_at__gt=now, ends_at__lte=now + timedelta(days=3)):
        if not already_sent("membership_expiring", m.id, m.user) and not m.renewals.exclude(
                status__in=["cancelled", "expired"]).exists():
            notify(m.user, "membership_expiring", _membership_ctx(m), organization_id=m.organization_id,
                   branch_id=m.branch_id, related=("membership", m.id), link="/account/memberships")
            stats["memberships"] += 1
    return stats
