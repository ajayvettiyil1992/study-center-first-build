"""Payments, refunds, invoices and the webhook log (D9).

A Payment pays for one *payable* (a booking, a membership, an event registration), referenced
generically by (`payable_type`, `payable_id`) so this module does not depend on those apps.
Financial rows are never deleted.
"""

import secrets

from django.conf import settings
from django.db import models

from apps.core.models import TimeStampedModel
from apps.pricing.models import MONEY

ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"


def payment_reference() -> str:
    return "PAY" + "".join(secrets.choice(ALPHABET) for _ in range(9))


class Payment(TimeStampedModel):
    class Status(models.TextChoices):
        CREATED = "created", "Created"
        PENDING = "pending", "Awaiting payment"
        CAPTURED = "captured", "Paid"
        FAILED = "failed", "Failed"
        PARTIALLY_REFUNDED = "partially_refunded", "Partially refunded"
        REFUNDED = "refunded", "Refunded"

    class Method(models.TextChoices):
        ONLINE = "online", "Online"
        CASH = "cash", "Cash"
        UPI = "upi", "UPI (at desk)"
        CARD = "card", "Card (at desk)"
        BANK_TRANSFER = "bank_transfer", "Bank transfer"
        OTHER = "other", "Other"

    reference = models.CharField(max_length=16, unique=True, default=payment_reference, editable=False)
    organization = models.ForeignKey("organizations.Organization", on_delete=models.PROTECT, related_name="+")
    branch = models.ForeignKey("branches.Branch", on_delete=models.PROTECT, related_name="payments")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="payments")
    payable_type = models.CharField(max_length=24)
    payable_id = models.UUIDField()
    description = models.CharField(max_length=255, blank=True)
    amount = models.DecimalField(**MONEY)
    currency = models.CharField(max_length=3, default="INR")
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.CREATED, db_index=True)
    method = models.CharField(max_length=16, choices=Method.choices, default=Method.ONLINE)
    gateway = models.CharField(max_length=16, help_text="razorpay, simulated or offline")
    gateway_account = models.CharField(max_length=8, blank=True, default="",
                                       help_text="Whose account took it online: platform or own (blank = unknown)")
    gateway_order_id = models.CharField(max_length=64, null=True, blank=True, unique=True)
    gateway_payment_id = models.CharField(max_length=64, null=True, blank=True, unique=True)
    failure_reason = models.CharField(max_length=255, blank=True)
    captured_at = models.DateTimeField(null=True, blank=True)
    refunded_amount = models.DecimalField(**MONEY, default=0)
    verified_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
                                    related_name="+", help_text="Staff member who recorded an offline payment")
    note = models.CharField(max_length=255, blank=True)

    scope_org_field = "organization_id"
    scope_branch_field = "branch_id"

    class Meta:
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["payable_type", "payable_id"]),
            models.Index(fields=["branch", "status", "captured_at"]),
            models.Index(fields=["status", "created_at"]),
        ]
        constraints = [
            models.CheckConstraint(condition=models.Q(amount__gt=0), name="payment_amount_positive"),
            models.CheckConstraint(condition=models.Q(refunded_amount__lte=models.F("amount")),
                                   name="payment_refund_not_above_amount"),
        ]

    def __str__(self) -> str:
        return self.reference

    def get_scope_ids(self):
        return self.organization_id, self.branch_id

    @property
    def refundable_amount(self):
        return self.amount - self.refunded_amount if self.status in (
            self.Status.CAPTURED, self.Status.PARTIALLY_REFUNDED) else 0


class Refund(TimeStampedModel):
    class Status(models.TextChoices):
        PENDING = "pending", "Pending"
        PROCESSED = "processed", "Processed"
        FAILED = "failed", "Failed"

    payment = models.ForeignKey(Payment, on_delete=models.PROTECT, related_name="refunds")
    amount = models.DecimalField(**MONEY)
    status = models.CharField(max_length=12, choices=Status.choices, default=Status.PENDING)
    gateway_refund_id = models.CharField(max_length=64, null=True, blank=True, unique=True)
    reason = models.CharField(max_length=255, blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
                                   related_name="+")
    processed_at = models.DateTimeField(null=True, blank=True)

    scope_org_field = "payment__organization_id"
    scope_branch_field = "payment__branch_id"

    class Meta:
        ordering = ["-created_at"]
        constraints = [models.CheckConstraint(condition=models.Q(amount__gt=0), name="refund_amount_positive")]

    def __str__(self) -> str:
        return f"Refund {self.amount} on {self.payment.reference}"

    def get_scope_ids(self):
        return self.payment.get_scope_ids()


class InvoiceSequence(models.Model):
    organization = models.ForeignKey("organizations.Organization", on_delete=models.CASCADE, related_name="+")
    year = models.PositiveSmallIntegerField()
    last_number = models.PositiveIntegerField(default=0)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["organization", "year"], name="invoice_sequence_unique")]

    def __str__(self) -> str:
        return f"{self.organization_id}/{self.year}: {self.last_number}"


