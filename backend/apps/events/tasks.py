from celery import shared_task

from . import services


@shared_task(name="events.advance")
def advance() -> dict:
    """Move events through ongoing/completed by the clock; expire unpaid registrations (every 5 minutes)."""
    return services.advance_events()
