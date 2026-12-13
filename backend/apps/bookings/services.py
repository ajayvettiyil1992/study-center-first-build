"""Booking engine. Views call these functions; nothing here depends on HTTP.

Lifecycle:  pending_payment ──pay──► confirmed ──(end passes)──► completed
                 │  └─hold expires─► expired          └─cancel─► cancelled
                 └──cancel──► cancelled
A zero-total booking (fully covered by a membership or a 100 % promo) is confirmed immediately.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import timedelta

from django.db import transaction
from django.utils import timezone

from apps.availability import services as availability
from apps.availability.models import SeatAllocation
from apps.branches.models import Branch
from apps.core.domain_events import emit
from apps.layouts import hooks as layout_hooks
from apps.pricing import services as pricing
from apps.pricing.models import PromoCode
import re

from apps.spaces.models import PARKING_CATEGORY_CODES, Room, Seat

from .models import Booking, BookingItem, BookingStatusHistory
from .policy import (PERIOD_UNITS, UNIT_LABELS, Schedule, ScheduleError, build_schedule, policy_for,
                     refund_percent_for_cancellation)

Status = Booking.Status


class BookingError(Exception):
    def __init__(self, message: str, field: str = "non_field_errors", code: str = "invalid"):
        super().__init__(message)
        self.field = field
        self.code = code


class BookingStateError(BookingError):
    def __init__(self, message: str):
        super().__init__(message, code="conflict")


class HoldLost(BookingError):
    """The hold expired and the seats were taken before payment completed."""

    def __init__(self, message="The seats were released before payment completed and are no longer available."):
        super().__init__(message, code="conflict")


# ── listeners (payments registers refund handling) ───────────────────────
CancelListener = Callable[[Booking, int, object], None]
_cancel_listeners: list[CancelListener] = []


def on_cancelled(listener: CancelListener) -> None:
    if listener not in _cancel_listeners:
        _cancel_listeners.append(listener)


def _history(booking: Booking, from_status: str, to_status: str, actor=None, note: str = "") -> None:
    BookingStatusHistory.objects.create(booking=booking, from_status=from_status, to_status=to_status,
                                        actor=actor if getattr(actor, "is_authenticated", False) else None,
                                        note=note[:255])


def _set_status(booking: Booking, status: str, actor=None, note: str = "", **fields) -> None:
    old = booking.status
    booking.status = status
    for k, v in fields.items():
        setattr(booking, k, v)
    booking.save(update_fields=["status", "updated_at", *fields.keys()])
    _history(booking, old, status, actor, note)


# ── creation ─────────────────────────────────────────────────────────────
def _validate_seats(seats: list[Seat], branch: Branch) -> None:
    if not seats:
        raise BookingError("Choose at least one seat.", "seats")
    policy = policy_for(branch)
    if len(seats) > policy["max_seats_per_booking"]:
        raise BookingError(f"At most {policy['max_seats_per_booking']} seats can be booked at once.", "seats")
    if len({s.id for s in seats}) != len(seats):
        raise BookingError("A seat is listed more than once.", "seats")
    if branch.status != Branch.Status.ACTIVE:
        raise BookingError("This branch is not taking bookings.", "seats")
    for s in seats:
        if s.branch_id != branch.id:
            raise BookingError("All seats must be in the same branch.", "seats")
        if s.room.status != Room.Status.ACTIVE or s.room.deleted_at is not None:
            raise BookingError(f"Room {s.room.number} is not open for bookings.", "seats")
        if not s.is_bookable:
            raise BookingError(f"Seat {s.seat_number} is not available for booking.", "seats")


def make_schedule(branch, data: dict) -> Schedule:
    try:
        return build_schedule(branch, start=data["start"], unit=data["duration_unit"], quantity=data.get("quantity", 1),
                              end=data.get("end"), recurrence=data.get("recurrence"))
    except ScheduleError as exc:
        raise BookingError(str(exc), exc.field) from exc


def quote_lines(seats: list[Seat], schedule: Schedule) -> list[pricing.QuoteLine]:
    return [
        pricing.QuoteLine(seat=seat, start=start, end=end, unit=schedule.pricing_unit, units=units)
        for (start, end), units in zip(schedule.periods, schedule.units_per_period, strict=True)
        for seat in seats
    ]


def check_floor_units(seats: list[Seat], unit: str) -> None:
    """Each floor offers some booking types (hourly, monthly, ...); a custom range counts as hourly."""
    wanted = "hour" if unit == "custom" else unit
    for s in seats:
        offered = s.floor.offered_units
        if wanted not in offered:
            names = ", ".join(UNIT_LABELS[u].lower() for u in offered) or "nothing"
            raise BookingError(f"{s.floor.name} does not take {UNIT_LABELS[wanted].lower()} bookings "
                               f"(it offers {names}).", "duration_unit")


def build_quote(*, customer, seats: list[Seat], schedule: Schedule, branch: Branch, promo_code: str | None = None):
    _validate_seats(seats, branch)
    check_floor_units(seats, schedule.unit)
    try:
        return pricing.quote(quote_lines(seats, schedule), organization_id=branch.organization_id,
                             branch_id=branch.id, user=customer, promo_code=promo_code or None)
    except pricing.PricingError as exc:
        raise BookingError(str(exc), exc.field) from exc


def needs_vehicle(seats: list[Seat]) -> bool:
    return any(s.category.code in PARKING_CATEGORY_CODES for s in seats)


def clean_vehicle_number(value: str | None) -> str:
    """Registrations are kept upper-case with single spaces ("KL 07 AB 1234"), so staff can match them at the gate."""
    return re.sub(r"\s+", " ", (value or "").strip().upper())[:20]


@transaction.atomic
def create_booking(*, customer, seats: list[Seat], schedule: Schedule, branch: Branch, promo_code: str | None = None,
                   created_by=None, notes: str = "", parent: Booking | None = None, relation: str = "",
                   recurrence: dict | None = None, vehicle_number: str = "") -> Booking:
    if promo_code:
        # Serialise redemptions of one code so usage limits hold under concurrency.
        list(PromoCode.objects.select_for_update().filter(organization_id=branch.organization_id,
                                                          code__iexact=promo_code.strip()))
    from apps.tenancy.accounts import may_transact_with

    if not may_transact_with(customer, branch.organization_id):
        raise BookingError("This customer account belongs to another organization.", "customer")
    vehicle_number = clean_vehicle_number(vehicle_number)
    if needs_vehicle(seats) and not vehicle_number:
        raise BookingError("Add the vehicle number for the parking bay.", "vehicle_number", code="required")
    q = build_quote(customer=customer, seats=seats, schedule=schedule, branch=branch, promo_code=promo_code)
    now = timezone.now()
    free = q.total <= 0
    hold_until = None if free else now + timedelta(minutes=policy_for(branch)["hold_minutes"])
    booking = Booking.objects.create(
        branch=branch, organization_id=branch.organization_id, user=customer,
        created_by=created_by if created_by and created_by != customer else None,
        status=Status.CONFIRMED if free else Status.PENDING_PAYMENT,
        payment_status=Booking.PaymentStatus.NOT_REQUIRED if free else Booking.PaymentStatus.UNPAID,
        duration_unit=schedule.unit, quantity=schedule.quantity,
        starts_at=schedule.starts_at, ends_at=schedule.ends_at,
        subtotal=q.subtotal, discount_total=q.discount, tax_total=q.tax, total=q.total, currency=q.currency,
        promo_code=q.promo, hold_expires_at=hold_until, confirmed_at=now if free else None,
        parent=parent, relation=relation, recurrence=recurrence or {}, notes=notes[:500], quote_snapshot=q.as_dict(),
        vehicle_number=vehicle_number,
    )
    try:
        allocations = availability.claim(
            [availability.ClaimRequest(line.seat, line.start, line.end) for line in q.lines],
            SeatAllocation.Kind.BOOKING if free else SeatAllocation.Kind.HOLD,
            user=customer, expires_at=hold_until, source_type="booking", source_id=booking.id,
        )
    except availability.SeatUnavailable as exc:
        raise BookingError(str(exc), "seats", code="seat_unavailable") from exc
    BookingItem.objects.bulk_create([
        BookingItem(booking=booking, seat=line.seat, room_id=line.seat.room_id, allocation=alloc,
                    starts_at=line.start, ends_at=line.end, units=line.units, unit_price=line.unit_price,
                    amount=line.amount, discount=line.discount, tax=line.tax,
                    covered_by=({"kind": line.coverage.kind, "id": line.coverage.id, "label": line.coverage.label}
                                if line.coverage else {}))
        for line, alloc in zip(q.lines, allocations, strict=True)
    ])
    _history(booking, "", booking.status, created_by or customer,
             "Created by staff" if created_by and created_by != customer else "")
    if free:
        emit("booking.confirmed", booking=booking)
    return booking


# ── state changes ────────────────────────────────────────────────────────
def _lock(booking: Booking) -> Booking:
    return Booking.objects.select_for_update().get(pk=booking.pk)


@transaction.atomic
def confirm_booking(booking: Booking, *, actor=None, note: str = "",
                    payment_status: str = Booking.PaymentStatus.PAID) -> Booking:
    """Firm up a pending booking after payment. Idempotent for already-confirmed bookings."""
    booking = _lock(booking)
    if booking.status in (Status.CONFIRMED, Status.COMPLETED):
        return booking
    if booking.status not in (Status.PENDING_PAYMENT, Status.EXPIRED):
        raise BookingStateError(f"A {booking.get_status_display().lower()} booking cannot be confirmed.")
    items = list(booking.items.select_related("allocation", "seat"))
    live = [i.allocation for i in items if i.allocation and i.allocation.is_active]
    lost = [i for i in items if not (i.allocation and i.allocation.is_active)]
    if live:
        availability.convert(live, SeatAllocation.Kind.BOOKING)
    if lost:  # hold lapsed: try to re-claim the same seats
        try:
            fresh = availability.claim(
                [availability.ClaimRequest(i.seat, i.starts_at, i.ends_at) for i in lost],
                SeatAllocation.Kind.BOOKING, user=booking.user, source_type="booking", source_id=booking.id,
            )
        except availability.SeatUnavailable as exc:
            raise HoldLost() from exc
        for item, alloc in zip(lost, fresh, strict=True):
            item.allocation = alloc
            item.save(update_fields=["allocation", "updated_at"])
    _set_status(booking, Status.CONFIRMED, actor, note, confirmed_at=timezone.now(), hold_expires_at=None,
                payment_status=payment_status)
    emit("booking.confirmed", booking=booking)
    return booking


def _allocations(booking: Booking) -> list[SeatAllocation]:
    return [i.allocation for i in booking.items.select_related("allocation") if i.allocation_id]


@transaction.atomic
def expire_booking(booking: Booking, note: str = "Payment not completed in time") -> Booking:
    booking = _lock(booking)
    if booking.status != Status.PENDING_PAYMENT:
        return booking
    availability.release(_allocations(booking), "expired")
    _set_status(booking, Status.EXPIRED, None, note)
    return booking


@transaction.atomic
def cancel_booking(booking: Booking, *, actor, reason: str = "", by_staff: bool = False,
                   refund_percent: int | None = None) -> tuple[Booking, int]:
    """Cancel and release seat time. Returns (booking, refund percent applied to what was paid)."""
    booking = _lock(booking)
    now = timezone.now()
    if booking.status == Status.PENDING_PAYMENT:
        availability.release(_allocations(booking), "cancelled")
        _set_status(booking, Status.CANCELLED, actor, reason, cancelled_at=now, cancel_reason=reason[:255])
        return booking, 0
    if booking.status != Status.CONFIRMED:
        raise BookingStateError(f"A {booking.get_status_display().lower()} booking cannot be cancelled.")
    if not by_staff and now >= booking.starts_at:
        raise BookingStateError("This booking has already started. Please ask the reception desk for help.")
    policy_refund = refund_percent_for_cancellation(booking.branch, booking.starts_at, now)
    percent = policy_refund if refund_percent is None or not by_staff else max(0, min(100, refund_percent))
    availability.release_from(_allocations(booking), now, "cancelled")
    _set_status(booking, Status.CANCELLED, actor, reason, cancelled_at=now, cancel_reason=reason[:255])
    for listener in list(_cancel_listeners):
        listener(booking, percent, actor)
    emit("booking.cancelled", booking=booking, refund_percent=percent)
    return booking, percent


def _seats(booking: Booking) -> list[Seat]:
    seen, seats = set(), []
    for item in booking.items.select_related("seat__room").order_by("seat__seat_number"):
        if item.seat_id not in seen:
            seen.add(item.seat_id)
            seats.append(item.seat)
    return seats


def extend_booking(booking: Booking, *, quantity: int, actor, promo_code: str | None = None) -> Booking:
    """Add time directly after the booking on the same seats (a new linked booking, paid separately)."""
    if booking.status != Status.CONFIRMED:
        raise BookingStateError("Only confirmed bookings can be extended.")
    if booking.recurrence:
        raise BookingStateError("Recurring bookings cannot be extended. Book the extra time separately.")
    if booking.ends_at <= timezone.now():
        raise BookingStateError("This booking has already ended.")
    unit = "hour" if booking.duration_unit in ("hour", "custom") else booking.duration_unit
    schedule = make_schedule(booking.branch, {"start": booking.ends_at, "duration_unit": unit, "quantity": quantity})
    return create_booking(customer=booking.user, seats=_seats(booking), schedule=schedule, branch=booking.branch,
                          promo_code=promo_code, created_by=actor, parent=booking,
                          relation=Booking.Relation.EXTENSION, vehicle_number=booking.vehicle_number)


def renew_booking(booking: Booking, *, actor, promo_code: str | None = None) -> Booking:
    """Book the same seats for another period of the same length (day, week or month passes)."""
    if booking.status not in (Status.CONFIRMED, Status.COMPLETED):
        raise BookingStateError("Only confirmed or completed bookings can be renewed.")
    if booking.duration_unit not in PERIOD_UNITS:
        raise BookingStateError("Only daily, weekly, monthly, quarterly and half-yearly passes can be renewed. "
                                "Book hourly time again instead.")
    start = max(booking.ends_at, timezone.now())
    schedule = make_schedule(booking.branch, {"start": start, "duration_unit": booking.duration_unit,
                                              "quantity": booking.quantity})
    return create_booking(customer=booking.user, seats=_seats(booking), schedule=schedule, branch=booking.branch,
                          promo_code=promo_code, created_by=actor, parent=booking, relation=Booking.Relation.RENEWAL,
                          vehicle_number=booking.vehicle_number)


# ── periodic jobs ────────────────────────────────────────────────────────
def expire_due_bookings(now=None) -> int:
    now = now or timezone.now()
    n = 0
    for b in Booking.objects.filter(status=Status.PENDING_PAYMENT, hold_expires_at__lte=now):
        expire_booking(b)
        n += 1
    availability.release_expired_holds()
    return n


def complete_finished_bookings(now=None) -> int:
    now = now or timezone.now()
    n = 0
    for b in Booking.objects.filter(status=Status.CONFIRMED, ends_at__lte=now):
        with transaction.atomic():
            _set_status(_lock(b), Status.COMPLETED, None, "Ended")
        n += 1
    return n


# ── integration hooks ────────────────────────────────────────────────────
def _seat_removal_guard(seats) -> list[str]:
    counts = availability.future_claims(seats)
    by_id = {s.id: s for s in seats}
    return [f"Seat {by_id[sid].seat_number} has {n} upcoming reservation(s)" for sid, n in counts.items()]


def _promo_redemptions(promo, user) -> tuple[int, int]:
    live = Booking.objects.filter(promo_code=promo, status__in=[Status.PENDING_PAYMENT, Status.CONFIRMED,
                                                                 Status.COMPLETED])
    mine = live.filter(user=user).count() if user is not None and getattr(user, "is_authenticated", False) else 0
    return live.count(), mine


def register_hooks() -> None:
    layout_hooks.register_seat_removal_guard(_seat_removal_guard)
    pricing.register_redemption_counter(_promo_redemptions)
