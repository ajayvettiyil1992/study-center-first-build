"""Notification service: render templates, store notifications, deliver them through Celery."""

from __future__ import annotations

import logging
import zoneinfo
from datetime import timedelta

from django.conf import settings
from django.db import transaction
from django.template import Context, Template, TemplateSyntaxError
from django.utils import timezone

from .channels import DeliveryError, NotConfigured, adapter_for
from .models import Notification, NotificationLog, NotificationTemplate

log = logging.getLogger(__name__)
MAX_ATTEMPTS = 3


def site_context(organization_id) -> dict:
    """`{{ site_name }}` and `{{ site_url }}` for templates: the organization's own site where it has one."""
    if organization_id is None:
        return {"site_name": settings.PLATFORM_NAME, "site_url": ""}
    from apps.organizations.models import Organization
    from apps.tenancy.models import SiteSettings
    from apps.tenancy.services import primary_url

    org = Organization.objects.filter(pk=organization_id).first()
    if org is None:
        return {"site_name": settings.PLATFORM_NAME, "site_url": ""}
    site = SiteSettings.objects.filter(organization=org).first()
    return {"site_name": site.name if site else org.name, "site_url": primary_url(org) or ""}


def default_channels() -> list[str]:
    return list(getattr(settings, "NOTIFICATION_CHANNELS", ["in_app", "email"]))


def find_template(code: str, channel: str, organization_id=None) -> NotificationTemplate | None:
    qs = NotificationTemplate.objects.filter(code=code, channel=channel, is_active=True)
    return (qs.filter(organization_id=organization_id).first() if organization_id else None) or qs.filter(
        organization__isnull=True).first()


def render(text: str, context: dict) -> str:
    try:
        return Template(text).render(Context(context, autoescape=False)).strip()
    except TemplateSyntaxError as exc:
        raise ValueError(f"Template error: {exc}") from exc


def notify(user, code: str, context: dict, *, organization_id=None, branch_id=None, related=None,
           link: str = "", channels: list[str] | None = None) -> list[Notification]:
    """Create one notification per channel that has a template, and queue delivery after commit."""
    created = []
    ctx = {"user": {"full_name": user.full_name, "email": user.email}, **site_context(organization_id), **context}
    for channel in channels or default_channels():
        template = find_template(code, channel, organization_id)
        if template is None:
            continue
        n = Notification.objects.create(
            user=user, organization_id=organization_id, branch_id=branch_id, code=code, channel=channel,
            title=render(template.subject, ctx)[:200], body=render(template.body, ctx), link=link[:255],
            related_type=related[0] if related else "", related_id=related[1] if related else None,
        )
        created.append(n)
        transaction.on_commit(lambda nid=n.id: _enqueue(nid))
    return created


def _enqueue(notification_id) -> None:
    from .tasks import deliver

    try:
        deliver.delay(str(notification_id))
    except Exception:  # noqa: BLE001 - broker down: the retry sweep picks it up
        log.warning("could not queue notification %s", notification_id)


def deliver(notification_id) -> str:
    with transaction.atomic():
        n = Notification.objects.select_for_update().select_related("user").filter(pk=notification_id).first()
        if n is None or n.status in (Notification.Status.SENT, Notification.Status.SKIPPED):
            return "noop"
        n.attempts += 1
        try:
            adapter = adapter_for(n.channel)
            adapter.send(n)
            n.status, n.sent_at, provider, error = Notification.Status.SENT, timezone.now(), adapter.provider, ""
        except NotConfigured as exc:
            n.status, provider, error = Notification.Status.SKIPPED, n.channel, str(exc)
        except DeliveryError as exc:
            n.status = Notification.Status.FAILED if n.attempts >= MAX_ATTEMPTS else Notification.Status.QUEUED
            provider, error = n.channel, str(exc)
        n.save(update_fields=["status", "sent_at", "attempts", "updated_at"])
        NotificationLog.objects.create(notification=n, attempt=n.attempts, status=n.status, provider=provider,
                                       error=error[:2000])
    return n.status


def retry_queued() -> int:
    """Re-deliver notifications still queued (broker hiccup or transient SMTP error)."""
    stale = Notification.objects.filter(status=Notification.Status.QUEUED,
                                        updated_at__lte=timezone.now() - timedelta(minutes=2))
    n = 0
    for notification in stale[:200]:
        deliver(notification.id)
        n += 1
    return n


# ── formatting helpers for templates ─────────────────────────────────────
def local(dt, tz_name: str) -> str:
    return dt.astimezone(zoneinfo.ZoneInfo(tz_name)).strftime("%a %d %b %Y, %H:%M")


def already_sent(code: str, related_id, user) -> bool:
    return Notification.objects.filter(code=code, related_id=related_id, user=user).exists()