class Invoice(TimeStampedModel):
    """Immutable tax invoice / receipt for a captured payment (details are snapshotted)."""

    payment = models.OneToOneField(Payment, on_delete=models.PROTECT, related_name="invoice")
    number = models.CharField(max_length=32)
    organization = models.ForeignKey("organizations.Organization", on_delete=models.PROTECT, related_name="+")
    issued_at = models.DateTimeField()
    seller = models.JSONField(default=dict)
    billed_to = models.JSONField(default=dict)
    lines = models.JSONField(default=list)
    subtotal = models.DecimalField(**MONEY)
    discount = models.DecimalField(**MONEY, default=0)
    tax = models.DecimalField(**MONEY, default=0)
    total = models.DecimalField(**MONEY)
    currency = models.CharField(max_length=3)

    class Meta:
        ordering = ["-issued_at"]
        constraints = [models.UniqueConstraint(fields=["organization", "number"], name="invoice_number_unique")]

    def __str__(self) -> str:
        return self.number

    def get_scope_ids(self):
        return self.payment.get_scope_ids()


class PaymentWebhookLog(models.Model):
    id = models.BigAutoField(primary_key=True)
    gateway = models.CharField(max_length=16)
    event_id = models.CharField(max_length=80, unique=True)
    event_type = models.CharField(max_length=64)
    payload = models.JSONField()
    signature_valid = models.BooleanField()
    processed = models.BooleanField(default=False)
    error = models.CharField(max_length=255, blank=True)
    payment = models.ForeignKey(Payment, on_delete=models.SET_NULL, null=True, blank=True, related_name="webhooks")
    received_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-received_at"]

    def __str__(self) -> str:
        return f"{self.gateway}:{self.event_type}:{self.event_id}"


class OrganizationPaymentSettings(TimeStampedModel):
    """An organization's own gateway credentials (decision 1a: money goes straight to the organization).

    Secrets are stored encrypted (apps.core.crypto) and never returned by the API.
    """

    class Mode(models.TextChoices):
        TEST = "test", "Test mode"
        LIVE = "live", "Live"

    organization = models.OneToOneField("organizations.Organization", on_delete=models.CASCADE,
                                        related_name="payment_settings")
    provider = models.CharField(max_length=16, default="razorpay")
    mode = models.CharField(max_length=4, choices=Mode.choices, default=Mode.TEST)
    key_id = models.CharField(max_length=64)
    key_secret_encrypted = models.TextField()
    webhook_secret_encrypted = models.TextField(blank=True)
    is_active = models.BooleanField(default=True)
    updated_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
                                   related_name="+")
    last_test_at = models.DateTimeField(null=True, blank=True)
    last_test_ok = models.BooleanField(null=True)
    last_test_message = models.CharField(max_length=255, blank=True)

    scope_org_field = "organization_id"
    scope_branch_field = None

    class Meta:
        verbose_name_plural = "organization payment settings"

    def __str__(self) -> str:
        return f"{self.provider} ({self.mode}) for {self.organization_id}"

    def get_scope_ids(self):
        return self.organization_id, None

    @property
    def key_secret(self) -> str:
        from apps.core.crypto import decrypt

        return decrypt(self.key_secret_encrypted)

    @property
    def webhook_secret(self) -> str:
        from apps.core.crypto import decrypt

        return decrypt(self.webhook_secret_encrypted)


class PaymentProfile(TimeStampedModel):
    """How an organization collects online payments.

    * platform — through the platform's gateway; the platform settles to the active payout bank account.
    * own      — through the organization's own Razorpay account (OrganizationPaymentSettings).
    Private individuals always use the platform.
    """

    class Collection(models.TextChoices):
        PLATFORM = "platform", "Platform payment gateway"
        OWN = "own", "Own payment gateway"

    organization = models.OneToOneField("organizations.Organization", on_delete=models.CASCADE,
                                        related_name="payment_profile")
    collection_mode = models.CharField(max_length=8, choices=Collection.choices, default=Collection.PLATFORM)
    updated_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
                                   related_name="+")

    def get_scope_ids(self):
        return self.organization_id, None


class PayoutBankAccount(TimeStampedModel):
    """A bank account the platform settles to. Several may be saved; exactly one is used at a time."""

    class AccountType(models.TextChoices):
        SAVINGS = "savings", "Savings"
        CURRENT = "current", "Current"

    organization = models.ForeignKey("organizations.Organization", on_delete=models.CASCADE,
                                     related_name="payout_accounts")
    nickname = models.CharField(max_length=60, blank=True)
    holder_name = models.CharField(max_length=120)
    account_number_encrypted = models.TextField()
    account_last4 = models.CharField(max_length=4)
    account_type = models.CharField(max_length=8, choices=AccountType.choices, default=AccountType.SAVINGS)
    ifsc = models.CharField(max_length=11)
    bank_name = models.CharField(max_length=120, blank=True)
    branch_name = models.CharField(max_length=160, blank=True)
    address = models.CharField(max_length=300, blank=True)
    city = models.CharField(max_length=80, blank=True)
    state = models.CharField(max_length=80, blank=True)
    micr = models.CharField(max_length=12, blank=True)
    is_active = models.BooleanField(default=False)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
                                   related_name="+")

    scope_org_field = "organization_id"
    scope_branch_field = None

    class Meta:
        ordering = ["-is_active", "-created_at"]
        constraints = [
            models.UniqueConstraint(fields=["organization"], condition=models.Q(is_active=True),
                                    name="one_active_payout_account"),
        ]

    def __str__(self) -> str:
        return f"{self.bank_name or self.ifsc} ••{self.account_last4}"

    def get_scope_ids(self):
        return self.organization_id, None

    @property
    def account_number(self) -> str:
        from apps.core.crypto import decrypt

        return decrypt(self.account_number_encrypted)
