"""Extension points other modules register into, keeping `layouts` independent of them.

* Seat-removal guards: when publishing would remove seats, each guard returns human-readable
  conflicts (e.g. "A03 has 2 future bookings"). The bookings/availability module (M4) registers one.
* Template-usage checks: events (M7) register a check so templates used by events cannot be deleted.

Until those modules exist there are no reservations or events, so no guard has anything to report.
"""

from collections.abc import Callable, Iterable

SeatRemovalGuard = Callable[[Iterable], list[str]]
TemplateUsageCheck = Callable[[object], bool]

_seat_removal_guards: list[SeatRemovalGuard] = []
_template_usage_checks: list[TemplateUsageCheck] = []


def register_seat_removal_guard(guard: SeatRemovalGuard) -> None:
    if guard not in _seat_removal_guards:
        _seat_removal_guards.append(guard)


def register_template_usage_check(check: TemplateUsageCheck) -> None:
    if check not in _template_usage_checks:
        _template_usage_checks.append(check)


def check_seat_removal(seats) -> list[str]:
    seats = list(seats)
    if not seats:
        return []
    conflicts: list[str] = []
    for guard in _seat_removal_guards:
        conflicts.extend(guard(seats))
    return conflicts


def template_in_use(template) -> bool:
    return any(check(template) for check in _template_usage_checks)
