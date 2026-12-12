"""Host name → organization.

Rules (first match wins):
1. `DEDICATED_ORGANIZATION` is set → always that organization (single-organization install).
2. A platform host (`PLATFORM_DOMAIN`, `www.<PLATFORM_DOMAIN>`, `PLATFORM_EXTRA_HOSTS`) → the main site (None).
3. `<label>.<PLATFORM_DOMAIN>` → the organization owning that subdomain.
4. Any other host → a *verified* custom domain.
Otherwise the host is unknown and the request is refused.
"""

from __future__ import annotations

from dataclasses import dataclass

from django.conf import settings
from django.core.cache import cache

CACHE_SECONDS = 60
_MISSING = "-"


@dataclass(frozen=True)
class Resolution:
    known: bool
    organization: object | None = None
    reason: str = ""


def normalise_host(raw: str) -> str:
    host = (raw or "").strip().lower()
    if host.startswith("["):  # IPv6 literal
        return host.split("]")[0] + "]"
    return host.rsplit(":", 1)[0] if ":" in host else host


def platform_hosts() -> set[str]:
    base = settings.PLATFORM_DOMAIN.lower()
    return {base, f"www.{base}", *[h.lower() for h in settings.PLATFORM_EXTRA_HOSTS]}


def _cache_key(host: str) -> str:
    return f"tenancy:host:{host}"


def forget_host(host: str) -> None:
    cache.delete(_cache_key(normalise_host(host)))


def _organization_for(host: str):
    from apps.organizations.models import Organization

    from .models import OrganizationDomain

    base = settings.PLATFORM_DOMAIN.lower()
    row = OrganizationDomain.objects.select_related("organization").filter(domain=host).first()
    if row is not None:
        if row.kind == OrganizationDomain.Kind.CUSTOM and not row.is_verified:
            return None
        if row.organization.tenant_kind == "individual":  # individuals have no site of their own
            return None
        return row.organization
    # A subdomain whose row has not been created yet (e.g. organizations predating tenancy).
    if host.endswith("." + base):
        label = host[: -len(base) - 1]
        if "." not in label:
            return Organization.objects.filter(slug=label).exclude(tenant_kind="individual").first()
    return None


def resolve(raw_host: str) -> Resolution:
    from apps.organizations.models import Organization

    if settings.DEDICATED_ORGANIZATION:
        org = Organization.objects.filter(slug=settings.DEDICATED_ORGANIZATION).first()
        if org is None:
            return Resolution(False, reason="The dedicated organization does not exist.")
        return Resolution(True, org)
    host = normalise_host(raw_host)
    if host in platform_hosts():
        return Resolution(True, None)
    cached = cache.get(_cache_key(host))
    if cached == _MISSING:
        return Resolution(False, reason="Unknown site.")
    if cached:
        org = Organization.objects.filter(pk=cached).first()
        if org is not None:
            return Resolution(True, org)
    org = _organization_for(host)
    cache.set(_cache_key(host), str(org.pk) if org else _MISSING, CACHE_SECONDS)
    if org is None:
        return Resolution(False, reason="Unknown site.")
    return Resolution(True, org)
