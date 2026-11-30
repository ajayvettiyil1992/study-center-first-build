from celery import shared_task

from . import services


@shared_task(name="payments.reconcile_pending")
def reconcile_pending() -> dict:
    """Capture orders the gateway says are paid; fail abandoned ones (every 5 minutes)."""
    return services.reconcile_pending()
