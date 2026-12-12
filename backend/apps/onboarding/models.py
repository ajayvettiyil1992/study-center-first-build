"""Individual accounts asking to become organisation users, decided by a platform administrator.

Two kinds of request:
* create — register a new organisation (it gets its own subdomain); the applicant becomes its admin.
* join   — become a member (staff) of an existing organisation, with the role the administrator grants.
"""

from django.conf import settings
from django.db import models

from apps.core.models import TimeStampedModel


class OrganizationRequest(TimeStampedModel):
    class Kind(models.TextChoices):
        CREATE = "create", "Register a new organisation"
        JOIN = "join", "Join an existing organisation"

    class Status(models.TextChoices):
        PENDING = "pending", "Pending"
        APPROVED = "approved", "Approved"
        REJECTED = "rejected", "Rejected"
        CANCELLED = "cancelled", "Cancelled"

    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="organization_requests")
    kind = models.CharField(max_length=8, choices=Kind.choices)
    status = models.CharField(max_length=10, choices=Status.choices, default=Status.PENDING, db_index=True)
    # create
    name = models.CharField(max_length=200, blank=True)
    legal_name = models.CharField(max_length=255, blank=True)
    tax_id = models.CharField(max_length=32, blank=True)
    business_type = models.CharField(max_length=24, blank=True)
    subdomain = models.SlugField(max_length=40, blank=True, help_text="Requested label for <label>.PLATFORM_DOMAIN")
    email = models.EmailField(blank=True)
    phone = models.CharField(max_length=20, blank=True)
    # join
    target_organization = models.ForeignKey("organizations.Organization", on_delete=models.CASCADE, null=True,
                                            blank=True, related_name="join_requests")
    message = models.CharField(max_length=1000, blank=True)
    # decision
    decided_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
                                   related_name="+")
    decided_at = models.DateTimeField(null=True, blank=True)
    decision_note = models.CharField(max_length=500, blank=True)
    granted_role = models.CharField(max_length=32, blank=True)
    organization = models.ForeignKey("organizations.Organization", on_delete=models.SET_NULL, null=True, blank=True,
                                     related_name="+", help_text="The organisation created or joined on approval")

    class Meta:
        ordering = ["-created_at"]
        constraints = [
            models.UniqueConstraint(fields=["user"], condition=models.Q(status="pending"),
                                    name="one_pending_org_request_per_user"),
        ]

    def __str__(self) -> str:
        return f"{self.get_kind_display()} · {self.user} · {self.status}"

    def get_scope_ids(self):
        org = self.organization_id or self.target_organization_id
        return org, None
