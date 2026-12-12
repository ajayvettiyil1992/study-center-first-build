"""Private individuals list their spaces on the platform only: they keep no subdomain or custom domain."""

from django.db import migrations


def drop_domains(apps, schema_editor):
    OrganizationDomain = apps.get_model("tenancy", "OrganizationDomain")
    OrganizationDomain.objects.filter(organization__tenant_kind="individual").delete()


class Migration(migrations.Migration):
    dependencies = [("tenancy", "0004_signin_photo"), ("organizations", "0003_organization_tenant_kind")]
    operations = [migrations.RunPython(drop_domains, migrations.RunPython.noop)]
