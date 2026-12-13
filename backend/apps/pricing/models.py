"""Pricing rules and promo codes (D10: prices only ever come from the server)."""

from decimal import Decimal

from django.conf import settings
from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models
from django.db.models.functions import Upper

from apps.core.models import TimeStampedModel

MONEY = {"max_digits": 12, "decimal_places": 2}


class DurationUnit(models.TextChoices):
    HOUR = "hour", "Hour"
    DAY = "day", "Day"
    WEEK = "week", "Week"
    MONTH = "month", "Month"
    QUARTER = "quarter", "Quarter"
    HALF_YEAR = "halfyear", "Half year"


class SpaceKind(models.TextChoices):
    SEATS = "seats", "Seats"
    PARKING = "parking", "Parking bays"


class PricingRule(TimeStampedModel):
    """Price per unit of time for seats matching the rule's filters.

    A rule prices one kind of space: seats, or parking bays. A branch-wide or "any category" rule for seats
    never prices a parking bay, and the other way round, so parking keeps its own prices.

    The most specific matching rule wins: room (16) > floor (8) > seat category (4) > tier (2) > branch (1);
    ties are broken by `priority` (higher first), then by newest.
    """

    organization = models.ForeignKey("organizations.Organization", on_delete=models.CASCADE,
                                     related_name="pricing_rules")
    branch = models.ForeignKey("branches.Branch", on_delete=models.CASCADE, null=True, blank=True,
                               related_name="pricing_rules")
    floor = models.ForeignKey("spaces.Floor", on_delete=models.CASCADE, null=True, blank=True,
                              related_name="pricing_rules")
    room = models.ForeignKey("spaces.Room", on_delete=models.CASCADE, null=True, blank=True,
                             related_name="pricing_rules")
    seat_category = models.ForeignKey("spaces.SeatCategory", on_delete=models.CASCADE, null=True, blank=True,
                                      related_name="pricing_rules")
    space_kind = models.CharField(max_length=8, choices=SpaceKind.choices, default=SpaceKind.SEATS)
    tier = models.CharField(max_length=10, blank=True, choices=[("standard", "Standard"), ("premium", "Premium")])
    name = models.CharField(max_length=120)
    duration_unit = models.CharField(max_length=8, choices=DurationUnit.choices)
    price = models.DecimalField(**MONEY, validators=[MinValueValidator(Decimal("0"))])
    currency = models.CharField(max_length=3, default="INR")
    tax_percent = models.DecimalField(max_digits=5, decimal_places=2, default=Decimal("0"),
                                      validators=[MinValueValidator(Decimal("0")), MaxValueValidator(Decimal("100"))])
    priority = models.SmallIntegerField(default=0)
    is_active = models.BooleanField(default=True)
    valid_from = models.DateField(null=True, blank=True)
    valid_until = models.DateField(null=True, blank=True)

    scope_org_field = "organization_id"
    scope_branch_field = "branch_id"

    class Meta:
        ordering = ["organization", "duration_unit", "-priority", "name"]
        indexes = [models.Index(fields=["organization", "duration_unit", "is_active"])]
        constraints = [
            models.CheckConstraint(condition=models.Q(price__gte=0), name="pricing_rule_price_non_negative"),
        ]

    def __str__(self) -> str:
        return f"{self.name} ({self.price} {self.currency}/{self.duration_unit})"

    def get_scope_ids(self):
        return self.organization_id, self.branch_id

    def save(self, *args, **kwargs):
        # Naming a parking area or a bay category makes it a parking rule, however the rule was made.
        from apps.spaces.models import PARKING_CATEGORY_CODES

        if (self.room_id and self.room.category == "parking") or (
                self.seat_category_id and self.seat_category.code in PARKING_CATEGORY_CODES):
            self.space_kind = SpaceKind.PARKING
        super().save(*args, **kwargs)

    @property
    def specificity(self) -> int:
        return (16 if self.room_id else 0) + (8 if self.floor_id else 0) + (4 if self.seat_category_id else 0) + (2 if self.tier else 0) + (
            1 if self.branch_id else 0)


