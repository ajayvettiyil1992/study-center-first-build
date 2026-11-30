"""Event lifecycle, templates and registrations.

State machine:
    draft ─publish─► published ◄─reopen/close─► registration_closed
                         │  (start passes)              │
                         └──────────► ongoing ◄─────────┘ ──(end passes)──► completed
    any state except completed ──cancel──► cancelled (room block released, registrations refunded)
"""

from __future__ import annotations

import copy
from datetime import datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal

from django.db import IntegrityError, transaction
from django.db.models import Max, Q
from django.utils import timezone

from apps.availability import services as availability
from apps.availability.models import SeatAllocation
from apps.bookings.policy import policy_for, refund_percent_for_cancellation
from apps.core.domain_events import emit
from apps.layouts.document import validate_structure
from apps.layouts.models import Layout
from apps.layouts.services import room_size_cm
from apps.spaces.models import Room, Seat

from .models import Event, EventLayout, EventRegistration, EventTemplate, EventTemplateVersion, SeatSelection

S = Event.Status
R = EventRegistration.Status
CENT = Decimal("0.01")

TRANSITIONS = {
    S.DRAFT: {S.PUBLISHED, S.CANCELLED},
    S.PUBLISHED: {S.REGISTRATION_CLOSED, S.ONGOING, S.CANCELLED},
    S.REGISTRATION_CLOSED: {S.PUBLISHED, S.ONGOING, S.CANCELLED},
    S.ONGOING: {S.COMPLETED, S.CANCELLED},
    S.COMPLETED: set(),
    S.CANCELLED: set(),
}


class EventError(Exception):
    def __init__(self, message: str, field: str = "non_field_errors", code: str = "invalid", conflicts=None):
        super().__init__(message)
        self.field = field
        self.code = code
        self.conflicts = conflicts or []


def _transition(event: Event, to: str) -> None:
    if to not in TRANSITIONS[event.status]:
        raise EventError(f"An event that is {event.get_status_display().lower()} cannot become "
                         f"{S(to).label.lower()}.", code="conflict")


# ── templates ────────────────────────────────────────────────────────────
TEMPLATE_FIELDS = ("category", "title", "description", "duration_minutes", "capacity", "price", "currency",
                   "tax_percent", "seat_selection", "seating_template_version", "registration_opens_days_before",
                   "registration_closes_minutes_before")


@transaction.atomic
def add_template_version(template: EventTemplate, data: dict, user, notes: str = "") -> EventTemplateVersion:
    EventTemplate.objects.select_for_update().get(pk=template.pk)
    number = (template.versions.aggregate(n=Max("version_number"))["n"] or 0) + 1
    version = EventTemplateVersion.objects.create(template=template, version_number=number, notes=notes[:255],
                                                  created_by=user, **{k: data[k] for k in TEMPLATE_FIELDS if k in data})
    template.current_version = version
    template.save(update_fields=["current_version", "updated_at"])
    return version


def template_in_use(template: EventTemplate) -> bool:
    return Event.objects.filter(template_version__template=template).exists()


def seating_template_in_use(seating_template) -> bool:
    """Registered with layouts: seating templates referenced by event templates cannot be deleted."""
    return EventTemplateVersion.objects.filter(seating_template_version__template=seating_template).exists()


# ── layout freezing ──────────────────────────────────────────────────────
def _fits(document: dict, room: Room) -> bool:
    w, h = room_size_cm(room)
    return document["room"]["width"] <= w + 0.5 and document["room"]["height"] <= h + 0.5


def freeze_layout(event: Event, template_version: EventTemplateVersion | None) -> EventLayout:
    """Copy the seating arrangement into the event (templates first, otherwise the room's published plan)."""
    document, source, label = None, EventLayout.Source.NONE, ""
    stv = template_version.seating_template_version if template_version else None
    if stv is not None and _fits(stv.document, event.room) and validate_structure(stv.document).valid:
        document, source = copy.deepcopy(stv.document), EventLayout.Source.TEMPLATE
        label = f"{stv.template.name} v{stv.version_number}"
    else:
        layout = Layout.objects.select_related("published_version").filter(room=event.room).first()
        if layout and layout.published_version:
            document, source = copy.deepcopy(layout.published_version.document), EventLayout.Source.ROOM
            label = f"Room {event.room.number} v{layout.published_version.version_number}"
    seats = sum(1 for o in (document or {}).get("objects", []) if o.get("type") == "seat")
    EventLayout.objects.filter(event=event).delete()
    return EventLayout.objects.create(event=event, document=document, source=source, source_label=label,
                                      seat_count=seats)


