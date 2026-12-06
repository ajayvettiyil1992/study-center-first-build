from django.db import migrations


def seed(apps, schema_editor):
    from apps.accounts.roles import sync_roles

    sync_roles(apps.get_model("accounts", "Role"), apps.get_model("accounts", "Permission"))


class Migration(migrations.Migration):
    """Adds billing.view and billing.manage to the organization admin role."""

    dependencies = [("accounts", "0004_remove_user_user_email_ci_unique_user_organization_and_more")]
    operations = [migrations.RunPython(seed, migrations.RunPython.noop)]
