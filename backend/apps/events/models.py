"""Events, event templates (versioned) and registrations.

* Publishing an event blocks its room: one `event` claim per seat in the availability ledger, so no
  booking or assigned-seat membership can overlap it (and publishing fails if one already does).
* `EventLayout` freezes the seating arrangement when the event is created. Later edits to the room
  layout or to a seating template never change it (D8).
* Templates are versioned; an event pins the version it was created from.
"""

import secrets

from django.conf import settings
from django.core.validators import MinValueValidator
from django.db import models

from apps.core.models import TimeStampedModel
from apps.pricing.models import MONEY

ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"


def ref(prefix: str) -> str:
    return prefix + "".join(secrets.choice(ALPHABET) for _ in range(8))


def registration_reference() -> str:
    return ref("REG")


class EventCategory(TimeStampedModel):
    organization = models.ForeignKey("organizations.Organization", on_delete=models.CASCADE, null=True, blank=True,
                                     related_name="event_categories", help_text="Empty = platform category")
    code = models.SlugField(max_length=64)
    name = models.CharField(max_length=100)
    color = models.CharField(max_length=7, default="#6366f1")

    scope_org_field = "organization_id"
    scope_branch_field = None

    class Meta:
        ordering = ["name"]
        verbose_name_plural = "event categories"
        constraints = [models.UniqueConstraint(fields=["organization", "code"], name="event_category_code_unique",
                                               nulls_distinct=False)]

    def __str__(self) -> str:
        return self.name

    def get_scope_ids(self):
        return self.organization_id, None


class SeatSelection(models.TextChoices):
    NONE = "none", "No seat numbers (general admission)"
    CHOOSE = "choose", "Attendees choose a seat"
    AUTO = "auto", "Seats assigned automatically"


class EventTemplate(TimeStampedModel):
    organization = models.ForeignKey("organizations.Organization", on_delete=models.CASCADE,
                                     related_name="event_templates")
    branch = models.ForeignKey("branches.Branch", on_delete=models.CASCADE, null=True, blank=True,
                               related_name="event_templates")
    name = models.CharField(max_length=150)
    description = models.TextField(blank=True)
    current_version = models.ForeignKey("events.EventTemplateVersion", on_delete=models.SET_NULL, null=True,
                                        blank=True, related_name="+")
    is_active = models.BooleanField(default=True)

    scope_org_field = "organization_id"
    scope_branch_field = "branch_id"

    class Meta:
        ordering = ["name"]

    def __str__(self) -> str:
        return self.name

    def get_scope_ids(self):
        return self.organization_id, self.branch_id


class EventTemplateVersion(TimeStampedModel):
    """Immutable snapshot of an event template's settings."""

    template = models.ForeignKey(EventTemplate, on_delete=models.CASCADE, related_name="versions")
    version_number = models.PositiveIntegerField()
    category = models.ForeignKey(EventCategory, on_delete=models.PROTECT, null=True, blank=True, related_name="+")
    title = models.CharField(max_length=200)
    description = models.TextField(blank=True)
    duration_minutes = models.PositiveIntegerField(validators=[MinValueValidator(15)])
    capacity = models.PositiveIntegerField(validators=[MinValueValidator(1)])
    price = models.DecimalField(**MONEY, default=0)
    currency = models.CharField(max_length=3, default="INR")
    tax_percent = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    seat_selection = models.CharField(max_length=8, choices=SeatSelection.choices, default=SeatSelection.NONE)
    seating_template_version = models.ForeignKey("layouts.TemplateVersion", on_delete=models.PROTECT, null=True,
                                                 blank=True, related_name="event_template_versions")
    registration_opens_days_before = models.PositiveSmallIntegerField(default=30)
    registration_closes_minutes_before = models.PositiveIntegerField(default=0)
    notes = models.CharField(max_length=255, blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, related_name="+")

    class Meta:
        ordering = ["-version_number"]
        constraints = [models.UniqueConstraint(fields=["template", "version_number"],
                                               name="event_template_version_unique")]

    def __str__(self) -> str:
        return f"{self.template.name} v{self.version_number}"


