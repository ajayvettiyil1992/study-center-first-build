"""Availability service: the only module that writes `SeatAllocation` (D4/D5).

* `claim()` inserts allocations atomically. Expired holds on the requested seats are released
  first, under row locks. Application checks produce friendly conflicts; the GiST exclusion
  constraint is the guarantee if two transactions race.
* `room_availability()` reports per-seat status for a period.
* `find_free_seats()` implements the allocation strategies (first-fit, premium-first, zone-cluster).
* Listeners registered with `on_change()` run after commit with the affected room ids
  (the real-time module broadcasts seat status from there).
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from datetime import datetime

from django.db import IntegrityError, transaction
from django.db.backends.postgresql.psycopg_any import DateTimeTZRange
from django.db.models import Q
from django.utils import timezone

from apps.spaces.models import Room, Seat

from .models import SeatAllocation

Kind = SeatAllocation.Kind
Period = tuple[datetime, datetime]


class AvailabilityError(Exception):
    pass


class SeatUnavailable(AvailabilityError):
    """One or more seats are already claimed (or not bookable) for the requested time."""

    def __init__(self, conflicts: list[dict]):
        self.conflicts = conflicts
        numbers = ", ".join(sorted({c["seat_number"] for c in conflicts})[:10])
        super().__init__(f"These seats are not available for the selected time: {numbers}.")


# ── change listeners (real-time projection, D13) ─────────────────────────
_listeners: list[Callable[[set], None]] = []


def on_change(listener: Callable[[set], None]) -> None:
    if listener not in _listeners:
        _listeners.append(listener)


def _notify(room_ids: Iterable) -> None:
    ids = {str(r) for r in room_ids if r}
    if not ids:
        return

    def run():
        for listener in list(_listeners):
            try:
                listener(ids)
            except Exception:  # noqa: BLE001 - a broadcast failure must never break a booking
                import logging

                logging.getLogger(__name__).exception("availability listener failed")

    transaction.on_commit(run)


# ── helpers ──────────────────────────────────────────────────────────────
def make_range(start: datetime, end: datetime) -> DateTimeTZRange:
    if end <= start:
        raise AvailabilityError("The end time must be after the start time.")
    return DateTimeTZRange(start, end, "[)")


def live_q(now: datetime | None = None) -> Q:
    """Active allocations that still block the seat (holds past their expiry no longer do)."""
    now = now or timezone.now()
    return Q(is_active=True) & (~Q(kind=Kind.HOLD) | Q(expires_at__gt=now))


def overlapping(seat_ids: Iterable, start: datetime, end: datetime, now=None):
    return SeatAllocation.objects.filter(seat_id__in=list(seat_ids), period__overlap=make_range(start, end)).filter(
        live_q(now)
    )


def _release_expired_holds_for(seat_ids: list) -> int:
    now = timezone.now()
    ids = list(
        SeatAllocation.objects.select_for_update(skip_locked=False)
        .filter(seat_id__in=seat_ids, kind=Kind.HOLD, is_active=True, expires_at__lte=now)
        .values_list("id", flat=True)
    )
    if ids:
        SeatAllocation.objects.filter(id__in=ids).update(is_active=False, released_at=now, release_reason="expired")
    return len(ids)


@dataclass(frozen=True)
class ClaimRequest:
    seat: Seat
    start: datetime
    end: datetime


def claim(
    requests: list[ClaimRequest],
    kind: str,
    *,
    user=None,
    expires_at: datetime | None = None,
    source_type: str = "",
    source_id=None,
    note: str = "",
    allow_unbookable: bool = False,
) -> list[SeatAllocation]:
    """Claim every (seat, period) or nothing. Raises SeatUnavailable listing the conflicts."""
    if not requests:
        return []
    if kind == Kind.HOLD and expires_at is None:
        raise AvailabilityError("Holds need an expiry time.")
    seat_ids = sorted({r.seat.id for r in requests}, key=str)
    with transaction.atomic():
        # Lock the seats in a stable order: concurrent claims for the same seats queue here and
        # see each other's rows; the exclusion constraint still guards any path that skips this.
        seats = {s.id: s for s in Seat.objects.select_for_update().filter(id__in=seat_ids).order_by("id")}
        _release_expired_holds_for(seat_ids)
        conflicts: list[dict] = []
        for r in requests:
            seat = seats.get(r.seat.id)
            if seat is None or (not allow_unbookable and not seat.is_bookable):
                conflicts.append({"seat": str(r.seat.id), "seat_number": r.seat.seat_number, "reason": "not_bookable"})
        # Requests in the same call must not overlap each other either.
        by_seat: dict = defaultdict(list)
        for r in requests:
            for other_start, other_end in by_seat[r.seat.id]:
                if r.start < other_end and other_start < r.end:
                    conflicts.append({"seat": str(r.seat.id), "seat_number": r.seat.seat_number,
                                      "reason": "duplicate_in_request"})
            by_seat[r.seat.id].append((r.start, r.end))
        for r in requests:
            clash = overlapping([r.seat.id], r.start, r.end).first()
            if clash is not None:
                conflicts.append({"seat": str(r.seat.id), "seat_number": r.seat.seat_number, "reason": clash.kind,
                                  "start": clash.start.isoformat(), "end": clash.end.isoformat()})
        if conflicts:
            raise SeatUnavailable(conflicts)
        rows = [
            SeatAllocation(
                seat=r.seat, room_id=r.seat.room_id, branch_id=r.seat.branch_id, period=make_range(r.start, r.end),
                kind=kind, expires_at=expires_at if kind == Kind.HOLD else None, user=user,
                source_type=source_type, source_id=source_id, note=note,
            )
            for r in requests
        ]
        try:
            with transaction.atomic():
                created = SeatAllocation.objects.bulk_create(rows)
        except IntegrityError as exc:  # exclusion constraint: a racing transaction won
            raise SeatUnavailable(
                [{"seat": str(r.seat.id), "seat_number": r.seat.seat_number, "reason": "taken"} for r in requests]
            ) from exc
    _notify({r.seat.room_id for r in requests})
    return created


def release(allocations, reason: str) -> int:
    """Deactivate allocations (a queryset or iterable). Released rows are kept for history."""
    ids = [a.id for a in allocations] if not hasattr(allocations, "values_list") else list(
        allocations.values_list("id", flat=True))
    if not ids:
        return 0
    qs = SeatAllocation.objects.filter(id__in=ids, is_active=True)
    rooms = set(qs.values_list("room_id", flat=True))
    n = qs.update(is_active=False, released_at=timezone.now(), release_reason=reason[:32])
    _notify(rooms)
    return n


def release_from(allocations, moment: datetime, reason: str) -> None:
    """Free the remainder of allocations from `moment` on (e.g. cancelling a running booking).

    Allocations that have not started are released; running ones are shortened to end at `moment`.
    """
    rooms = set()
    with transaction.atomic():
        for a in SeatAllocation.objects.select_for_update().filter(id__in=[x.id for x in allocations], is_active=True):
            rooms.add(a.room_id)
            if a.start >= moment:
                a.is_active, a.released_at, a.release_reason = False, timezone.now(), reason[:32]
                a.save(update_fields=["is_active", "released_at", "release_reason", "updated_at"])
            elif a.end > moment:
                a.period = make_range(a.start, moment)
                a.note = (a.note + f" (shortened: {reason})")[:255]
                a.save(update_fields=["period", "note", "updated_at"])
    _notify(rooms)


def convert(allocations, kind: str) -> int:
    """Turn holds into firm claims (e.g. after payment). Returns the number converted."""
    qs = SeatAllocation.objects.filter(id__in=[a.id for a in allocations], is_active=True)
    rooms = set(qs.values_list("room_id", flat=True))
    n = qs.update(kind=kind, expires_at=None)
    _notify(rooms)
    return n


def extend_holds(allocations, until: datetime) -> int:
    return SeatAllocation.objects.filter(
        id__in=[a.id for a in allocations], is_active=True, kind=Kind.HOLD
    ).update(expires_at=until)


def resize(allocation: SeatAllocation, start: datetime, end: datetime) -> SeatAllocation:
    """Change an allocation's period (e.g. extend a membership seat). Raises SeatUnavailable."""
    with transaction.atomic():
        a = SeatAllocation.objects.select_for_update().get(pk=allocation.pk)
        clash = overlapping([a.seat_id], start, end).exclude(pk=a.pk).first()
        if clash:
            raise SeatUnavailable([{"seat": str(a.seat_id), "seat_number": a.seat.seat_number, "reason": clash.kind}])
        a.period = make_range(start, end)
        try:
            with transaction.atomic():
                a.save(update_fields=["period", "updated_at"])
        except IntegrityError as exc:
            raise SeatUnavailable([{"seat": str(a.seat_id), "seat_number": a.seat.seat_number,
                                    "reason": "taken"}]) from exc
    _notify({a.room_id})
    return a


