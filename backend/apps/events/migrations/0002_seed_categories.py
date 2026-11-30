from django.db import migrations

CATEGORIES = [
    ("workshop", "Workshop", "#6366f1"),
    ("mock_exam", "Mock exam", "#0d9488"),
    ("group_session", "Group study session", "#f59e0b"),
    ("seminar", "Seminar / talk", "#ec4899"),
    ("other", "Other", "#64748b"),
]


def seed(apps, schema_editor):
    EventCategory = apps.get_model("events", "EventCategory")
    for code, name, color in CATEGORIES:
        EventCategory.objects.get_or_create(organization=None, code=code, defaults={"name": name, "color": color})


class Migration(migrations.Migration):
    dependencies = [("events", "0001_initial")]
    operations = [migrations.RunPython(seed, migrations.RunPython.noop)]
