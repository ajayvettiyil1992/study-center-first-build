from celery import shared_task

from . import services


@shared_task(name="bookings.expire_holds")
def expire_holds() -> int:
    """Release lapsed checkout holds and expire their unpaid bookings (every minute)."""
    return services.expire_due_bookings()


@shared_task(name="bookings.complete_finished")
def complete_finished() -> int:
    return services.complete_finished_bookings()
