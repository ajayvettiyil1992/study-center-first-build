from django.db import migrations


def seed(apps, schema_editor):
    from apps.accounts.roles import sync_roles

    sync_roles(apps.get_model("accounts", "Role"), apps.get_model("accounts", "Permission"))


class Migration(migrations.Migration):
    """Adds the support ticket permissions to the organization admin, branch manager and receptionist roles."""

    dependencies = [("accounts", "0006_external_login")]
    operations = [migrations.RunPython(seed, migrations.RunPython.noop)]
