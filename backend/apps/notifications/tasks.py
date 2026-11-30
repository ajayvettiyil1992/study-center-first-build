from celery import shared_task

from . import handlers, services


@shared_task(name="notifications.deliver", acks_late=True)
def deliver(notification_id: str) -> str:
    return services.deliver(notification_id)


@shared_task(name="notifications.reminders")
def reminders() -> dict:
    """Booking (1 h), event (24 h) and membership-expiry (3 days) reminders (every 10 minutes)."""
    return handlers.send_reminders()


@shared_task(name="notifications.retry_queued")
def retry_queued() -> int:
    return services.retry_queued()
