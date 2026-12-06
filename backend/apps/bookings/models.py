"""Bookings: a Booking is an order; each BookingItem is one seat for one period.

Multi-seat and recurring bookings are simply several items. Every item owns one `SeatAllocation`
(a hold while payment is pending, a booking claim once confirmed).
"""

import secrets

from django.conf import settings
from django.db import models

from apps.core.models import TimeStampedModel
from apps.pricing.models import MONEY

REF_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"


def new_reference(prefix: str = "BK") -> str:
    return prefix + "".join(secrets.choice(REF_ALPHABET) for _ in range(8))


class Booking(TimeStampedModel):
    class Status(models.TextChoices):
        PENDING_PAYMENT = "pending_payment", "Pending payment"
        CONFIRMED = "confirmed", "Confirmed"
        CANCELLED = "cancelled", "Cancelled"
        EXPIRED = "expired", "Expired"
        COMPLETED = "completed", "Completed"

    class PaymentStatus(models.TextChoices):
        UNPAID = "unpaid", "Unpaid"
        NOT_REQUIRED = "not_required", "Not required"
        PAID = "paid", "Paid"
        PARTIALLY_REFUNDED = "partially_refunded", "Partially refunded"
        REFUNDED = "refunded", "Refunded"

    class Relation(models.TextChoices):
        NONE = "", "—"
        EXTENSION = "extension", "Extension"
        RENEWAL = "renewal", "Renewal"

    reference = models.CharField(max_length=16, unique=True, default=new_reference, editable=False)
    organization = models.ForeignKey("organizations.Organization", on_delete=models.PROTECT, related_name="+",
                                     editable=False)
    branch = models.ForeignKey("branches.Branch", on_delete=models.PROTECT, related_name="bookings")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="bookings")
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
                                   related_name="+")
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.PENDING_PAYMENT, db_index=True)
    payment_status = models.CharField(max_length=20, choices=PaymentStatus.choices, default=PaymentStatus.UNPAID)
    duration_unit = models.CharField(max_length=8)
    quantity = models.PositiveIntegerField(default=1)
    starts_at = models.DateTimeField(db_index=True)
    ends_at = models.DateTimeField()
    subtotal = models.DecimalField(**MONEY)
    discount_total = models.DecimalField(**MONEY, default=0)
    tax_total = models.DecimalField(**MONEY, default=0)
    total = models.DecimalField(**MONEY)
    currency = models.CharField(max_length=3, default="INR")
    promo_code = models.ForeignKey("pricing.PromoCode", on_delete=models.PROTECT, null=True, blank=True,
                                   related_name="bookings")
    hold_expires_at = models.DateTimeField(null=True, blank=True)
    confirmed_at = models.DateTimeField(null=True, blank=True)
    cancelled_at = models.DateTimeField(null=True, blank=True)
    cancel_reason = models.CharField(max_length=255, blank=True)
    parent = models.ForeignKey("self", on_delete=models.SET_NULL, null=True, blank=True, related_name="children")
    relation = models.CharField(max_length=10, choices=Relation.choices, blank=True, default="")
    recurrence = models.JSONField(default=dict, blank=True)
    notes = models.CharField(max_length=500, blank=True)
    vehicle_number = models.CharField(max_length=20, blank=True, help_text="Registration of the vehicle, for parking bays")
    quote_snapshot = models.JSONField(default=dict, blank=True)

    scope_org_field = "organization_id"
    scope_branch_field = "branch_id"

    class Meta:
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["branch", "status", "starts_at"]),
            models.Index(fields=["user", "status"]),
            models.Index(fields=["status", "hold_expires_at"]),
        ]

    def __str__(self) -> str:
        return self.reference

    def get_scope_ids(self):
        return self.organization_id, self.branch_id

    def save(self, *args, **kwargs):
        if not self.organization_id:
            self.organization_id = self.branch.organization_id
        super().save(*args, **kwargs)


class BookingItem(TimeStampedModel):
    booking = models.ForeignKey(Booking, on_delete=models.CASCADE, related_name="items")
    seat = models.ForeignKey("spaces.Seat", on_delete=models.PROTECT, related_name="booking_items")
    room = models.ForeignKey("spaces.Room", on_delete=models.PROTECT, related_name="+", editable=False)
    allocation = models.OneToOneField("availability.SeatAllocation", on_delete=models.PROTECT, null=True,
                                      blank=True, related_name="booking_item")
    starts_at = models.DateTimeField()
    ends_at = models.DateTimeField()
    units = models.PositiveIntegerField(default=1)
    unit_price = models.DecimalField(**MONEY)
    amount = models.DecimalField(**MONEY)
    discount = models.DecimalField(**MONEY, default=0)
    tax = models.DecimalField(**MONEY, default=0)
    covered_by = models.JSONField(default=dict, blank=True, help_text="Membership coverage, if any")

    class Meta:
        ordering = ["starts_at", "seat__seat_number"]

    def __str__(self) -> str:
        return f"{self.booking.reference} · {self.seat.seat_number}"

    def get_scope_ids(self):
        return self.booking.get_scope_ids()

    def save(self, *args, **kwargs):
        self.room_id = self.seat.room_id
        super().save(*args, **kwargs)


class BookingStatusHistory(models.Model):
    id = models.BigAutoField(primary_key=True)
    booking = models.ForeignKey(Booking, on_delete=models.CASCADE, related_name="history")
    from_status = models.CharField(max_length=16, blank=True)
    to_status = models.CharField(max_length=16)
    actor = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
                              related_name="+")
    note = models.CharField(max_length=255, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["created_at", "id"]
        verbose_name_plural = "booking status history"

    def __str__(self) -> str:
        return f"{self.from_status or '∅'} → {self.to_status}"


class IdempotencyRecord(models.Model):
    """Replays the original response when a client retries a mutating request with the same key."""

    id = models.BigAutoField(primary_key=True)
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="+")
    key = models.CharField(max_length=80)
    endpoint = models.CharField(max_length=120)
    status_code = models.PositiveSmallIntegerField()
    response = models.JSONField()
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["user", "key", "endpoint"], name="idempotency_unique")]

    def __str__(self) -> str:
        return f"{self.endpoint}:{self.key}"