def layout_seats(event: Event) -> list[dict]:
    doc = getattr(event, "layout", None) and event.layout.document
    if not doc:
        return []
    seats = [o for o in doc["objects"] if o.get("type") == "seat"]
    return sorted(seats, key=lambda o: str(o.get("seatNumber", "")))


def effective_capacity(event: Event) -> int:
    if event.seat_selection == SeatSelection.NONE:
        return event.capacity
    return min(event.capacity, len(layout_seats(event)))


# ── creating and editing ─────────────────────────────────────────────────
def _validate_schedule(event: Event) -> None:
    if event.ends_at <= event.starts_at:
        raise EventError("The end must be after the start.", "ends_at")
    if event.registration_closes_at and event.registration_closes_at > event.ends_at:
        raise EventError("Registration must close before the event ends.", "registration_closes_at")
    if event.registration_opens_at and event.registration_closes_at and (
            event.registration_opens_at >= event.registration_closes_at):
        raise EventError("Registration must open before it closes.", "registration_opens_at")
    if event.seat_selection != SeatSelection.NONE and not layout_seats(event):
        raise EventError("Seat selection needs a seating plan: publish the room layout or use a template with "
                         "seats.", "seat_selection")


@transaction.atomic
def create_event(*, room: Room, data: dict, user, template_version: EventTemplateVersion | None = None) -> Event:
    event = Event(room=room, created_by=user, template_version=template_version, **data)
    event.save()
    freeze_layout(event, template_version)
    event.refresh_from_db()
    _validate_schedule(event)
    return event


def from_template(*, template_version: EventTemplateVersion, room: Room, starts_at: datetime, user,
                  overrides: dict | None = None) -> Event:
    tv = template_version
    ends_at = starts_at + timedelta(minutes=tv.duration_minutes)
    data = {
        "title": tv.title, "description": tv.description, "category": tv.category, "starts_at": starts_at,
        "ends_at": ends_at, "capacity": tv.capacity, "price": tv.price, "currency": tv.currency,
        "tax_percent": tv.tax_percent, "seat_selection": tv.seat_selection,
        "registration_opens_at": starts_at - timedelta(days=tv.registration_opens_days_before),
        "registration_closes_at": starts_at - timedelta(minutes=tv.registration_closes_minutes_before),
    }
    data.update({k: v for k, v in (overrides or {}).items() if v is not None})
    return create_event(room=room, data=data, user=user, template_version=tv)


def _lock(event: Event) -> Event:
    return Event.objects.select_for_update(of=("self",)).select_related("room", "branch").get(pk=event.pk)


def _active_registrations(event: Event):
    now = timezone.now()
    return event.registrations.filter(Q(status=R.CONFIRMED) | Q(status=R.PENDING_PAYMENT, hold_expires_at__gt=now))


@transaction.atomic
def update_event(event: Event, data: dict) -> Event:
    event = _lock(event)
    if event.status in (S.COMPLETED, S.CANCELLED):
        raise EventError("Finished or cancelled events cannot be edited.", code="conflict")
    locked = {"starts_at", "ends_at", "room", "seat_selection"}
    if event.status != S.DRAFT and locked & {k for k, v in data.items() if getattr(event, k) != v}:
        raise EventError("Time, room and seating cannot change after publishing. Cancel and create a new event.",
                         code="conflict")
    taken = _active_registrations(event).count()
    if "capacity" in data and data["capacity"] < taken:
        raise EventError(f"{taken} people are already registered.", "capacity")
    for k, v in data.items():
        setattr(event, k, v)
    _validate_schedule(event)
    event.save()
    return event


# ── lifecycle ────────────────────────────────────────────────────────────
def _room_seats(event: Event) -> list[Seat]:
    return list(Seat.objects.filter(room=event.room).order_by("seat_number"))


