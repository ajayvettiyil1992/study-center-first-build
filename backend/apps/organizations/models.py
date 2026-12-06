from django.db import models

from apps.core.models import LIVE, SoftDeleteModel, TimeStampedModel


class Organization(SoftDeleteModel):
    class Status(models.TextChoices):
        ACTIVE = "active", "Active"
        SUSPENDED = "suspended", "Suspended"

    class BusinessType(models.TextChoices):
        STUDY_CENTER = "study_center", "Study center"
        PARKING = "parking", "Parking"
        EVENT_VENUE = "event_venue", "Function hall / events"
        OTHER = "other", "Other"

    name = models.CharField(max_length=200)
    slug = models.SlugField(max_length=80)
    legal_name = models.CharField(max_length=255, blank=True)
    email = models.EmailField(blank=True)
    phone = models.CharField(max_length=20, blank=True)
    website = models.URLField(blank=True)
    tax_id = models.CharField(max_length=32, blank=True, help_text="e.g. GSTIN")
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.ACTIVE)
    class TenantKind(models.TextChoices):
        ORGANIZATION = "organization", "Organisation"
        INDIVIDUAL = "individual", "Private individual"

    tenant_kind = models.CharField(
        max_length=16, choices=TenantKind.choices, default=TenantKind.ORGANIZATION,
        help_text="A private individual sets the price of each spot and pays the platform a share of revenue.")
    business_type = models.CharField(
        max_length=24, choices=BusinessType.choices, default=BusinessType.OTHER,
        help_text="The organization's main kind of business; it picks the illustration on its site.")

    scope_org_field = "id"
    scope_branch_field = None

    class Meta:
        ordering = ["name"]
        constraints = [models.UniqueConstraint(fields=["slug"], condition=LIVE, name="org_slug_unique_live")]

    def __str__(self) -> str:
        return self.name

    def get_scope_ids(self):
        return self.id, None

    def soft_delete_children(self, now) -> None:
        for branch in self.branches.all():
            branch.soft_delete()


class OrganizationSetting(TimeStampedModel):
    organization = models.ForeignKey(Organization, on_delete=models.CASCADE, related_name="settings")
    key = models.CharField(max_length=100)
    value = models.JSONField(default=dict, blank=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["organization", "key"], name="org_setting_unique")]

    def __str__(self) -> str:
        return f"{self.organization}:{self.key}"
