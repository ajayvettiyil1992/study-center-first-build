"""Per-organization sites: the addresses an organization is served on, and its branding.

* Every organization automatically gets `<slug>.<PLATFORM_DOMAIN>` (a *subdomain* row, verified).
* It may add *custom* domains (e.g. `study.acme.com`), proven with a DNS TXT record before use.
* `SiteSettings` holds the customer-facing branding and organization-wide defaults.
"""

import secrets

from django.conf import settings
from django.core.validators import RegexValidator
from django.db import models
from django.db.models.functions import Lower

from apps.core.models import TimeStampedModel

HOSTNAME = RegexValidator(
    r"^(?=.{1,253}$)(?!-)([a-z0-9-]{1,63}(?<!-)\.)+[a-z]{2,63}$|^(?=.{1,253}$)([a-z0-9-]{1,63}\.)*localhost$",
    "Enter a valid domain name, such as study.example.com.",
)


def verification_token() -> str:
    return "scp-verify-" + secrets.token_urlsafe(18)


class OrganizationDomain(TimeStampedModel):
    class Kind(models.TextChoices):
        SUBDOMAIN = "subdomain", "Platform subdomain"
        CUSTOM = "custom", "Custom domain"

    organization = models.ForeignKey("organizations.Organization", on_delete=models.CASCADE, related_name="domains")
    domain = models.CharField(max_length=253, validators=[HOSTNAME])
    kind = models.CharField(max_length=10, choices=Kind.choices)
    is_primary = models.BooleanField(default=False)
    verification_token = models.CharField(max_length=64, default=verification_token, editable=False)
    verified_at = models.DateTimeField(null=True, blank=True)
    last_checked_at = models.DateTimeField(null=True, blank=True)
    last_check_error = models.CharField(max_length=255, blank=True)

    scope_org_field = "organization_id"
    scope_branch_field = None

    class Meta:
        ordering = ["organization", "-is_primary", "domain"]
        constraints = [
            models.UniqueConstraint(Lower("domain"), name="organization_domain_unique"),
            models.UniqueConstraint(fields=["organization"], condition=models.Q(is_primary=True),
                                    name="one_primary_domain_per_organization"),
        ]

    def __str__(self) -> str:
        return self.domain

    def get_scope_ids(self):
        return self.organization_id, None

    @property
    def is_verified(self) -> bool:
        return self.verified_at is not None

    @property
    def verification_record(self) -> str:
        return f"_scp-verify.{self.domain}"

    @property
    def url(self) -> str:
        port = f":{settings.PUBLIC_URL_PORT}" if settings.PUBLIC_URL_PORT else ""
        return f"{settings.PUBLIC_URL_SCHEME}://{self.domain}{port}"

    def save(self, *args, **kwargs):
        self.domain = self.domain.strip().lower().rstrip(".")
        super().save(*args, **kwargs)


class SiteSettings(TimeStampedModel):
    """Branding of an organization's customer site plus organization-wide defaults."""

    organization = models.OneToOneField("organizations.Organization", on_delete=models.CASCADE,
                                        related_name="site_settings")
    display_name = models.CharField(max_length=120, blank=True, help_text="Defaults to the organization name")
    tagline = models.CharField(max_length=200, blank=True)
    hero_title = models.CharField(max_length=160, blank=True)
    hero_subtitle = models.CharField(max_length=300, blank=True)
    logo = models.ImageField(upload_to="branding/", blank=True)
    signin_photo = models.ImageField(upload_to="branding/", blank=True,
                                     help_text="A photo of the study hall, shown beside the sign-in form")
    primary_color = models.CharField(
        max_length=7, default="#2b36ff",
        validators=[RegexValidator(r"^#[0-9a-fA-F]{6}$", "Use a hex colour like #1d4ed8.")])
    support_email = models.EmailField(blank=True)
    support_phone = models.CharField(max_length=30, blank=True)
    default_timezone = models.CharField(max_length=64, default="Asia/Kolkata")
    default_currency = models.CharField(max_length=3, default="INR")
    list_on_platform = models.BooleanField(default=True,
                                           help_text="Show this organization's centers on the platform's main site")

    scope_org_field = "organization_id"
    scope_branch_field = None

    class Meta:
        verbose_name_plural = "site settings"

    def __str__(self) -> str:
        return f"Site of {self.organization}"

    def get_scope_ids(self):
        return self.organization_id, None

    @property
    def name(self) -> str:
        return self.display_name or self.organization.name
