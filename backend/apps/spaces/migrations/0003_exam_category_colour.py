"""Examination seats used red (#ef4444), which clashes with error highlighting in the floor designer."""

from django.db import migrations


def recolour(apps, schema_editor):
    SeatCategory = apps.get_model("spaces", "SeatCategory")
    SeatCategory.objects.filter(organization__isnull=True, code="examination", color="#ef4444").update(color="#0f766e")


class Migration(migrations.Migration):
    dependencies = [("spaces", "0002_seed_defaults")]
    operations = [migrations.RunPython(recolour, migrations.RunPython.noop)]
