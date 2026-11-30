from celery import shared_task

from . import services


@shared_task(name="memberships.expire_due")
def expire_due() -> dict:
    """Expire ended memberships and cancel unpaid ones whose reservation lapsed (every 10 minutes)."""
    return services.expire_due()
