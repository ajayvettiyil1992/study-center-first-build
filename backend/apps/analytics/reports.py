"""Read-only reporting queries. Every function receives an already-scoped branch queryset.

Days are computed in the report timezone (the branch's timezone when one branch is selected).
Occupancy = claimed seat-hours ÷ available seat-hours, where available hours come from the branch's
operating hours (24 h when none are published) and claims are bookings, assigned-seat memberships and
event blocks (holds and maintenance are excluded).
"""

from __future__ import annotations

import zoneinfo
from collections import defaultdict
from datetime import date, datetime, time, timedelta
from decimal import Decimal

from django.db.models import Count, Q, Sum
from django.db.models.functions import TruncDate

from apps.attendance.models import CheckInRecord
from apps.availability.models import SeatAllocation
from apps.availability.services import make_range
from apps.bookings.models import Booking, BookingItem
from apps.branches.models import OperatingHours
from apps.events.models import Event, EventRegistration
from apps.memberships.models import Membership
from apps.payments.models import Payment, Refund
from apps.spaces.models import Seat

ZERO = Decimal("0.00")
CLAIM_KINDS = [SeatAllocation.Kind.BOOKING, SeatAllocation.Kind.MEMBERSHIP, SeatAllocation.Kind.EVENT]


class Window:
    def __init__(self, start: date, end: date, tz: zoneinfo.ZoneInfo):
        self.start_date, self.end_date, self.tz = start, end, tz
        self.start = datetime.combine(start, time.min, tzinfo=tz)
        self.end = datetime.combine(end + timedelta(days=1), time.min, tzinfo=tz)

    def days(self) -> list[date]:
        return [self.start_date + timedelta(days=i) for i in range((self.end_date - self.start_date).days + 1)]


def _money(v) -> str:
    return str((v or ZERO).quantize(Decimal("0.01")))


def revenue(branches, w: Window) -> dict:
    pay = Payment.objects.filter(branch__in=branches, captured_at__gte=w.start, captured_at__lt=w.end,
                                 status__in=["captured", "partially_refunded", "refunded"])
    ref = Refund.objects.filter(payment__branch__in=branches, status="processed", processed_at__gte=w.start,
                                processed_at__lt=w.end)
    by_day = defaultdict(lambda: {"gross": ZERO, "refunds": ZERO})
    for row in pay.annotate(d=TruncDate("captured_at", tzinfo=w.tz)).values("d").annotate(s=Sum("amount")):
        by_day[row["d"]]["gross"] = row["s"]
    for row in ref.annotate(d=TruncDate("processed_at", tzinfo=w.tz)).values("d").annotate(s=Sum("amount")):
        by_day[row["d"]]["refunds"] = row["s"]
    rows = [{"date": d.isoformat(), "gross": _money(by_day[d]["gross"]), "refunds": _money(by_day[d]["refunds"]),
             "net": _money(by_day[d]["gross"] - by_day[d]["refunds"])} for d in w.days()]
    gross = pay.aggregate(s=Sum("amount"))["s"] or ZERO
    refunds = ref.aggregate(s=Sum("amount"))["s"] or ZERO
    by_type = [{"type": r["payable_type"], "amount": _money(r["s"]), "count": r["n"]}
               for r in pay.values("payable_type").annotate(s=Sum("amount"), n=Count("id")).order_by("-s")]
    by_method = [{"method": r["method"], "amount": _money(r["s"]), "count": r["n"]}
                 for r in pay.values("method").annotate(s=Sum("amount"), n=Count("id")).order_by("-s")]
    return {"totals": {"gross": _money(gross), "refunds": _money(refunds), "net": _money(gross - refunds),
                       "payments": pay.count()},
            "by_type": by_type, "by_method": by_method, "rows": rows}


def _open_hours(branches) -> dict:
    """branch_id → {weekday: open hours}; branches without published hours are open 24 h."""
    out: dict = defaultdict(dict)
    for h in OperatingHours.objects.filter(branch__in=branches):
        if h.is_closed or not h.opens_at:
            out[h.branch_id][h.weekday] = (None, None)
        else:
            out[h.branch_id][h.weekday] = (h.opens_at, h.closes_at)
    return out


