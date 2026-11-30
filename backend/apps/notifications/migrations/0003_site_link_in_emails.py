"""Add a "{{ site_name }} - {{ site_url }}" footer to the platform's email templates."""

from django.db import migrations

FOOTER = "\n\n{{ site_name }}{% if site_url %} - {{ site_url }}{% endif %}"


def add_footer(apps, schema_editor):
    NotificationTemplate = apps.get_model("notifications", "NotificationTemplate")
    for t in NotificationTemplate.objects.filter(organization__isnull=True, channel="email"):
        if "site_name" not in t.body:
            t.body = t.body.rstrip() + FOOTER
            t.save(update_fields=["body"])


class Migration(migrations.Migration):
    dependencies = [("notifications", "0002_seed_templates")]
    operations = [migrations.RunPython(add_footer, migrations.RunPython.noop)]
