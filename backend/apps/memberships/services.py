"""Membership lifecycle: purchase, activate (on payment), renew, extend, pause/resume, cancel, expire."""

from __future__ import annotations

import math
import zoneinfo
from collections import defaultdict
from datetime import datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal

from django.db import transaction
from django.db.models import Q
from django.utils import timezone

from apps.availability import services as availability
from apps.availability.models import SeatAllocation
from apps.bookings.policy import add_months, local_midnight, policy_for
from apps.branches.models import Branch
from apps.core.domain_events import emit
from apps.pricing import services as pricing
from apps.spaces.models import Room, Seat

from .models import Membership, MembershipEntitlement, MembershipHistory, MembershipPlan

Status = Membership.Status
CENT = Decimal("0.01")


class MembershipError(Exception):
    def __init__(self, message: str, field: str = "non_field_errors", code: str = "invalid"):
        super().__init__(message)
        self.field = field
        self.code = code


def _history(m: Membership, action: str, actor=None, note: str = "", from_status: str = "") -> None:
    MembershipHistory.objects.create(membership=m, action=action, from_status=from_status, to_status=m.status,
                                     starts_at=m.starts_at, ends_at=m.ends_at, note=note[:255],
                                     actor=actor if getattr(actor, "is_authenticated", False) else None)


def period_for(plan: MembershipPlan, branch: Branch, start: datetime) -> tuple[datetime, datetime]:
    """Plans run in whole local days, from local midnight of the start date."""
    tz = zoneinfo.ZoneInfo(branch.timezone)
    first = start.astimezone(tz).date() if timezone.is_aware(start) else start.date()
    n = plan.duration_count
    last = {"day": lambda: first + timedelta(days=n), "week": lambda: first + timedelta(weeks=n),
            "month": lambda: add_months(first, n), "quarter": lambda: add_months(first, 3 * n),
            "halfyear": lambda: add_months(first, 6 * n)}[plan.duration_unit]()
    return local_midnight(first, tz), local_midnight(last, tz)


def _plan_available_at(plan: MembershipPlan, branch: Branch) -> None:
    if not plan.is_active:
        raise MembershipError("This plan is no longer offered.", "plan")
    if plan.organization_id != branch.organization_id or (plan.branch_id and plan.branch_id != branch.id):
        raise MembershipError("This plan is not offered at this branch.", "branch")
    if branch.status != Branch.Status.ACTIVE:
        raise MembershipError("This branch is not taking new members.", "branch")


def choose_seat(plan: MembershipPlan, branch: Branch, start, end, seat: Seat | None) -> Seat:
    if seat is not None:
        if seat.branch_id != branch.id:
            raise MembershipError("The seat is in another branch.", "seat")
        if plan.seat_category_id and seat.category_id != plan.seat_category_id:
            raise MembershipError(f"This plan needs a {plan.seat_category.name} seat.", "seat")
        return seat
    rooms = Room.objects.filter(branch=branch, status=Room.Status.ACTIVE)
    free = availability.find_free_seats(rooms=rooms, periods=[(start, end)], count=1, strategy="first_fit",
                                        category=plan.seat_category.code if plan.seat_category_id else None)
    if not free:
        raise MembershipError("No seat is free for the whole membership period.", "seat", "seat_unavailable")
    return free[0]


def price_for(plan: MembershipPlan) -> tuple[Decimal, Decimal, Decimal]:
    amount = plan.price.quantize(CENT)
    tax = (amount * plan.tax_percent / 100).quantize(CENT, rounding=ROUND_HALF_UP)
    return amount, tax, amount + tax