@transaction.atomic
def publish(event: Event, user) -> Event:
    event = _lock(event)
    _transition(event, S.PUBLISHED)
    if event.starts_at <= timezone.now():
        raise EventError("The event start is in the past.", "starts_at")
    if event.room.status != Room.Status.ACTIVE:
        raise EventError("The room is not active.", "room")
    _validate_schedule(event)
    seats = _room_seats(event)
    try:
        availability.claim([availability.ClaimRequest(s, event.starts_at, event.ends_at) for s in seats],
                           SeatAllocation.Kind.EVENT, user=user, source_type="event", source_id=event.id,
                           note=event.title[:200], allow_unbookable=True)
    except availability.SeatUnavailable as exc:
        raise EventError("The room is not free for the whole event: seats already reserved by bookings, "
                         "memberships or other events.", code="room_unavailable", conflicts=exc.conflicts) from exc
    event.status, event.published_at = S.PUBLISHED, timezone.now()
    event.save(update_fields=["status", "published_at", "updated_at"])
    return event


@transaction.atomic
def set_registration(event: Event, open_: bool) -> Event:
    event = _lock(event)
    target = S.PUBLISHED if open_ else S.REGISTRATION_CLOSED
    _transition(event, target)
    event.status = target
    event.save(update_fields=["status", "updated_at"])
    return event


def _release_block(event: Event, reason: str) -> None:
    blocks = SeatAllocation.objects.filter(source_type="event", source_id=event.id, is_active=True)
    availability.release_from(list(blocks), timezone.now(), reason)


@transaction.atomic
def cancel(event: Event, *, actor, reason: str) -> Event:
    event = _lock(event)
    _transition(event, S.CANCELLED)
    _release_block(event, "event_cancelled")
    for reg in event.registrations.filter(status__in=[R.CONFIRMED, R.PENDING_PAYMENT]):
        cancel_registration(reg, actor=actor, reason=f"Event cancelled: {reason}", refund_percent=100, force=True,
                            by_event=True)
    event.status, event.cancelled_at, event.cancel_reason = S.CANCELLED, timezone.now(), reason[:255]
    event.save(update_fields=["status", "cancelled_at", "cancel_reason", "updated_at"])
    return event


def advance_events(now=None) -> dict:
    """Periodic: move events to ongoing/completed by the clock and expire unpaid registrations."""
    now = now or timezone.now()
    stats = {"ongoing": 0, "completed": 0, "expired_registrations": 0}
    for e in Event.objects.filter(status__in=[S.PUBLISHED, S.REGISTRATION_CLOSED], starts_at__lte=now):
        with transaction.atomic():
            e = _lock(e)
            e.status = S.ONGOING
            e.save(update_fields=["status", "updated_at"])
            stats["ongoing"] += 1
    for e in Event.objects.filter(status=S.ONGOING, ends_at__lte=now):
        with transaction.atomic():
            e = _lock(e)
            e.status = S.COMPLETED
            e.save(update_fields=["status", "updated_at"])
            stats["completed"] += 1
    stats["expired_registrations"] = EventRegistration.objects.filter(
        status=R.PENDING_PAYMENT, hold_expires_at__lte=now).update(status=R.EXPIRED)
    return stats


# ── registrations ────────────────────────────────────────────────────────
def registration_open(event: Event, now=None) -> tuple[bool, str]:
    now = now or timezone.now()
    if event.status != S.PUBLISHED:
        return False, "Registration is not open for this event."
    if event.registration_opens_at and now < event.registration_opens_at:
        return False, f"Registration opens on {event.registration_opens_at:%d %b %Y %H:%M} UTC."
    closes = event.registration_closes_at or event.starts_at
    if now >= closes:
        return False, "Registration has closed."
    return True, ""


def taken_seat_ids(event: Event) -> set[str]:
    return set(_active_registrations(event).exclude(seat_object_id="").values_list("seat_object_id", flat=True))