def _day_window(d: date, hours: dict, tz) -> tuple[datetime, datetime] | None:
    if not hours:
        return datetime.combine(d, time.min, tzinfo=tz), datetime.combine(d + timedelta(days=1), time.min, tzinfo=tz)
    opens, closes = hours.get(d.weekday(), (None, None))
    if opens is None:
        return None
    return datetime.combine(d, opens, tzinfo=tz), datetime.combine(d, closes, tzinfo=tz)


def _overlap(a0, a1, b0, b1) -> float:
    s, e = max(a0, b0), min(a1, b1)
    return max(0.0, (e - s).total_seconds() / 3600)


def occupancy(branches, w: Window) -> dict:
    seats = list(Seat.objects.filter(branch__in=branches, is_active=True).select_related("room", "branch"))
    hours = _open_hours(branches)
    allocations = SeatAllocation.objects.filter(seat__in=seats, kind__in=CLAIM_KINDS, is_active=True,
                                                period__overlap=make_range(w.start, w.end))
    by_seat = defaultdict(list)
    for a in allocations:
        by_seat[a.seat_id].append(a)
    day_avail, day_used = defaultdict(float), defaultdict(float)
    room_avail, room_used, seat_used = defaultdict(float), defaultdict(float), defaultdict(float)
    tz_cache: dict = {}
    for s in seats:
        tz = tz_cache.setdefault(s.branch_id, zoneinfo.ZoneInfo(s.branch.timezone))
        for d in w.days():
            win = _day_window(d, hours.get(s.branch_id, {}), tz)
            if win is None:
                continue
            avail = (win[1] - win[0]).total_seconds() / 3600
            used = min(avail, sum(_overlap(a.start, a.end, *win) for a in by_seat.get(s.id, [])))
            day_avail[d] += avail
            day_used[d] += used
            room_avail[s.room_id] += avail
            room_used[s.room_id] += used
            seat_used[s.id] += used
    rows = [{"date": d.isoformat(), "seat_hours_available": round(day_avail[d], 1),
             "seat_hours_used": round(day_used[d], 1),
             "occupancy_percent": round(100 * day_used[d] / day_avail[d], 1) if day_avail[d] else 0.0}
            for d in w.days()]
    rooms = {s.room_id: s.room for s in seats}
    by_room = sorted(({"room": str(r.id), "label": f"{r.number} · {r.name}", "branch": r.branch.name,
                       "seat_hours_used": round(room_used[r.id], 1),
                       "utilisation_percent": round(100 * room_used[r.id] / room_avail[r.id], 1)
                       if room_avail[r.id] else 0.0} for r in rooms.values()),
                     key=lambda x: -x["utilisation_percent"])
    by_id = {s.id: s for s in seats}
    popular = [{"seat": str(sid), "seat_number": by_id[sid].seat_number, "room": by_id[sid].room.number,
                "hours": round(h, 1)} for sid, h in sorted(seat_used.items(), key=lambda kv: -kv[1])[:10] if h > 0]
    total_avail, total_used = sum(day_avail.values()), sum(day_used.values())
    return {"totals": {"seats": len(seats), "seat_hours_available": round(total_avail, 1),
                       "seat_hours_used": round(total_used, 1),
                       "occupancy_percent": round(100 * total_used / total_avail, 1) if total_avail else 0.0},
            "by_room": by_room, "popular_seats": popular, "rows": rows}


def bookings(branches, w: Window) -> dict:
    qs = Booking.objects.filter(branch__in=branches, created_at__gte=w.start, created_at__lt=w.end)
    status = dict(qs.values_list("status").annotate(n=Count("id")))
    total = sum(status.values())
    finished = sum(status.get(s, 0) for s in ("confirmed", "completed", "cancelled"))
    by_day = {r["d"]: r for r in qs.annotate(d=TruncDate("created_at", tzinfo=w.tz)).values("d").annotate(
        n=Count("id"), cancelled=Count("id", filter=Q(status="cancelled")),
        confirmed=Count("id", filter=Q(status__in=["confirmed", "completed"])))}
    rows = [{"date": d.isoformat(), "bookings": by_day.get(d, {}).get("n", 0),
             "confirmed": by_day.get(d, {}).get("confirmed", 0), "cancelled": by_day.get(d, {}).get("cancelled", 0)}
            for d in w.days()]
    by_unit = [{"unit": r["duration_unit"], "count": r["n"]}
               for r in qs.values("duration_unit").annotate(n=Count("id")).order_by("-n")]
    renewals = qs.filter(relation="renewal").count()
    extensions = qs.filter(relation="extension").count()
    return {"totals": {"bookings": total, "by_status": status,
                       "cancellation_rate_percent": round(100 * status.get("cancelled", 0) / finished, 1)
                       if finished else 0.0,
                       "renewals": renewals, "extensions": extensions,
                       "seats_booked": BookingItem.objects.filter(booking__in=qs.filter(
                           status__in=["confirmed", "completed"])).count()},
            "by_unit": by_unit, "rows": rows}