def _entitlements(m: Membership) -> None:
    plan = m.plan
    cat = plan.seat_category.code if plan.seat_category_id else ""
    rows = [MembershipEntitlement(membership=m, kind=MembershipEntitlement.Kind.ASSIGNED_SEAT
                                  if plan.seat_mode == plan.SeatMode.ASSIGNED else
                                  MembershipEntitlement.Kind.SEAT_ACCESS, seat_category=cat)]
    if plan.seat_mode == plan.SeatMode.FLEXIBLE:
        if plan.hours_quota:
            rows.append(MembershipEntitlement(membership=m, kind="hours_quota", quantity=plan.hours_quota))
        if plan.daily_hours_limit:
            rows.append(MembershipEntitlement(membership=m, kind="daily_hours", quantity=plan.daily_hours_limit))
    MembershipEntitlement.objects.bulk_create(rows)


@transaction.atomic
def purchase(*, customer, plan: MembershipPlan, branch: Branch, start: datetime, seat: Seat | None = None,
             created_by=None, renewed_from: Membership | None = None, notes: str = "") -> Membership:
    from apps.tenancy.accounts import may_transact_with

    if not may_transact_with(customer, branch.organization_id):
        raise MembershipError("This customer account belongs to another organization.", "customer")
    _plan_available_at(plan, branch)
    starts_at, ends_at = period_for(plan, branch, start)
    if ends_at <= timezone.now():
        raise MembershipError("The start date is in the past.", "start_date")
    if starts_at > timezone.now() + timedelta(days=policy_for(branch)["max_advance_days"]):
        raise MembershipError("That start date is too far ahead.", "start_date")
    amount, tax, total = price_for(plan)
    free = total <= 0
    hold_until = None if free else timezone.now() + timedelta(minutes=policy_for(branch)["hold_minutes"])
    m = Membership.objects.create(
        user=customer, plan=plan, organization_id=branch.organization_id, branch=branch,
        status=Status.ACTIVE if free else Status.PENDING_PAYMENT, starts_at=starts_at, ends_at=ends_at,
        amount=amount, tax=tax, total=total, currency=plan.currency, hold_expires_at=hold_until,
        renewed_from=renewed_from, created_by=created_by if created_by != customer else None, notes=notes[:255],
    )
    if plan.seat_mode == MembershipPlan.SeatMode.ASSIGNED:
        chosen = choose_seat(plan, branch, starts_at, ends_at, seat)
        try:
            [alloc] = availability.claim(
                [availability.ClaimRequest(chosen, starts_at, ends_at)],
                SeatAllocation.Kind.MEMBERSHIP if free else SeatAllocation.Kind.HOLD,
                user=customer, expires_at=hold_until, source_type="membership", source_id=m.id,
            )
        except availability.SeatUnavailable as exc:
            raise MembershipError(str(exc), "seat", "seat_unavailable") from exc
        m.assigned_seat, m.allocation = chosen, alloc
        m.save(update_fields=["assigned_seat", "allocation", "updated_at"])
    _entitlements(m)
    _history(m, "renewed" if renewed_from else "purchased", created_by or customer, notes)
    if free:
        emit("membership.activated", membership=m)
    return m


def _lock(m: Membership) -> Membership:
    qs = Membership.objects.select_for_update(of=("self",)).select_related("plan", "branch", "allocation")
    return qs.get(pk=m.pk)


@transaction.atomic
def activate(m: Membership, *, actor=None, note: str = "") -> Membership:
    """After payment. Idempotent. Raises MembershipError(code=seat_unavailable) if the seat was lost."""
    m = _lock(m)
    if m.status in (Status.ACTIVE, Status.PAUSED):
        return m
    if m.status not in (Status.PENDING_PAYMENT, Status.EXPIRED):
        raise MembershipError(f"A {m.get_status_display().lower()} membership cannot be activated.", code="conflict")
    if m.assigned_seat_id:
        if m.allocation and m.allocation.is_active:
            availability.convert([m.allocation], SeatAllocation.Kind.MEMBERSHIP)
        else:
            try:
                [alloc] = availability.claim([availability.ClaimRequest(m.assigned_seat, m.starts_at, m.ends_at)],
                                             SeatAllocation.Kind.MEMBERSHIP, user=m.user,
                                             source_type="membership", source_id=m.id)
            except availability.SeatUnavailable as exc:
                raise MembershipError("The reserved seat was released before payment completed.",
                                      code="seat_unavailable") from exc
            m.allocation = alloc
    old = m.status
    m.status, m.hold_expires_at = Status.ACTIVE, None
    m.save(update_fields=["status", "hold_expires_at", "allocation", "updated_at"])
    _history(m, "activated", actor, note, old)
    emit("membership.activated", membership=m)
    return m