class PromoCode(TimeStampedModel):
    class DiscountType(models.TextChoices):
        PERCENT = "percent", "Percentage"
        FIXED = "fixed", "Fixed amount"

    class Audience(models.TextChoices):
        EVERYONE = "everyone", "Everyone"
        SELECTED = "selected", "Selected customers"

    organization = models.ForeignKey("organizations.Organization", on_delete=models.CASCADE,
                                     related_name="promo_codes")
    branch = models.ForeignKey("branches.Branch", on_delete=models.CASCADE, null=True, blank=True,
                               related_name="promo_codes")
    code = models.CharField(max_length=32)
    description = models.CharField(max_length=255, blank=True)
    discount_type = models.CharField(max_length=8, choices=DiscountType.choices)
    value = models.DecimalField(**MONEY, validators=[MinValueValidator(Decimal("0.01"))])
    max_discount = models.DecimalField(**MONEY, null=True, blank=True)
    min_subtotal = models.DecimalField(**MONEY, null=True, blank=True)
    valid_from = models.DateTimeField(null=True, blank=True)
    valid_until = models.DateTimeField(null=True, blank=True)
    max_redemptions = models.PositiveIntegerField(null=True, blank=True)
    per_user_limit = models.PositiveIntegerField(null=True, blank=True, default=1)
    is_active = models.BooleanField(default=True)
    # Voucher settings. A code for "selected" customers works only for them: anyone on its list (matched by
    # email, so people who sign up later count too) or anyone matching one of its segments.
    audience = models.CharField(max_length=10, choices=Audience.choices, default=Audience.EVERYONE)
    show_at_checkout = models.BooleanField(default=False,
                                           help_text="Offer it to eligible customers at checkout, no typing needed.")
    valid_days = models.PositiveIntegerField(null=True, blank=True, validators=[MinValueValidator(1)],
                                             help_text="Valid for this many days from valid_from.")
    segment_plans = models.ManyToManyField("memberships.MembershipPlan", blank=True, related_name="promo_codes",
                                           help_text="Customers with an active membership on one of these plans.")
    segment_min_bookings = models.PositiveIntegerField(null=True, blank=True, validators=[MinValueValidator(1)],
                                                       help_text="Customers with at least this many bookings here.")
    segment_new_customers = models.BooleanField(default=False, help_text="Customers with no booking here yet.")
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
                                   related_name="+")

    scope_org_field = "organization_id"
    scope_branch_field = "branch_id"

    class Meta:
        ordering = ["organization", "code"]
        constraints = [
            models.UniqueConstraint(Upper("code"), "organization", name="promo_code_unique_ci"),
            models.CheckConstraint(
                condition=~models.Q(discount_type="percent") | models.Q(value__lte=100), name="promo_percent_max_100"
            ),
        ]

    def __str__(self) -> str:
        return self.code

    def get_scope_ids(self):
        return self.organization_id, self.branch_id

    def save(self, *args, **kwargs):
        self.code = self.code.strip().upper()
        if self.valid_days:
            from datetime import timedelta

            from django.utils import timezone

            self.valid_from = self.valid_from or timezone.now()
            self.valid_until = self.valid_from + timedelta(days=self.valid_days)
        super().save(*args, **kwargs)


class PromoRecipient(TimeStampedModel):
    """A customer a "selected" voucher is meant for, by email (case-insensitive)."""

    promo = models.ForeignKey(PromoCode, on_delete=models.CASCADE, related_name="recipients")
    email = models.EmailField()
    name = models.CharField(max_length=150, blank=True)

    class Meta:
        ordering = ["email"]
        constraints = [models.UniqueConstraint(fields=["promo", "email"], name="promo_recipient_unique")]

    def __str__(self) -> str:
        return f"{self.promo.code} → {self.email}"

    def save(self, *args, **kwargs):
        self.email = self.email.strip().lower()
        super().save(*args, **kwargs)
