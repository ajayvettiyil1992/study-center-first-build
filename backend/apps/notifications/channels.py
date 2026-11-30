"""Delivery adapters. Email uses Django's mail backend (console in development, SMTP in production).

WhatsApp is an *interface only*: no provider is bundled. Until `WHATSAPP_PROVIDER` names an adapter
class, WhatsApp notifications are recorded as `skipped` rather than pretending to be sent.
"""

from __future__ import annotations

from typing import Protocol

from django.conf import settings
from django.core.mail import send_mail
from django.utils.module_loading import import_string


class DeliveryError(Exception):
    pass


class NotConfigured(Exception):
    pass


class ChannelAdapter(Protocol):
    provider: str

    def send(self, notification) -> None: ...


def sender_for(notification) -> str:
    """The platform's sending address, under the organization's name (e.g. "Acme Library <no-reply@…>")."""
    from email.utils import formataddr, parseaddr

    _, address = parseaddr(settings.DEFAULT_FROM_EMAIL)
    if not notification.organization_id:
        return settings.DEFAULT_FROM_EMAIL
    from apps.tenancy.models import SiteSettings

    site = SiteSettings.objects.select_related("organization").filter(
        organization_id=notification.organization_id).first()
    name = site.name if site else notification.organization.name
    return formataddr((name, address))


class EmailAdapter:
    provider = "django-email"

    def send(self, notification) -> None:
        if not notification.user.email:
            raise DeliveryError("The user has no email address.")
        try:
            send_mail(notification.title, notification.body, sender_for(notification), [notification.user.email])
        except Exception as exc:  # noqa: BLE001 - SMTP errors vary
            raise DeliveryError(str(exc)) from exc


class WhatsAppAdapter(Protocol):
    """Implement `send(notification)` for a provider (e.g. Meta Cloud API, Twilio, Gupshup) and set
    WHATSAPP_PROVIDER to its dotted path. `notification.user.phone` holds the destination."""

    provider: str

    def send(self, notification) -> None: ...


class InAppAdapter:
    provider = "in-app"

    def send(self, notification) -> None:
        return None  # stored rows are the delivery


def adapter_for(channel: str) -> ChannelAdapter:
    if channel == "in_app":
        return InAppAdapter()
    if channel == "email":
        return EmailAdapter()
    if channel == "whatsapp":
        path = getattr(settings, "WHATSAPP_PROVIDER", "")
        if not path:
            raise NotConfigured("No WhatsApp provider is configured.")
        return import_string(path)()
    raise NotConfigured(f"Unknown channel {channel}")
