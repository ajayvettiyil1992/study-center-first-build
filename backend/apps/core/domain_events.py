"""Tiny in-process domain event bus.

Business modules `emit()` facts ("booking.confirmed", "payment.captured", …) without knowing who
listens. Handlers run **after the surrounding transaction commits**, so a rolled-back change never
sends an email. Handler failures are logged and never break the business operation.
"""

import logging
from collections import defaultdict
from collections.abc import Callable

from django.db import transaction

log = logging.getLogger(__name__)
_handlers: dict[str, list[Callable[..., None]]] = defaultdict(list)


def subscribe(name: str, handler: Callable[..., None]) -> None:
    if handler not in _handlers[name]:
        _handlers[name].append(handler)


def emit(name: str, **payload) -> None:
    handlers = list(_handlers.get(name, ()))
    if not handlers:
        return

    def run():
        for handler in handlers:
            try:
                handler(**payload)
            except Exception:  # noqa: BLE001
                log.exception("domain event handler failed: %s", name)

    transaction.on_commit(run)
