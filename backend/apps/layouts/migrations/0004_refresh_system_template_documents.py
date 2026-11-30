"""Regenerate platform template documents from code (seat orientation convention: front = local -y)."""

from django.db import migrations


def refresh(apps, schema_editor):
    from apps.layouts.system_templates import SYSTEM_TEMPLATES

    SeatingTemplate = apps.get_model("layouts", "SeatingTemplate")
    builders = {arrangement: build for arrangement, _n, _d, build in SYSTEM_TEMPLATES}
    for template in SeatingTemplate.objects.filter(organization__isnull=True, deleted_at__isnull=True):
        build = builders.get(template.arrangement_type)
        if build is None or template.current_version_id is None:
            continue
        version = template.versions.get(pk=template.current_version_id)
        doc = build()
        version.document = doc
        version.seat_count = sum(1 for o in doc["objects"] if o["type"] == "seat")
        version.save(update_fields=["document", "seat_count"])


class Migration(migrations.Migration):
    dependencies = [("layouts", "0003_rename_layout_objects")]
    operations = [migrations.RunPython(refresh, migrations.RunPython.noop)]
