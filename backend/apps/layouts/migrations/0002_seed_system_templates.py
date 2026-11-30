from django.db import migrations


def seed(apps, schema_editor):
    from apps.layouts.system_templates import SYSTEM_TEMPLATES

    SeatingTemplate = apps.get_model("layouts", "SeatingTemplate")
    TemplateVersion = apps.get_model("layouts", "TemplateVersion")
    for arrangement, name, description, build in SYSTEM_TEMPLATES:
        template, created = SeatingTemplate.objects.get_or_create(
            organization=None, branch=None, name=name, deleted_at=None,
            defaults={"description": description, "arrangement_type": arrangement},
        )
        if not created:
            continue
        doc = build()
        version = TemplateVersion.objects.create(
            template=template, version_number=1, document=doc, notes="Platform template",
            seat_count=sum(1 for o in doc["objects"] if o["type"] == "seat"),
        )
        template.current_version = version
        template.save(update_fields=["current_version"])


class Migration(migrations.Migration):
    dependencies = [("layouts", "0001_initial")]
    operations = [migrations.RunPython(seed, migrations.RunPython.noop)]
