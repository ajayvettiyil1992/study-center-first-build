"""Support tickets.

Two kinds, one model:
* customer: a customer raises it about one of their bookings; the venue's staff answer it.
* platform: a venue's staff raise it with the platform; the super admin answers it.

The person (or venue) that raised a ticket is its *requester*; whoever answers is its *handler*.
Attachments are kept in private storage and only served to people who can see the ticket.
"""

import secrets
import uuid
from pathlib import Path

from django.conf import settings
from django.core.files.storage import FileSystemStorage
from django.db import models
from django.utils.deconstruct import deconstructible

from apps.core.models import TimeStampedModel

ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"


def new_reference() -> str:
    return "T" + "".join(secrets.choice(ALPHABET) for _ in range(7))


@deconstructible
class PrivateStorage(FileSystemStorage):
    """Outside MEDIA_ROOT, so the web server never serves these files directly."""

    def __init__(self, **kwargs):
        super().__init__(**{"location": settings.PRIVATE_MEDIA_ROOT, "base_url": None, **kwargs})

    @property
    def base_location(self):
        return settings.PRIVATE_MEDIA_ROOT

    @property
    def location(self):
        return str(Path(settings.PRIVATE_MEDIA_ROOT).resolve())


private_storage = PrivateStorage()


def attachment_path(instance, filename: str) -> str:
    suffix = Path(filename).suffix.lower()[:10]
    return f"tickets/{instance.message.ticket_id}/{uuid.uuid4().hex}{suffix}"


class Ticket(TimeStampedModel):
    class Kind(models.TextChoices):
        CUSTOMER = "customer", "Customer to venue"
        PLATFORM = "platform", "Venue to platform"

    class Status(models.TextChoices):
        OPEN = "open", "Open"
        IN_PROGRESS = "in_progress", "In progress"
        RESOLVED = "resolved", "Resolved"
        CLOSED = "closed", "Closed"

    class Category(models.TextChoices):
        BOOKING = "booking", "Booking"
        PAYMENT = "payment", "Payment or refund"
        FACILITY = "facility", "Space or facilities"
        SERVICE = "service", "Staff or service"
        BILLING = "billing", "Platform fees and billing"
        TECHNICAL = "technical", "App or technical problem"
        ACCOUNT = "account", "Account and access"
        OTHER = "other", "Something else"

    reference = models.CharField(max_length=12, unique=True, default=new_reference, editable=False)
    kind = models.CharField(max_length=10, choices=Kind.choices)
    organization = models.ForeignKey("organizations.Organization", on_delete=models.CASCADE, related_name="+")
    branch = models.ForeignKey("branches.Branch", on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    booking = models.ForeignKey("bookings.Booking", on_delete=models.SET_NULL, null=True, blank=True,
                                related_name="tickets")
    raised_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="tickets")
    subject = models.CharField(max_length=160)
    category = models.CharField(max_length=12, choices=Category.choices, default=Category.OTHER)
    status = models.CharField(max_length=12, choices=Status.choices, default=Status.OPEN, db_index=True)
    last_message_at = models.DateTimeField(null=True, blank=True, db_index=True)
    # True when the handler spoke last: the ball is in the requester's court.
    last_reply_by_handler = models.BooleanField(default=False)
    resolved_at = models.DateTimeField(null=True, blank=True)
    closed_at = models.DateTimeField(null=True, blank=True)

    scope_org_field = "organization_id"
    scope_branch_field = "branch_id"

    class Meta:
        ordering = ["-last_message_at", "-created_at"]
        indexes = [models.Index(fields=["kind", "status"]), models.Index(fields=["organization", "kind", "status"])]

    def __str__(self) -> str:
        return f"{self.reference} · {self.subject}"

    def get_scope_ids(self):
        return self.organization_id, self.branch_id


class TicketMessage(TimeStampedModel):
    class Kind(models.TextChoices):
        MESSAGE = "message", "Message"
        EVENT = "event", "Event"  # status changes and refunds, written by the system

    ticket = models.ForeignKey(Ticket, on_delete=models.CASCADE, related_name="messages")
    author = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
                               related_name="+")
    kind = models.CharField(max_length=8, choices=Kind.choices, default=Kind.MESSAGE)
    from_handler = models.BooleanField(default=False)
    body = models.TextField(blank=True)

    class Meta:
        ordering = ["created_at"]

    def get_scope_ids(self):
        return self.ticket.get_scope_ids()


class TicketAttachment(TimeStampedModel):
    message = models.ForeignKey(TicketMessage, on_delete=models.CASCADE, related_name="attachments")
    file = models.FileField(storage=private_storage, upload_to=attachment_path, max_length=255)
    name = models.CharField(max_length=200)
    size = models.PositiveIntegerField()
    content_type = models.CharField(max_length=100, blank=True)

    class Meta:
        ordering = ["created_at"]