@transaction.atomic
def cancel(m: Membership, *, actor, reason: str = "") -> Membership:
    m = _lock(m)
    if m.status in (Status.CANCELLED, Status.EXPIRED):
        raise MembershipError("This membership has already ended.", code="conflict")
    old = m.status
    if m.allocation_id and m.allocation.is_active:
        availability.release_from([m.allocation], timezone.now(), "membership_cancelled")
    m.status, m.cancelled_at = Status.CANCELLED, timezone.now()
    m.save(update_fields=["status", "cancelled_at", "updated_at"])
    _history(m, "cancelled", actor, reason, old)
    return m


def renew(m: Membership, *, actor, start: datetime | None = None) -> Membership:
    """A new membership for the next period (same plan, same seat for assigned plans)."""
    if m.status not in (Status.ACTIVE, Status.PAUSED, Status.EXPIRED):
        raise MembershipError("Only active or expired memberships can be renewed.", code="conflict")
    if Membership.objects.filter(renewed_from=m).exclude(status__in=[Status.CANCELLED, Status.EXPIRED]).exists():
        raise MembershipError("This membership has already been renewed.", code="conflict")
    begin = start or max(m.ends_at, timezone.now())
    return purchase(customer=m.user, plan=m.plan, branch=m.branch, start=begin, seat=m.assigned_seat,
                    created_by=actor, renewed_from=m)


@transaction.atomic
def extend(m: Membership, *, days: int, actor, reason: str) -> Membership:
    """Staff goodwill extension: push the end date out by `days` (no charge)."""
    m = _lock(m)
    if m.status not in (Status.ACTIVE, Status.PAUSED):
        raise MembershipError("Only active memberships can be extended.", code="conflict")
    new_end = m.ends_at + timedelta(days=days)
    if m.allocation_id:
        try:
            availability.resize(m.allocation, m.allocation.start, new_end)
        except availability.SeatUnavailable as exc:
            raise MembershipError("The assigned seat is booked after the current end date.", "days",
                                  "seat_unavailable") from exc
    m.ends_at = new_end
    m.save(update_fields=["ends_at", "updated_at"])
    _history(m, "extended", actor, f"+{days} days: {reason}", m.status)
    return m


@transaction.atomic
def pause(m: Membership, *, actor, note: str = "") -> Membership:
    m = _lock(m)
    if m.status != Status.ACTIVE:
        raise MembershipError("Only active memberships can be paused.", code="conflict")
    if m.plan.max_pause_days <= m.paused_days_used:
        raise MembershipError("This plan does not allow (more) pausing.", code="conflict")
    if m.starts_at > timezone.now():
        raise MembershipError("The membership has not started yet.", code="conflict")
    m.status, m.paused_at = Status.PAUSED, timezone.now()
    m.save(update_fields=["status", "paused_at", "updated_at"])
    _history(m, "paused", actor, note, Status.ACTIVE)
    return m


@transaction.atomic
def resume(m: Membership, *, actor, note: str = "") -> Membership:
    """End a pause; the paused days (rounded up, capped by the plan) are added to the end date.

    An assigned seat stays reserved during a pause, so the reservation is extended too.
    """
    m = _lock(m)
    if m.status != Status.PAUSED:
        raise MembershipError("This membership is not paused.", code="conflict")
    days = math.ceil((timezone.now() - m.paused_at).total_seconds() / 86400)
    days = max(0, min(days, m.plan.max_pause_days - m.paused_days_used))
    new_end = m.ends_at + timedelta(days=days)
    if days and m.allocation_id:
        try:
            availability.resize(m.allocation, m.allocation.start, new_end)
        except availability.SeatUnavailable as exc:
            raise MembershipError("Your seat is booked right after your membership ends, so the paused days "
                                  "cannot be added. Please contact the desk.", code="seat_unavailable") from exc
    m.status, m.paused_at, m.ends_at = Status.ACTIVE, None, new_end
    m.paused_days_used += days
    m.save(update_fields=["status", "paused_at", "ends_at", "paused_days_used", "updated_at"])
    _history(m, "resumed", actor, f"{days} paused day(s) added. {note}".strip(), Status.PAUSED)
    return m


