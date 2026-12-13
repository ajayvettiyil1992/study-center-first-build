"""Booking policy and schedule computation.

Policy values come from the branch setting `booking_policy` (JSON) merged over `DEFAULTS`, so an
operator can tune them per branch without code changes. All day/week/month boundaries are computed
in the branch's IANA timezone, then stored as UTC (`timestamptz`), per the timezone risk mitigation.
"""

from __future__ import annotations

import calendar
import math
import zoneinfo
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from datetime import timezone as dt_timezone

from django.utils import timezone

from apps.branches.models import BranchSetting, OperatingHours
from apps.spaces.models import BOOKING_UNITS  # what a customer picks; a floor offers some or all of them

DEFAULTS = {
    "hold_minutes": 10,  # how long seats are held while the customer pays
    "slot_minutes": 30,  # hourly bookings start on these boundaries
    "min_duration_minutes": 60,
    "max_advance_days": 90,
    "free_cancellation_hours": 24,  # full refund when cancelled at least this long before the start
    "late_cancellation_refund_percent": 0,  # refund when cancelled later than that (but before the start)
    "max_seats_per_booking": 10,
    "max_recurrence": 30,
    "checkin_early_minutes": 30,  # QR check-in opens this long before the start
}

# Whole-day periods, booked from a start date (midnight to midnight, branch-local).
PERIOD_UNITS = ("day", "week", "month", "quarter", "halfyear")
UNIT_LABELS = {"hour": "Hourly", "day": "Daily", "week": "Weekly", "month": "Monthly", "quarter": "Quarterly",
               "halfyear": "Half-yearly"}
UNITS = (*BOOKING_UNITS, "custom")


class ScheduleError(Exception):
    def __init__(self, message: str, field: str = "start"):
        super().__init__(message)
        self.field = field


LIMITS = {"late_cancellation_refund_percent": 100, "slot_minutes": 240, "hold_minutes": 120}
NON_ZERO = ("slot_minutes", "hold_minutes", "max_seats_per_booking")


def clean_policy(data) -> tuple[dict, dict]:
    """Validate submitted policy values. Returns (clean values, field errors)."""
    if not isinstance(data, dict):
        return {}, {"policy": ["Send an object of policy values."]}
    errors, clean = {}, {}
    for key, value in data.items():
        if key not in DEFAULTS:
            errors[key] = ["Unknown setting."]
        elif not isinstance(value, int) or isinstance(value, bool) or value < 0:
            errors[key] = ["Use a whole number of 0 or more."]
        elif value > LIMITS.get(key, 100000):
            errors[key] = [f"At most {LIMITS[key]}."]
        elif key in NON_ZERO and value == 0:
            errors[key] = ["Must be at least 1."]
        else:
            clean[key] = value
    return clean, errors


def _overlay(base: dict, value) -> dict:
    merged = dict(base)
    if isinstance(value, dict):
        for key, v in value.items():
            if key in DEFAULTS and isinstance(v, (int, float)) and not isinstance(v, bool) and v >= 0:
                merged[key] = int(v)
    return merged


def organization_policy(organization_id) -> dict:
    """Built-in defaults overlaid with the organization's own defaults."""
    from apps.organizations.models import OrganizationSetting

    setting = OrganizationSetting.objects.filter(organization_id=organization_id, key="booking_policy").first()
    return _overlay(DEFAULTS, setting.value if setting else None)


def policy_for(branch) -> dict:
    """Effective policy: built-in defaults → organization defaults → branch overrides."""
    setting = BranchSetting.objects.filter(branch=branch, key="booking_policy").first()
    return _overlay(organization_policy(branch.organization_id), setting.value if setting else None)


def tz_for(branch) -> zoneinfo.ZoneInfo:
    return zoneinfo.ZoneInfo(branch.timezone)


def add_months(d: date, months: int) -> date:
    month_index = d.month - 1 + months
    year = d.year + month_index // 12
    month = month_index % 12 + 1
    return date(year, month, min(d.day, calendar.monthrange(year, month)[1]))


def local_midnight(d: date, tz) -> datetime:
    return datetime.combine(d, time.min, tzinfo=tz)


@dataclass
class Schedule:
    unit: str  # requested unit (custom included)
    pricing_unit: str  # unit used for pricing (custom → hour)
    quantity: int
    periods: list[tuple[datetime, datetime]]
    units_per_period: list[int]

    @property
    def starts_at(self) -> datetime:
        return min(p[0] for p in self.periods)

    @property
    def ends_at(self) -> datetime:
        return max(p[1] for p in self.periods)


def _check_hours(branch, start: datetime, end: datetime) -> None:
    """Same-day bookings must fit inside the branch's opening hours (if hours are configured)."""
    tz = tz_for(branch)
    ls, le = start.astimezone(tz), end.astimezone(tz)
    hours = {h.weekday: h for h in OperatingHours.objects.filter(branch=branch)}
    if not hours:
        return  # no hours published: the branch is treated as always open
    day = hours.get(ls.weekday())
    label = ls.strftime("%A %d %b")
    if day is None or day.is_closed:
        raise ScheduleError(f"The center is closed on {label}.")
    end_is_midnight = le.time() == time.min and le.date() == ls.date() + timedelta(days=1)
    if le.date() != ls.date() and not end_is_midnight:
        raise ScheduleError("Hourly bookings must start and end on the same day.", "quantity")
    closes = day.closes_at
    if ls.time() < day.opens_at or (end_is_midnight and closes != time(23, 59)) or (
            not end_is_midnight and le.time() > closes):
        raise ScheduleError(
            f"On {label} the center is open {day.opens_at:%H:%M}–{closes:%H:%M}. Choose a time inside those hours."
        )


