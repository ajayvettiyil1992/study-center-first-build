from django.db import migrations


def seed(apps, schema_editor):
    from apps.accounts.roles import sync_roles

    sync_roles(apps.get_model("accounts", "Role"), apps.get_model("accounts", "Permission"))


class Migration(migrations.Migration):
    dependencies = [("accounts", "0002_initial")]
    operations = [migrations.RunPython(seed, migrations.RunPython.noop)]