class Event(TimeStampedModel):
    class Status(models.TextChoices):
        DRAFT = "draft", "Draft"
        PUBLISHED = "published", "Open for registration"
        REGISTRATION_CLOSED = "registration_closed", "Registration closed"
        ONGOING = "ongoing", "In progress"
        COMPLETED = "completed", "Completed"
        CANCELLED = "cancelled", "Cancelled"

    reference = models.CharField(max_length=16, unique=True, editable=False)
    organization = models.ForeignKey("organizations.Organization", on_delete=models.PROTECT, related_name="+")
    branch = models.ForeignKey("branches.Branch", on_delete=models.PROTECT, related_name="events")
    room = models.ForeignKey("spaces.Room", on_delete=models.PROTECT, related_name="events")
    category = models.ForeignKey(EventCategory, on_delete=models.PROTECT, null=True, blank=True,
                                 related_name="events")
    template_version = models.ForeignKey(EventTemplateVersion, on_delete=models.PROTECT, null=True, blank=True,
                                         related_name="events")
    title = models.CharField(max_length=200)
    description = models.TextField(blank=True)
    starts_at = models.DateTimeField(db_index=True)
    ends_at = models.DateTimeField()
    capacity = models.PositiveIntegerField(validators=[MinValueValidator(1)])
    price = models.DecimalField(**MONEY, default=0)
    currency = models.CharField(max_length=3, default="INR")
    tax_percent = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    seat_selection = models.CharField(max_length=8, choices=SeatSelection.choices, default=SeatSelection.NONE)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.DRAFT, db_index=True)
    registration_opens_at = models.DateTimeField(null=True, blank=True)
    registration_closes_at = models.DateTimeField(null=True, blank=True)
    is_public = models.BooleanField(default=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, related_name="+")
    published_at = models.DateTimeField(null=True, blank=True)
    cancelled_at = models.DateTimeField(null=True, blank=True)
    cancel_reason = models.CharField(max_length=255, blank=True)

    scope_org_field = "organization_id"
    scope_branch_field = "branch_id"

    class Meta:
        ordering = ["starts_at"]
        indexes = [models.Index(fields=["branch", "status", "starts_at"])]
        constraints = [models.CheckConstraint(condition=models.Q(ends_at__gt=models.F("starts_at")),
                                              name="event_period_valid")]

    def __str__(self) -> str:
        return self.title

    def get_scope_ids(self):
        return self.organization_id, self.branch_id

    def save(self, *args, **kwargs):
        if not self.reference:
            self.reference = ref("EV")
        self.branch_id = self.room.branch_id
        self.organization_id = self.room.branch.organization_id
        super().save(*args, **kwargs)


class EventLayout(TimeStampedModel):
    class Source(models.TextChoices):
        ROOM = "room", "Room layout"
        TEMPLATE = "template", "Seating template"
        NONE = "none", "No seating plan"

    event = models.OneToOneField(Event, on_delete=models.CASCADE, related_name="layout")
    document = models.JSONField(null=True, blank=True)
    source = models.CharField(max_length=10, choices=Source.choices)
    source_label = models.CharField(max_length=200, blank=True)
    seat_count = models.PositiveIntegerField(default=0)

    def __str__(self) -> str:
        return f"Layout of {self.event}"


class EventRegistration(TimeStampedModel):
    class Status(models.TextChoices):
        PENDING_PAYMENT = "pending_payment", "Pending payment"
        CONFIRMED = "confirmed", "Confirmed"
        CANCELLED = "cancelled", "Cancelled"
        EXPIRED = "expired", "Expired"

    reference = models.CharField(max_length=16, unique=True, default=registration_reference, editable=False)
    event = models.ForeignKey(Event, on_delete=models.PROTECT, related_name="registrations")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="event_registrations")
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.PENDING_PAYMENT, db_index=True)
    seat_object_id = models.CharField(max_length=64, blank=True, help_text="Seat id in the frozen event layout")
    seat_number = models.CharField(max_length=20, blank=True)
    amount = models.DecimalField(**MONEY, default=0)
    tax = models.DecimalField(**MONEY, default=0)
    total = models.DecimalField(**MONEY, default=0)
    currency = models.CharField(max_length=3, default="INR")
    hold_expires_at = models.DateTimeField(null=True, blank=True)
    confirmed_at = models.DateTimeField(null=True, blank=True)
    cancelled_at = models.DateTimeField(null=True, blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
                                   related_name="+")

    class Meta:
        ordering = ["created_at"]
        constraints = [
            models.UniqueConstraint(fields=["event", "seat_object_id"], name="event_seat_taken_once",
                                    condition=models.Q(status__in=["pending_payment", "confirmed"])
                                    & ~models.Q(seat_object_id="")),
            models.UniqueConstraint(fields=["event", "user"], name="event_user_registered_once",
                                    condition=models.Q(status__in=["pending_payment", "confirmed"])),
        ]

    def __str__(self) -> str:
        return self.reference

    def get_scope_ids(self):
        return self.event.get_scope_ids()