def expire_due(now=None) -> dict:
    now = now or timezone.now()
    stats = {"expired": 0, "lapsed": 0}
    for m in Membership.objects.filter(status__in=[Status.ACTIVE, Status.PAUSED], ends_at__lte=now):
        with transaction.atomic():
            m = _lock(m)
            old = m.status
            m.status = Status.EXPIRED
            m.save(update_fields=["status", "updated_at"])
            _history(m, "expired", None, "", old)
        stats["expired"] += 1
    for m in Membership.objects.filter(status=Status.PENDING_PAYMENT, hold_expires_at__lte=now):
        with transaction.atomic():
            m = _lock(m)
            if m.allocation_id:
                availability.release([m.allocation], "expired")
            m.status = Status.CANCELLED
            m.save(update_fields=["status", "updated_at"])
            _history(m, "lapsed", None, "Payment not completed in time", Status.PENDING_PAYMENT)
        stats["lapsed"] += 1
    return stats


# ── booking coverage (flexible plans) ────────────────────────────────────
def _usage(membership: Membership) -> tuple[int, dict]:
    """(hours already used, {local date: hours}) by bookings this membership covered."""
    from apps.bookings.models import Booking, BookingItem

    tz = zoneinfo.ZoneInfo(membership.branch.timezone)
    total, per_day = 0, defaultdict(int)
    items = BookingItem.objects.filter(
        covered_by__id=str(membership.id),
        booking__status__in=[Booking.Status.PENDING_PAYMENT, Booking.Status.CONFIRMED, Booking.Status.COMPLETED],
    )
    for item in items:
        total += item.units
        per_day[item.starts_at.astimezone(tz).date()] += item.units
    return total, per_day


def coverage_provider(user, lines, branch_id) -> dict:
    candidates = list(
        Membership.objects.select_related("plan", "plan__seat_category", "branch").filter(
            user=user, branch_id=branch_id, status=Status.ACTIVE,
            plan__seat_mode=MembershipPlan.SeatMode.FLEXIBLE,
        ).order_by("ends_at")
    )
    if not candidates:
        return {}
    out: dict[int, pricing.Coverage] = {}
    state = {m.id: _usage(m) for m in candidates}
    for index, line in enumerate(lines):
        if line.unit != "hour":
            continue
        for m in candidates:
            plan = m.plan
            if not (m.starts_at <= line.start and line.end <= m.ends_at):
                continue
            if plan.seat_category_id and line.seat.category_id != plan.seat_category_id:
                continue
            used, per_day = state[m.id]
            day = line.start.astimezone(zoneinfo.ZoneInfo(m.branch.timezone)).date()
            if plan.hours_quota is not None and used + line.units > plan.hours_quota:
                continue
            if plan.daily_hours_limit is not None and per_day[day] + line.units > plan.daily_hours_limit:
                continue
            per_day[day] += line.units
            state[m.id] = (used + line.units, per_day)
            out[index] = pricing.Coverage("membership", str(m.id), f"{plan.name} ({m.reference})")
            break
    return out


def active_for(user, branch_id, at=None):
    at = at or timezone.now()
    return Membership.objects.filter(user=user, branch_id=branch_id, status=Status.ACTIVE, starts_at__lte=at,
                                     ends_at__gt=at)


def customer_link(scope) -> Q:
    return Q(memberships__in=Membership.objects.filter(scope.q("organization_id", "branch_id")))
