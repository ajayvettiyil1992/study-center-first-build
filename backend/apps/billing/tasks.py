from celery import shared_task

from . import services


@shared_task(name="billing.close_last_month")
def close_last_month() -> int:
    """Builds every tenant's statement for the month just ended (open ones are rebuilt, issued ones kept)."""
    return services.close_month_for_all(services.previous_month())
