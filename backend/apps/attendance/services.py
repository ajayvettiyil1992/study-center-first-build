"""Signed QR passes and check-in/out.

A pass is `SC1.<signed payload>` made with Django's signer (HMAC with SECRET_KEY and a dedicated
salt), so it cannot be forged or altered. It names the subject (booking, membership or event
registration) and its owner; status and time windows are always re-checked on the server at scan time,
so a cancelled booking's pass stops working immediately.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta

from django.core import signing
from django.db import IntegrityError, transaction
from django.utils import timezone

from apps.bookings.models import Booking, BookingItem
from apps.bookings.policy import policy_for
from apps.events.models import EventRegistration
from apps.memberships.models import Membership

from .models import CheckInRecord

PREFIX = "SC1."
SALT = "attendance.qr.v1"
Kind = CheckInRecord.Kind


class AttendanceError(Exception):
    def __init__(self, message: str, code: str = "invalid_pass", status: int = 400):
        super().__init__(message)
        self.code = code
        self.status = status


def make_token(kind: str, obj_id, user_id) -> str:
    return PREFIX + signing.dumps({"k": kind, "i": str(obj_id), "u": str(user_id)}, salt=SALT, compress=True)


def read_token(token: str) -> dict:
    token = (token or "").strip()
    if not token.startswith(PREFIX):
        raise AttendanceError("This is not a seat or spot pass.")
    try:
        return signing.loads(token[len(PREFIX):], salt=SALT)
    except signing.BadSignature as exc:
        raise AttendanceError("This pass is invalid or has been tampered with.") from exc


@dataclass
class Subject:
    kind: str
    obj: object
    user: object
    branch: object
    subject_id: object  # what a check-in record is keyed on
    title: str
    seat_label: str
    window_start: datetime | None
    window_end: datetime | None
    booking_item: BookingItem | None = None
    problem: str = ""
    vouchers: list = field(default_factory=list)

    def as_dict(self) -> dict:
        return {"kind": self.kind, "id": str(self.obj.id), "reference": getattr(self.obj, "reference", ""),
                "title": self.title, "seat": self.seat_label, "branch": {"id": str(self.branch.id),
                                                                         "name": self.branch.name},
                "customer": {"id": str(self.user.id), "full_name": self.user.full_name, "email": self.user.email,
                             "phone": self.user.phone},
                "window_start": self.window_start, "window_end": self.window_end, "problem": self.problem,
                "vouchers": self.vouchers}


def _booking_subject(booking: Booking, now: datetime) -> Subject:
    early = timedelta(minutes=policy_for(booking.branch)["checkin_early_minutes"])
    items = list(booking.items.select_related("seat", "room").order_by("starts_at"))
    current = next((i for i in items if i.starts_at - early <= now < i.ends_at), None)
    upcoming = next((i for i in items if i.ends_at > now), None)
    item = current or upcoming or (items[-1] if items else None)
    seats = sorted({f"{i.seat.seat_number} (room {i.room.number})" for i in items
                    if item is None or i.starts_at == item.starts_at})
    problem = ""
    if booking.status != Booking.Status.CONFIRMED:
        problem = f"Booking is {booking.get_status_display().lower()}."
    elif current is None:
        problem = ("Too early: check-in opens "
                   f"{int(early.total_seconds() // 60)} minutes before the start." if upcoming else
                   "This booking has ended.")
    vouchers = [
        {"code": b.promo_code.code, "description": b.promo_code.description, "discount": str(b.discount_total),
         "currency": b.currency, "booking": b.reference, "extension": b.id != booking.id}
        for b in [booking, *booking.children.exclude(status__in=[Booking.Status.CANCELLED, Booking.Status.EXPIRED])
                  .select_related("promo_code").order_by("created_at")]
        if b.promo_code_id
    ]
    return Subject(Kind.BOOKING, booking, booking.user, booking.branch, item.id if item else booking.id,
                   # a parking booking names the vehicle too, so the gate can match it
                   f"Booking {booking.reference}",
                   ", ".join(seats) + (f" · {booking.vehicle_number}" if booking.vehicle_number else ""),
                   item.starts_at - early if item else None, item.ends_at if item else None, item, problem,
                   vouchers)


def _membership_subject(m: Membership, now: datetime) -> Subject:
    problem = ""
    if m.status == Membership.Status.PAUSED:
        problem = "Membership is paused."
    elif m.status != Membership.Status.ACTIVE:
        problem = f"Membership is {m.get_status_display().lower()}."
    elif not (m.starts_at <= now < m.ends_at):
        problem = "Membership is not valid today."
    seat = f"{m.assigned_seat.seat_number} (room {m.assigned_seat.room.number})" if m.assigned_seat_id else \
        "Any seat (flexible)"
    return Subject(Kind.MEMBERSHIP, m, m.user, m.branch, m.id, f"{m.plan.name} · {m.reference}", seat,
                   m.starts_at, m.ends_at, None, problem)


def _registration_subject(r: EventRegistration, now: datetime) -> Subject:
    e = r.event
    early = timedelta(minutes=policy_for(e.branch)["checkin_early_minutes"])
    problem = ""
    if r.status != EventRegistration.Status.CONFIRMED:
        problem = f"Registration is {r.get_status_display().lower()}."
    elif e.status == "cancelled":
        problem = "The event was cancelled."
    elif now < e.starts_at - early:
        problem = f"Too early: doors open {int(early.total_seconds() // 60)} minutes before the start."
    elif now >= e.ends_at:
        problem = "The event has ended."
    return Subject(Kind.EVENT, r, r.user, e.branch, r.id, f"{e.title} · {r.reference}", r.seat_number or "Open seating",
                   e.starts_at - early, e.ends_at, None, problem)


def resolve(token: str, now: datetime | None = None) -> Subject:
    data = read_token(token)
    now = now or timezone.now()
    kind, obj_id = data.get("k"), data.get("i")
    if kind == Kind.BOOKING:
        obj = Booking.objects.select_related("branch", "user").filter(pk=obj_id).first()
        subject = obj and _booking_subject(obj, now)
    elif kind == Kind.MEMBERSHIP:
        obj = Membership.objects.select_related("branch", "user", "plan", "assigned_seat__room").filter(
            pk=obj_id).first()
        subject = obj and _membership_subject(obj, now)
    elif kind == Kind.EVENT:
        obj = EventRegistration.objects.select_related("event__branch", "user").filter(pk=obj_id).first()
        subject = obj and _registration_subject(obj, now)
    else:
        raise AttendanceError("Unknown pass type.")
    if not subject or str(subject.user.id) != data.get("u"):
        raise AttendanceError("This pass no longer matches a reservation.", "not_found", 404)
    return subject


def open_record(subject: Subject) -> CheckInRecord | None:
    return CheckInRecord.objects.filter(kind=subject.kind, subject_id=subject.subject_id,
                                        checked_out_at__isnull=True).first()


def check_in(subject: Subject, staff, method: str = CheckInRecord.Method.QR) -> CheckInRecord:
    if subject.problem:
        raise AttendanceError(subject.problem, "not_allowed", 409)
    existing = open_record(subject)
    if existing:
        raise AttendanceError(f"Already checked in at {timezone.localtime(existing.checked_in_at):%H:%M}.",
                              "already_checked_in", 409)
    try:
        with transaction.atomic():
            return CheckInRecord.objects.create(
                organization_id=subject.branch.organization_id, branch=subject.branch, user=subject.user,
                kind=subject.kind, subject_id=subject.subject_id, seat_label=subject.seat_label[:60],
                booking_item=subject.booking_item, membership=subject.obj if subject.kind == Kind.MEMBERSHIP else None,
                registration=subject.obj if subject.kind == Kind.EVENT else None, checked_in_at=timezone.now(),
                checked_in_by=staff, method=method,
            )
    except IntegrityError as exc:  # a simultaneous scan won
        raise AttendanceError("Already checked in.", "already_checked_in", 409) from exc


def check_out(record: CheckInRecord, staff) -> CheckInRecord:
    with transaction.atomic():
        record = CheckInRecord.objects.select_for_update().get(pk=record.pk)
        if record.checked_out_at:
            raise AttendanceError("Already checked out.", "already_checked_out", 409)
        record.checked_out_at, record.checked_out_by = timezone.now(), staff
        record.save(update_fields=["checked_out_at", "checked_out_by", "updated_at"])
    return record


def passes_for(user, now=None) -> list[dict]:
    """Every pass the user can show right now or soon."""
    now = now or timezone.now()
    out = []
    for b in Booking.objects.select_related("branch").filter(user=user, status=Booking.Status.CONFIRMED,
                                                             ends_at__gt=now).order_by("starts_at"):
        s = _booking_subject(b, now)
        out.append({**s.as_dict(), "token": make_token(Kind.BOOKING, b.id, user.id), "starts_at": b.starts_at,
                    "ends_at": b.ends_at})
    for m in Membership.objects.select_related("branch", "plan", "assigned_seat__room").filter(
            user=user, status__in=[Membership.Status.ACTIVE, Membership.Status.PAUSED], ends_at__gt=now):
        s = _membership_subject(m, now)
        out.append({**s.as_dict(), "token": make_token(Kind.MEMBERSHIP, m.id, user.id), "starts_at": m.starts_at,
                    "ends_at": m.ends_at})
    for r in EventRegistration.objects.select_related("event__branch").filter(
            user=user, status=EventRegistration.Status.CONFIRMED, event__ends_at__gt=now):
        s = _registration_subject(r, now)
        out.append({**s.as_dict(), "token": make_token(Kind.EVENT, r.id, user.id),
                    "starts_at": r.event.starts_at, "ends_at": r.event.ends_at})
    for p in out:
        p.pop("customer", None)
    return sorted(out, key=lambda p: p["starts_at"])