def release_expired_holds() -> int:
    """Periodic task body: release every hold past its expiry."""
    now = timezone.now()
    qs = SeatAllocation.objects.filter(kind=Kind.HOLD, is_active=True, expires_at__lte=now)
    rooms = set(qs.values_list("room_id", flat=True))
    n = qs.update(is_active=False, released_at=now, release_reason="expired")
    _notify(rooms)
    return n


def future_claims(seats: Iterable[Seat], now=None) -> dict:
    """seat_id → number of live allocations that end in the future (used by the layout removal guard)."""
    now = now or timezone.now()
    counts: dict = defaultdict(int)
    qs = SeatAllocation.objects.filter(seat__in=list(seats), period__endswith__gt=now).filter(live_q(now))
    for seat_id in qs.values_list("seat_id", flat=True):
        counts[seat_id] += 1
    return counts


# ── queries ──────────────────────────────────────────────────────────────
STATUS_AVAILABLE = "available"
STATUS_OCCUPIED = "occupied"
STATUS_HELD = "held"
STATUS_UNAVAILABLE = "unavailable"
STATUS_MINE = "mine"
STATUS_EVENT = "event"


def room_availability(room: Room, start: datetime, end: datetime, user=None) -> dict:
    seats = list(Seat.objects.filter(room=room).select_related("category", "zone").order_by("seat_number"))
    allocations = overlapping([s.id for s in seats], start, end)
    by_seat: dict = defaultdict(list)
    for a in allocations:
        by_seat[a.seat_id].append(a)
    out, counts = [], defaultdict(int)
    uid = getattr(user, "id", None) if user is not None and user.is_authenticated else None
    for s in seats:
        claims = by_seat.get(s.id, [])
        if not s.is_bookable:
            status = STATUS_UNAVAILABLE
        elif not claims:
            status = STATUS_AVAILABLE
        elif uid and all(a.user_id == uid for a in claims):
            status = STATUS_MINE
        elif any(a.kind == Kind.EVENT for a in claims):
            status = STATUS_EVENT
        elif any(a.kind == Kind.MAINTENANCE for a in claims):
            status = STATUS_UNAVAILABLE
        elif all(a.kind == Kind.HOLD for a in claims):
            status = STATUS_HELD
        else:
            status = STATUS_OCCUPIED
        counts[status] += 1
        out.append({
            "id": str(s.id), "layout_key": s.layout_key, "seat_number": s.seat_number, "status": status,
            "category": s.category.code, "category_name": s.category.name, "is_premium": s.category.is_premium,
            "tier": s.tier, "zone": s.zone.code if s.zone_id else None, "has_power_socket": s.has_power_socket,
        })
    return {"room": str(room.id), "start": start, "end": end, "seats": out, "counts": dict(counts)}