def build_schedule(branch, *, start: datetime, unit: str, quantity: int = 1, end: datetime | None = None,
                   recurrence: dict | None = None, now: datetime | None = None,
                   check_hours: bool = True) -> Schedule:
    if unit not in UNITS:
        raise ScheduleError(f"Unknown duration unit '{unit}'.", "duration_unit")
    now = now or timezone.now()
    policy = policy_for(branch)
    tz = tz_for(branch)
    if timezone.is_naive(start):
        start = start.replace(tzinfo=tz)  # naive input means branch-local time
    if end is not None and timezone.is_naive(end):
        end = end.replace(tzinfo=tz)
    if quantity < 1 or quantity > 366:
        raise ScheduleError("Quantity must be between 1 and 366.", "quantity")

    slot = policy["slot_minutes"] or 1
    if unit in ("hour", "custom"):
        local = start.astimezone(tz)
        if local.second or local.microsecond or local.minute % slot:
            raise ScheduleError(f"Start times must be on a {slot}-minute boundary.")
        if unit == "hour":
            end = start + timedelta(hours=quantity)
        elif end is None:
            raise ScheduleError("An end time is required for a custom range.", "end")
        else:
            le = end.astimezone(tz)
            if le.second or le.microsecond or le.minute % slot:
                raise ScheduleError(f"End times must be on a {slot}-minute boundary.", "end")
        minutes = (end - start).total_seconds() / 60
        if minutes < policy["min_duration_minutes"]:
            raise ScheduleError(f"The minimum booking is {policy['min_duration_minutes']} minutes.", "end")
        if start < now - timedelta(minutes=slot):
            raise ScheduleError("The start time is in the past.")
        base = [(start, end)]
        units = [quantity if unit == "hour" else math.ceil(minutes / 60)]
        pricing_unit = "hour"
    else:
        first = start.astimezone(tz).date()
        if first < now.astimezone(tz).date():
            raise ScheduleError("The start date is in the past.")
        last = {
            "day": lambda: first + timedelta(days=quantity),
            "week": lambda: first + timedelta(weeks=quantity),
            "month": lambda: add_months(first, quantity),
            "quarter": lambda: add_months(first, 3 * quantity),
            "halfyear": lambda: add_months(first, 6 * quantity),
        }[unit]()
        base = [(local_midnight(first, tz), local_midnight(last, tz))]
        units = [quantity]
        pricing_unit = unit
        if recurrence:
            raise ScheduleError("Recurrence is only available for hourly or custom bookings.", "recurrence")

    if base[0][0] > now + timedelta(days=policy["max_advance_days"]):
        raise ScheduleError(f"Bookings can be made at most {policy['max_advance_days']} days in advance.")

    periods, per = list(base), list(units)
    if recurrence:
        freq = recurrence.get("frequency")
        count = int(recurrence.get("count") or 1)
        if freq not in ("daily", "weekly"):
            raise ScheduleError("Recurrence frequency must be 'daily' or 'weekly'.", "recurrence")
        if not 1 <= count <= policy["max_recurrence"]:
            raise ScheduleError(f"Recurrence count must be between 1 and {policy['max_recurrence']}.", "recurrence")
        step = 1 if freq == "daily" else 7
        s0, e0 = base[0]
        for i in range(1, count):
            # Shift in local time so DST changes keep the same wall-clock time.
            ls = (s0.astimezone(tz).replace(tzinfo=None) + timedelta(days=step * i)).replace(tzinfo=tz)
            le = (e0.astimezone(tz).replace(tzinfo=None) + timedelta(days=step * i)).replace(tzinfo=tz)
            periods.append((ls, le))
            per.append(units[0])
        if periods[-1][0] > now + timedelta(days=policy["max_advance_days"]):
            raise ScheduleError("The last occurrence is too far in advance.", "recurrence")

    if check_hours and unit in ("hour", "custom"):
        for s, e in periods:
            if (e - s) <= timedelta(hours=24):
                _check_hours(branch, s, e)
    periods = [(s.astimezone(dt_timezone.utc), e.astimezone(dt_timezone.utc)) for s, e in periods]
    return Schedule(unit=unit, pricing_unit=pricing_unit, quantity=quantity, periods=periods, units_per_period=per)


def refund_percent_for_cancellation(branch, starts_at: datetime, now: datetime | None = None) -> int:
    """Customer cancellation refund: 100 % early, the late percentage closer to the start, 0 after it."""
    now = now or timezone.now()
    policy = policy_for(branch)
    if now >= starts_at:
        return 0
    if starts_at - now >= timedelta(hours=policy["free_cancellation_hours"]):
        return 100
    return policy["late_cancellation_refund_percent"]