def memberships(branches, w: Window) -> dict:
    qs = Membership.objects.filter(branch__in=branches)
    new = qs.filter(created_at__gte=w.start, created_at__lt=w.end).exclude(status="pending_payment")
    ended = qs.filter(ends_at__gte=w.start, ends_at__lt=w.end, status__in=["expired", "active"])
    renewed = ended.filter(renewals__status__in=["active", "paused", "expired"]).distinct().count()
    by_plan = [{"plan": r["plan__name"], "active": r["active"], "new": r["new"]} for r in qs.values(
        "plan__name").annotate(active=Count("id", filter=Q(status="active")),
                               new=Count("id", filter=Q(created_at__gte=w.start, created_at__lt=w.end)
                                         & ~Q(status="pending_payment"))).order_by("-active")]
    rows = [{"plan": p["plan"], "active": p["active"], "new_in_period": p["new"]} for p in by_plan]
    return {"totals": {"active": qs.filter(status="active").count(), "paused": qs.filter(status="paused").count(),
                       "new": new.count(), "renewals": new.filter(renewed_from__isnull=False).count(),
                       "ending_in_period": ended.count(),
                       "renewal_rate_percent": round(100 * renewed / ended.count(), 1) if ended.count() else 0.0},
            "by_plan": by_plan, "rows": rows}


def events(branches, w: Window) -> dict:
    qs = Event.objects.filter(branch__in=branches, starts_at__gte=w.start, starts_at__lt=w.end).select_related(
        "room")
    regs = EventRegistration.objects.filter(event__in=qs)
    confirmed = dict(regs.filter(status="confirmed").values_list("event").annotate(n=Count("id")))
    attended = dict(CheckInRecord.objects.filter(registration__event__in=qs).values_list(
        "registration__event").annotate(n=Count("registration", distinct=True)))
    revenue_by_event = dict(Payment.objects.filter(payable_type="event_registration", payable_id__in=regs.values(
        "id"), status__in=["captured", "partially_refunded"]).values_list("payable_id").annotate(s=Sum("amount")))
    reg_event = dict(regs.values_list("id", "event_id"))
    money_by_event = defaultdict(lambda: ZERO)
    for reg_id, amount in revenue_by_event.items():
        money_by_event[reg_event.get(reg_id)] += amount
    rows = [{"event": str(e.id), "title": e.title, "starts_at": e.starts_at.isoformat(), "status": e.status,
             "room": e.room.number, "capacity": e.capacity, "registered": confirmed.get(e.id, 0),
             "attended": attended.get(e.id, 0), "revenue": _money(money_by_event[e.id])} for e in qs]
    return {"totals": {"events": qs.count(), "registrations": sum(confirmed.values()),
                       "attended": sum(attended.values()),
                       "attendance_rate_percent": round(100 * sum(attended.values()) / sum(confirmed.values()), 1)
                       if sum(confirmed.values()) else 0.0},
            "rows": rows}


def branches_summary(branches, w: Window) -> dict:
    """Consolidated multi-branch view (WF11)."""
    rows = []
    for b in branches.order_by("name"):
        single = branches.filter(pk=b.pk)
        rev = revenue(single, w)["totals"]
        occ = occupancy(single, w)["totals"]
        bk = bookings(single, w)["totals"]
        rows.append({"branch": str(b.id), "name": b.name, "city": b.city, "net_revenue": rev["net"],
                     "bookings": bk["bookings"], "occupancy_percent": occ["occupancy_percent"],
                     "active_memberships": Membership.objects.filter(branch=b, status="active").count(),
                     "events": Event.objects.filter(branch=b, starts_at__gte=w.start, starts_at__lt=w.end).count()})
    return {"rows": rows}
