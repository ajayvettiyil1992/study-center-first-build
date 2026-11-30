"""Give organizations created before tenancy their site settings and <slug>.PLATFORM_DOMAIN address."""

from django.conf import settings
from django.db import migrations
from django.utils import timezone


def provision(apps, schema_editor):
    Organization = apps.get_model("organizations", "Organization")
    SiteSettings = apps.get_model("tenancy", "SiteSettings")
    OrganizationDomain = apps.get_model("tenancy", "OrganizationDomain")
    for org in Organization.objects.filter(deleted_at__isnull=True):
        SiteSettings.objects.get_or_create(organization=org)
        domain = f"{org.slug}.{settings.PLATFORM_DOMAIN}".lower()
        if not OrganizationDomain.objects.filter(organization=org, kind="subdomain").exists() and \
                not OrganizationDomain.objects.filter(domain=domain).exists():
            OrganizationDomain.objects.create(organization=org, domain=domain, kind="subdomain", is_primary=True,
                                              verified_at=timezone.now(), verification_token="subdomain")


class Migration(migrations.Migration):
    dependencies = [("tenancy", "0001_initial"), ("organizations", "0001_initial")]
    operations = [migrations.RunPython(provision, migrations.RunPython.noop)]