STRATEGIES = ("first_fit", "premium_first", "zone_cluster")


def _free_seats(base_qs, periods: list[Period]):
    seats = [s for s in base_qs if s.is_bookable]
    if not seats:
        return []
    busy = set()
    for start, end in periods:
        busy |= set(overlapping([s.id for s in seats], start, end).values_list("seat_id", flat=True))
    return [s for s in seats if s.id not in busy]


def find_free_seats(
    *, rooms, periods: list[Period], count: int, strategy: str = "first_fit", category: str | None = None,
    zone: str | None = None,
) -> list[Seat]:
    """Pick `count` seats free for every period. Returns [] if not enough are free.

    * first_fit: room order, then seat number.
    * premium_first: premium tier/category seats first, then the rest.
    * zone_cluster: keep the group together: a single zone (or room) with enough free seats,
      choosing seats that are closest to each other on the floor plan.
    """
    if strategy not in STRATEGIES:
        raise AvailabilityError(f"Unknown strategy '{strategy}'.")
    qs = Seat.objects.filter(room__in=rooms, room__status=Room.Status.ACTIVE).select_related("category", "zone")
    if category:
        qs = qs.filter(category__code=category)
    if zone:
        qs = qs.filter(zone__code=zone)
    free = _free_seats(qs.order_by("room__floor__level", "room__number", "seat_number"), periods)
    if len(free) < count:
        return []
    if strategy == "first_fit":
        return free[:count]
    if strategy == "premium_first":
        ranked = sorted(free, key=lambda s: (not (s.tier == Seat.Tier.PREMIUM or s.category.is_premium),))
        return ranked[:count]
    # zone_cluster
    groups: dict = defaultdict(list)
    for s in free:
        groups[(s.room_id, s.zone_id)].append(s)
    candidates = [g for g in groups.values() if len(g) >= count]
    if not candidates:  # fall back to the room level
        by_room: dict = defaultdict(list)
        for s in free:
            by_room[s.room_id].append(s)
        candidates = [g for g in by_room.values() if len(g) >= count]
    if not candidates:
        return free[:count]

    def cluster(group):
        # Greedy nearest-neighbour cluster from each start seat; keep the most compact.
        best, best_cost = None, None
        for anchor in group:
            ax, ay = float(anchor.x), float(anchor.y)
            chosen = sorted(group, key=lambda s: (float(s.x) - ax) ** 2 + (float(s.y) - ay) ** 2)[:count]
            cost = sum((float(s.x) - ax) ** 2 + (float(s.y) - ay) ** 2 for s in chosen)
            if best_cost is None or cost < best_cost:
                best, best_cost = chosen, cost
        return best, best_cost

    results = [cluster(g) for g in candidates]
    chosen, _ = min(results, key=lambda r: r[1])
    return sorted(chosen, key=lambda s: s.seat_number)
