"""Registry of things that can be paid for. Bookings, memberships and event registrations each
register an adapter, so payments never import those apps (and they never touch payment rows)."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from decimal import Decimal


class PayableError(Exception):
    pass


class PayableLost(PayableError):
    """The thing being paid for can no longer be fulfilled (e.g. the seat hold lapsed and was taken).
    The payment is refunded automatically."""


@dataclass
class PayableInfo:
    organization_id: object
    branch_id: object
    user_id: object
    amount: Decimal
    currency: str
    title: str
    payable: bool
    reason: str = ""
    lines: list[dict] = field(default_factory=list)  # invoice lines: {description, quantity, unit_price, amount, tax}
    subtotal: Decimal = Decimal("0")
    discount: Decimal = Decimal("0")
    tax: Decimal = Decimal("0")


@dataclass
class PayableAdapter:
    kind: str
    load: Callable[[object], object | None]
    describe: Callable[[object], PayableInfo]
    on_pending: Callable[[object, object], None]  # (obj, payment): e.g. extend the seat hold
    on_captured: Callable[[object, object], None]  # raise PayableLost if it cannot be fulfilled
    on_failed: Callable[[object, object], None]
    on_refunded: Callable[[object, object], None]  # payment refunded (partly or fully)


_registry: dict[str, PayableAdapter] = {}


def register(adapter: PayableAdapter) -> None:
    _registry[adapter.kind] = adapter


def get(kind: str) -> PayableAdapter:
    try:
        return _registry[kind]
    except KeyError as exc:
        raise PayableError(f"Unknown payable type '{kind}'.") from exc


def kinds() -> list[str]:
    return sorted(_registry)
