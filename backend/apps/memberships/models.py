"""Membership plans and subscriptions.

* **Flexible** plans let the member book any matching seat by the hour at no charge (within the
  plan's hour quota and daily limit). Coverage is applied by the quote engine.
* **Assigned-seat** plans reserve one seat for the whole period: a `membership` claim in the
  availability ledger, so nobody else (booking or event) can take it.
"""

import secrets

from django.conf import settings
from django.core.validators import MinValueValidator
from django.db import models

from apps.core.models import TimeStampedModel
from apps.pricing.models import MONEY

ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"


def membership_reference() -> str:
    return "MEM" + "".join(secrets.choice(ALPHABET) for _ in range(8))


class MembershipPlan(TimeStampedModel):
    class SeatMode(models.TextChoices):
        FLEXIBLE = "flexible", "Flexible (book any seat)"
        ASSIGNED = "assigned", "Assigned seat"

    class Unit(models.TextChoices):
        DAY = "day", "Day"
        WEEK = "week", "Week"
        MONTH = "month", "Month"
        QUARTER = "quarter", "Quarter"
        HALF_YEAR = "halfyear", "Half year"

    organization = models.ForeignKey("organizations.Organization", on_delete=models.CASCADE,
                                     related_name="membership_plans")
    branch = models.ForeignKey("branches.Branch", on_delete=models.CASCADE, null=True, blank=True,
                               related_name="membership_plans", help_text="Empty = every branch of the organization")
    name = models.CharField(max_length=120)
    description = models.TextField(blank=True)
    seat_mode = models.CharField(max_length=10, choices=SeatMode.choices, default=SeatMode.FLEXIBLE)
    seat_category = models.ForeignKey("spaces.SeatCategory", on_delete=models.PROTECT, null=True, blank=True,
                                      related_name="+", help_text="Restrict to one seat category")
    duration_unit = models.CharField(max_length=8, choices=Unit.choices, default=Unit.MONTH)
    duration_count = models.PositiveSmallIntegerField(default=1, validators=[MinValueValidator(1)])
    price = models.DecimalField(**MONEY, validators=[MinValueValidator(0)])
    currency = models.CharField(max_length=3, default="INR")
    tax_percent = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    hours_quota = models.PositiveIntegerField(null=True, blank=True,
                                              help_text="Flexible plans: bookable hours per membership period")
    daily_hours_limit = models.PositiveSmallIntegerField(null=True, blank=True,
                                                         help_text="Flexible plans: bookable hours per day")
    max_pause_days = models.PositiveSmallIntegerField(default=0, help_text="0 = pausing not allowed")
    is_active = models.BooleanField(default=True)
    is_public = models.BooleanField(default=True, help_text="Offered on the customer website")
    sort_order = models.PositiveSmallIntegerField(default=100)

    scope_org_field = "organization_id"
    scope_branch_field = "branch_id"

    class Meta:
        ordering = ["organization", "sort_order", "name"]

    def __str__(self) -> str:
        return self.name

    def get_scope_ids(self):
        return self.organization_id, self.branch_id


class Membership(TimeStampedModel):
    class Status(models.TextChoices):
        PENDING_PAYMENT = "pending_payment", "Pending payment"
        ACTIVE = "active", "Active"
        PAUSED = "paused", "Paused"
        EXPIRED = "expired", "Expired"
        CANCELLED = "cancelled", "Cancelled"

    reference = models.CharField(max_length=16, unique=True, default=membership_reference, editable=False)
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="memberships")
    plan = models.ForeignKey(MembershipPlan, on_delete=models.PROTECT, related_name="memberships")
    organization = models.ForeignKey("organizations.Organization", on_delete=models.PROTECT, related_name="+")
    branch = models.ForeignKey("branches.Branch", on_delete=models.PROTECT, related_name="memberships")
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.PENDING_PAYMENT, db_index=True)
    starts_at = models.DateTimeField()
    ends_at = models.DateTimeField()
    assigned_seat = models.ForeignKey("spaces.Seat", on_delete=models.PROTECT, null=True, blank=True,
                                      related_name="memberships")
    allocation = models.OneToOneField("availability.SeatAllocation", on_delete=models.PROTECT, null=True,
                                      blank=True, related_name="membership")
    amount = models.DecimalField(**MONEY)
    tax = models.DecimalField(**MONEY, default=0)
    total = models.DecimalField(**MONEY)
    currency = models.CharField(max_length=3, default="INR")
    hold_expires_at = models.DateTimeField(null=True, blank=True)
    paused_at = models.DateTimeField(null=True, blank=True)
    paused_days_used = models.PositiveSmallIntegerField(default=0)
    renewed_from = models.ForeignKey("self", on_delete=models.SET_NULL, null=True, blank=True,
                                     related_name="renewals")
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
                                   related_name="+")
    cancelled_at = models.DateTimeField(null=True, blank=True)
    notes = models.CharField(max_length=255, blank=True)

    scope_org_field = "organization_id"
    scope_branch_field = "branch_id"

    class Meta:
        ordering = ["-starts_at"]
        indexes = [models.Index(fields=["user", "status", "ends_at"]),
                   models.Index(fields=["branch", "status", "ends_at"])]
        constraints = [models.CheckConstraint(condition=models.Q(ends_at__gt=models.F("starts_at")),
                                              name="membership_period_valid")]

    def __str__(self) -> str:
        return f"{self.reference} · {self.plan.name}"

    def get_scope_ids(self):
        return self.organization_id, self.branch_id


class MembershipEntitlement(TimeStampedModel):
    class Kind(models.TextChoices):
        SEAT_ACCESS = "seat_access", "Book seats at no charge"
        ASSIGNED_SEAT = "assigned_seat", "Reserved seat"
        HOURS_QUOTA = "hours_quota", "Hours per period"
        DAILY_HOURS = "daily_hours", "Hours per day"

    membership = models.ForeignKey(Membership, on_delete=models.CASCADE, related_name="entitlements")
    kind = models.CharField(max_length=16, choices=Kind.choices)
    quantity = models.PositiveIntegerField(null=True, blank=True)
    seat_category = models.CharField(max_length=64, blank=True)

    class Meta:
        ordering = ["kind"]

    def __str__(self) -> str:
        return f"{self.kind} {self.quantity or ''}"


class MembershipHistory(models.Model):
    id = models.BigAutoField(primary_key=True)
    membership = models.ForeignKey(Membership, on_delete=models.CASCADE, related_name="history")
    action = models.CharField(max_length=24)
    from_status = models.CharField(max_length=16, blank=True)
    to_status = models.CharField(max_length=16, blank=True)
    starts_at = models.DateTimeField(null=True, blank=True)
    ends_at = models.DateTimeField(null=True, blank=True)
    actor = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
                              related_name="+")
    note = models.CharField(max_length=255, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["created_at", "id"]
        verbose_name_plural = "membership history"

    def __str__(self) -> str:
        return f"{self.membership_id} {self.action}"
