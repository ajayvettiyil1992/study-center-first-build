"""Domain provisioning and verification."""

from __future__ import annotations

from django.conf import settings
from django.db import transaction
from django.utils import timezone

from .models import OrganizationDomain, SiteSettings
from .resolver import forget_host


class DomainError(Exception):
    def __init__(self, message: str, field: str = "domain"):
        super().__init__(message)
        self.field = field


def has_own_site(organization) -> bool:
    """Only organisations get a subdomain and custom domains; private individuals do not."""
    return getattr(organization, "tenant_kind", "organization") != "individual"


def subdomain_for(slug: str) -> str:
    return f"{slug}.{settings.PLATFORM_DOMAIN}".lower()


@transaction.atomic
def ensure_site(organization) -> None:
    """Every organization has site settings and a verified `<slug>.<PLATFORM_DOMAIN>` address.

    A private individual's workspace has no address of its own: its spaces are listed on the platform only.
    """
    SiteSettings.objects.get_or_create(organization=organization)
    if not has_own_site(organization):
        for row in OrganizationDomain.objects.filter(organization=organization):
            forget_host(row.domain)
            row.delete()
        return
    wanted = subdomain_for(organization.slug)
    row = OrganizationDomain.objects.filter(organization=organization, kind=OrganizationDomain.Kind.SUBDOMAIN).first()
    if row is None:
        has_primary = OrganizationDomain.objects.filter(organization=organization, is_primary=True).exists()
        row = OrganizationDomain.objects.create(organization=organization, domain=wanted,
                                                kind=OrganizationDomain.Kind.SUBDOMAIN, verified_at=timezone.now(),
                                                is_primary=not has_primary)
    elif row.domain != wanted:
        forget_host(row.domain)
        row.domain = wanted
        row.save(update_fields=["domain", "updated_at"])
    forget_host(wanted)


def normalise_domain(value: str) -> str:
    value = (value or "").strip().lower().rstrip(".")
    for prefix in ("https://", "http://"):
        if value.startswith(prefix):
            value = value[len(prefix):]
    return value.split("/")[0].split(":")[0]


def add_custom_domain(organization, raw: str) -> OrganizationDomain:
    if not has_own_site(organization):
        raise DomainError("Private individuals list their spaces on the platform and cannot add a domain. "
                          "Register as an organisation to get your own address.")
    domain = normalise_domain(raw)
    base = settings.PLATFORM_DOMAIN.lower()
    if domain == base or domain.endswith("." + base):
        raise DomainError("Addresses on the platform domain are assigned automatically. Enter your own domain.")
    if OrganizationDomain.objects.filter(domain=domain).exists():
        raise DomainError("This domain is already registered.")
    if OrganizationDomain.objects.filter(organization=organization, kind=OrganizationDomain.Kind.CUSTOM).count() >= 5:
        raise DomainError("An organization can have at most 5 custom domains.")
    row = OrganizationDomain(organization=organization, domain=domain, kind=OrganizationDomain.Kind.CUSTOM)
    row.full_clean(exclude=["organization", "verification_token"])
    row.save()
    return row


def txt_records(name: str) -> list[str]:
    """TXT strings published at `name` (indirection so tests can replace DNS)."""
    import dns.exception
    import dns.resolver

    try:
        answers = dns.resolver.resolve(name, "TXT", lifetime=5)
    except (dns.resolver.NXDOMAIN, dns.resolver.NoAnswer, dns.resolver.NoNameservers, dns.exception.Timeout):
        return []
    return [b"".join(r.strings).decode(errors="ignore") for r in answers]


def verify_domain(row: OrganizationDomain) -> OrganizationDomain:
    row.last_checked_at = timezone.now()
    if row.kind == OrganizationDomain.Kind.SUBDOMAIN:
        row.verified_at = row.verified_at or timezone.now()
        row.last_check_error = ""
    else:
        found = txt_records(row.verification_record)
        if row.verification_token in found:
            row.verified_at = row.verified_at or timezone.now()
            row.last_check_error = ""
        else:
            row.last_check_error = (f"TXT record {row.verification_record} with value {row.verification_token} "
                                    f"was not found yet. DNS changes can take a while to appear.")
    row.save(update_fields=["verified_at", "last_checked_at", "last_check_error", "updated_at"])
    forget_host(row.domain)
    return row


@transaction.atomic
def make_primary(row: OrganizationDomain) -> OrganizationDomain:
    if not row.is_verified:
        raise DomainError("Verify the domain before making it the main address.")
    OrganizationDomain.objects.filter(organization=row.organization, is_primary=True).update(is_primary=False)
    row.is_primary = True
    row.save(update_fields=["is_primary", "updated_at"])
    return row


def remove_domain(row: OrganizationDomain) -> None:
    if row.kind == OrganizationDomain.Kind.SUBDOMAIN:
        raise DomainError("The platform subdomain cannot be removed.")
    was_primary = row.is_primary
    forget_host(row.domain)
    org = row.organization
    row.delete()
    if was_primary:
        sub = OrganizationDomain.objects.filter(organization=org, kind=OrganizationDomain.Kind.SUBDOMAIN).first()
        if sub:
            sub.is_primary = True
            sub.save(update_fields=["is_primary", "updated_at"])


def primary_url(organization) -> str | None:
    row = (OrganizationDomain.objects.filter(organization=organization, is_primary=True).first()
           or OrganizationDomain.objects.filter(organization=organization, kind="subdomain").first())
    return row.url if row and row.is_verified else None


def default_currency(organization_id) -> str:
    """The organization's default currency (Site settings), else INR."""
    from .models import SiteSettings

    site = SiteSettings.objects.filter(organization_id=organization_id).only("default_currency").first()
    return site.default_currency if site else "INR"
