"""What the platform charges its tenants (decisions recorded in the billing plan).

* `BillingTerms`: the super admin's deal with one tenant: its rates and the models it may use.
* `SpaceBillingPlan`: the model the tenant chose for one branch, or one parking area inside it, and who
  may book there.
* `AllowedUser`: the people (by email) who may see and book a space whose plan is open to a list only.
* `FeeEntry`: one line of what a tenant owes for a month; `FeeStatement`: the month's bill.

Fees come out of the tenant's revenue: the customer always pays the tenant's own price.
"""

from decimal import Decimal

from django.db import models

from apps.core.models import TimeStampedModel

MONEY = {"max_digits": 12, "decimal_places": 2}
RATE = {"max_digits": 5, "decimal_places": 2}


class Model(models.TextChoices):
    REVENUE_SHARE = "revenue_share", "Share of revenue"
    SUBSCRIPTION = "subscription", "Monthly subscription"
    PER_USER = "per_user", "Per customer per month"


ALL_MODELS = [m.value for m in Model]


class BillingTerms(TimeStampedModel):
    organization = models.OneToOneField("organizations.Organization", on_delete=models.CASCADE,
                                        related_name="billing_terms")
    platform_gateway_rate = models.DecimalField(**RATE, default=Decimal("5.00"),
                                                help_text="% of revenue taken through the platform's Razorpay")
    own_gateway_rate = models.DecimalField(**RATE, default=Decimal("2.50"),
                                           help_text="% of revenue taken through the tenant's own Razorpay, or at the desk")
    subscription_amount = models.DecimalField(**MONEY, default=Decimal("0"),
                                              help_text="Per branch or parking area on a subscription, per month")
    per_user_amount = models.DecimalField(**MONEY, default=Decimal("50"),
                                          help_text="Per customer who booked in the month")
    allowed_models = models.JSONField(default=list, blank=True)
    currency = models.CharField(max_length=3, default="INR")
    notes = models.CharField(max_length=255, blank=True)

    scope_org_field = "organization_id"
    scope_branch_field = None

    def __str__(self) -> str:
        return f"Terms for {self.organization}"

    def get_scope_ids(self):
        return self.organization_id, None


class SpaceBillingPlan(TimeStampedModel):
    class Access(models.TextChoices):
        PUBLIC = "public", "Anyone"
        LISTED = "listed", "Listed users only"

    organization = models.ForeignKey("organizations.Organization", on_delete=models.CASCADE, related_name="+")
    branch = models.ForeignKey("branches.Branch", on_delete=models.CASCADE, related_name="billing_plans")
    room = models.ForeignKey("spaces.Room", on_delete=models.CASCADE, null=True, blank=True, related_name="+",
                             help_text="A parking area with a plan of its own; empty for the whole branch")
    model = models.CharField(max_length=16, choices=Model.choices, default=Model.REVENUE_SHARE)
    access = models.CharField(max_length=8, choices=Access.choices, default=Access.PUBLIC)

    scope_org_field = "organization_id"
    scope_branch_field = "branch_id"

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["branch"], condition=models.Q(room__isnull=True), name="plan_one_per_branch"),
            models.UniqueConstraint(fields=["room"], condition=models.Q(room__isnull=False), name="plan_one_per_room"),
        ]

    def __str__(self) -> str:
        return f"{self.room or self.branch}: {self.model}"

    def get_scope_ids(self):
        return self.organization_id, self.branch_id

    @property
    def is_listed(self) -> bool:
        return self.model == Model.SUBSCRIPTION and self.access == self.Access.LISTED


class AllowedUser(TimeStampedModel):
    plan = models.ForeignKey(SpaceBillingPlan, on_delete=models.CASCADE, related_name="allowed_users")
    email = models.EmailField()
    name = models.CharField(max_length=150, blank=True)

    class Meta:
        ordering = ["email"]
        constraints = [models.UniqueConstraint(fields=["plan", "email"], name="allowed_user_unique")]

    def save(self, *args, **kwargs):
        self.email = self.email.strip().lower()
        super().save(*args, **kwargs)


class FeeStatement(TimeStampedModel):
    class Status(models.TextChoices):
        OPEN = "open", "Open"
        ISSUED = "issued", "Issued"
        PAID = "paid", "Paid"
        VOID = "void", "Void"

    organization = models.ForeignKey("organizations.Organization", on_delete=models.PROTECT, related_name="+")
    month = models.DateField(help_text="First day of the month billed")
    total = models.DecimalField(**MONEY, default=0)
    currency = models.CharField(max_length=3, default="INR")
    status = models.CharField(max_length=8, choices=Status.choices, default=Status.OPEN)
    issued_at = models.DateTimeField(null=True, blank=True)
    paid_at = models.DateTimeField(null=True, blank=True)
    note = models.CharField(max_length=255, blank=True)

    scope_org_field = "organization_id"
    scope_branch_field = None

    class Meta:
        ordering = ["-month", "organization__name"]
        constraints = [models.UniqueConstraint(fields=["organization", "month"], name="statement_one_per_month")]

    def get_scope_ids(self):
        return self.organization_id, None


class FeeEntry(TimeStampedModel):
    class Kind(models.TextChoices):
        REVENUE_SHARE = "revenue_share", "Share of a payment"
        REFUND = "refund_reversal", "Refund"
        SUBSCRIPTION = "subscription", "Subscription"
        PER_USER = "per_user", "Customers"

    organization = models.ForeignKey("organizations.Organization", on_delete=models.PROTECT, related_name="+")
    branch = models.ForeignKey("branches.Branch", on_delete=models.PROTECT, null=True, blank=True, related_name="+")
    room = models.ForeignKey("spaces.Room", on_delete=models.PROTECT, null=True, blank=True, related_name="+")
    payment = models.ForeignKey("payments.Payment", on_delete=models.PROTECT, null=True, blank=True, related_name="+")
    month = models.DateField(db_index=True)
    kind = models.CharField(max_length=16, choices=Kind.choices)
    base_amount = models.DecimalField(**MONEY, help_text="Revenue, or the count of customers or spaces")
    rate = models.DecimalField(**MONEY, help_text="% for a share of revenue; an amount otherwise")
    amount = models.DecimalField(**MONEY)
    description = models.CharField(max_length=255, blank=True)

    scope_org_field = "organization_id"
    scope_branch_field = "branch_id"

    class Meta:
        ordering = ["-month", "created_at"]
        indexes = [models.Index(fields=["organization", "month"])]
