"""Notification templates, notifications (one per user × channel) and delivery logs."""

from django.conf import settings
from django.db import models

from apps.core.models import TimeStampedModel


class Channel(models.TextChoices):
    IN_APP = "in_app", "In-app"
    EMAIL = "email", "Email"
    WHATSAPP = "whatsapp", "WhatsApp"


class NotificationTemplate(TimeStampedModel):
    """Django-template subject/body. Organization NULL = platform default; an org may override it."""

    organization = models.ForeignKey("organizations.Organization", on_delete=models.CASCADE, null=True, blank=True,
                                     related_name="notification_templates")
    code = models.SlugField(max_length=64)
    channel = models.CharField(max_length=10, choices=Channel.choices)
    subject = models.CharField(max_length=200)
    body = models.TextField()
    is_active = models.BooleanField(default=True)

    scope_org_field = "organization_id"
    scope_branch_field = None

    class Meta:
        ordering = ["code", "channel"]
        constraints = [models.UniqueConstraint(fields=["organization", "code", "channel"],
                                               name="notification_template_unique", nulls_distinct=False)]

    def __str__(self) -> str:
        return f"{self.code}/{self.channel}"

    def get_scope_ids(self):
        return self.organization_id, None


class Notification(TimeStampedModel):
    class Status(models.TextChoices):
        QUEUED = "queued", "Queued"
        SENT = "sent", "Sent"
        FAILED = "failed", "Failed"
        SKIPPED = "skipped", "Skipped (channel not configured)"

    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="notifications")
    organization = models.ForeignKey("organizations.Organization", on_delete=models.SET_NULL, null=True, blank=True,
                                     related_name="+")
    branch = models.ForeignKey("branches.Branch", on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    code = models.SlugField(max_length=64)
    channel = models.CharField(max_length=10, choices=Channel.choices)
    title = models.CharField(max_length=200)
    body = models.TextField()
    status = models.CharField(max_length=8, choices=Status.choices, default=Status.QUEUED, db_index=True)
    attempts = models.PositiveSmallIntegerField(default=0)
    sent_at = models.DateTimeField(null=True, blank=True)
    read_at = models.DateTimeField(null=True, blank=True)
    related_type = models.CharField(max_length=32, blank=True)
    related_id = models.UUIDField(null=True, blank=True)
    link = models.CharField(max_length=255, blank=True)

    scope_org_field = "organization_id"
    scope_branch_field = "branch_id"

    class Meta:
        ordering = ["-created_at"]
        indexes = [models.Index(fields=["user", "channel", "read_at"]),
                   models.Index(fields=["code", "related_id"])]

    def __str__(self) -> str:
        return f"{self.code} → {self.user_id} ({self.channel})"

    def get_scope_ids(self):
        return self.organization_id, self.branch_id


class NotificationLog(models.Model):
    id = models.BigAutoField(primary_key=True)
    notification = models.ForeignKey(Notification, on_delete=models.CASCADE, related_name="logs")
    attempt = models.PositiveSmallIntegerField()
    status = models.CharField(max_length=8)
    provider = models.CharField(max_length=32)
    error = models.TextField(blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["created_at"]

    def __str__(self) -> str:
        return f"{self.notification_id} #{self.attempt} {self.status}"