@transaction.atomic
def register(event: Event, user, *, seat_object_id: str | None = None, created_by=None) -> EventRegistration:
    from apps.tenancy.accounts import may_transact_with

    event = _lock(event)  # serialises registrations per event: capacity and seats stay exact
    if not may_transact_with(user, event.organization_id):
        raise EventError("This customer account belongs to another organization.", "customer")
    ok, reason = registration_open(event)
    if not ok:
        raise EventError(reason, code="conflict")
    active = _active_registrations(event)
    if active.filter(user=user).exists():
        raise EventError("You are already registered for this event.", code="conflict")
    # Lapsed pending registrations no longer hold a place.
    event.registrations.filter(status=R.PENDING_PAYMENT, hold_expires_at__lte=timezone.now()).update(status=R.EXPIRED)
    if active.count() >= effective_capacity(event):
        raise EventError("This event is full.", code="conflict")
    seat_id, seat_number = "", ""
    if event.seat_selection != SeatSelection.NONE:
        seats = layout_seats(event)
        taken = taken_seat_ids(event)
        if event.seat_selection == SeatSelection.CHOOSE and seat_object_id:
            match = next((s for s in seats if s["id"] == seat_object_id), None)
            if match is None:
                raise EventError("That seat is not part of this event's seating plan.", "seat")
            if match["id"] in taken:
                raise EventError(f"Seat {match['seatNumber']} has just been taken. Choose another.", "seat",
                                 code="conflict")
        else:
            match = next((s for s in seats if s["id"] not in taken), None)
            if match is None:
                raise EventError("No seats are left.", code="conflict")
        seat_id, seat_number = match["id"], match.get("seatNumber", "")
    amount = event.price.quantize(CENT)
    tax = (amount * event.tax_percent / 100).quantize(CENT, rounding=ROUND_HALF_UP)
    free = amount + tax <= 0
    try:
        with transaction.atomic():
            reg = EventRegistration.objects.create(
                event=event, user=user, status=R.CONFIRMED if free else R.PENDING_PAYMENT, seat_object_id=seat_id,
                seat_number=seat_number, amount=amount, tax=tax, total=amount + tax, currency=event.currency,
                hold_expires_at=None if free else timezone.now() + timedelta(
                    minutes=policy_for(event.branch)["hold_minutes"]),
                confirmed_at=timezone.now() if free else None,
                created_by=created_by if created_by != user else None,
            )
    except IntegrityError as exc:
        raise EventError("That seat or registration already exists.", code="conflict") from exc
    if free:
        emit("event.registration_confirmed", registration=reg)
    return reg


@transaction.atomic
def confirm_registration(reg: EventRegistration) -> EventRegistration:
    reg = EventRegistration.objects.select_for_update().get(pk=reg.pk)
    if reg.status == R.CONFIRMED:
        return reg
    if reg.status == R.EXPIRED:
        # Paid after the hold lapsed: only keep it if the place (and seat) is still free.
        event = _lock(reg.event)
        if event.status not in (S.PUBLISHED, S.REGISTRATION_CLOSED) or _active_registrations(event).count() >= \
                effective_capacity(event) or (reg.seat_object_id and reg.seat_object_id in taken_seat_ids(event)):
            raise EventError("The place was released before payment completed.", code="conflict")
    elif reg.status != R.PENDING_PAYMENT:
        raise EventError("This registration was cancelled.", code="conflict")
    reg.status, reg.confirmed_at, reg.hold_expires_at = R.CONFIRMED, timezone.now(), None
    reg.save(update_fields=["status", "confirmed_at", "hold_expires_at", "updated_at"])
    emit("event.registration_confirmed", registration=reg)
    return reg


_cancel_listeners: list = []


def on_registration_cancelled(listener) -> None:
    if listener not in _cancel_listeners:
        _cancel_listeners.append(listener)


@transaction.atomic
def cancel_registration(reg: EventRegistration, *, actor, reason: str = "", refund_percent: int | None = None,
                        force: bool = False, by_event: bool = False) -> tuple[EventRegistration, int]:
    reg = EventRegistration.objects.select_for_update().select_related("event__branch").get(pk=reg.pk)
    if reg.status not in (R.CONFIRMED, R.PENDING_PAYMENT):
        raise EventError("This registration is not active.", code="conflict")
    if not force and timezone.now() >= reg.event.starts_at:
        raise EventError("The event has started.", code="conflict")
    was_confirmed = reg.status == R.CONFIRMED
    percent = 0
    if was_confirmed:
        percent = refund_percent if refund_percent is not None else refund_percent_for_cancellation(
            reg.event.branch, reg.event.starts_at)
    reg.status, reg.cancelled_at = R.CANCELLED, timezone.now()
    reg.save(update_fields=["status", "cancelled_at", "updated_at"])
    if was_confirmed:
        for listener in list(_cancel_listeners):
            listener(reg, percent, actor, reason)
        emit("event.registration_cancelled", registration=reg, refund_percent=percent, by_event=by_event,
             reason=reason)
    return reg, percent
