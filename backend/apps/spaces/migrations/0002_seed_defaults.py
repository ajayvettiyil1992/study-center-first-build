"""System default seat categories and facilities (organization = NULL). Not business data: no prices."""

from django.db import migrations

CATEGORIES = [
    ("standard", "Standard", False, "#64748b", 10),
    ("premium", "Premium", True, "#a855f7", 20),
    ("window", "Window", False, "#0ea5e9", 30),
    ("private_cubicle", "Private cubicle", True, "#f59e0b", 40),
    ("group_study", "Group study", False, "#22c55e", 50),
    ("examination", "Examination seat", False, "#0f766e", 60),
]

FACILITIES = [
    ("wifi", "Wi-Fi", "wifi", "any"),
    ("air_conditioning", "Air conditioning", "snowflake", "any"),
    ("power_socket", "Power socket", "plug", "seat"),
    ("reading_lamp", "Reading lamp", "lamp-desk", "seat"),
    ("locker", "Locker", "lock", "any"),
    ("drinking_water", "Drinking water", "glass-water", "branch"),
    ("washroom", "Washroom", "bath", "branch"),
    ("cctv", "CCTV", "cctv", "any"),
    ("parking", "Parking", "car", "branch"),
    ("printer", "Printing", "printer", "any"),
]


def seed(apps, schema_editor):
    SeatCategory = apps.get_model("spaces", "SeatCategory")
    Facility = apps.get_model("spaces", "Facility")
    for code, name, premium, color, order in CATEGORIES:
        SeatCategory.objects.update_or_create(
            organization=None, code=code,
            defaults={"name": name, "is_premium": premium, "color": color, "sort_order": order},
        )
    for code, name, icon, applies in FACILITIES:
        Facility.objects.update_or_create(
            organization=None, code=code, defaults={"name": name, "icon": icon, "applies_to": applies}
        )


class Migration(migrations.Migration):
    dependencies = [("spaces", "0001_initial")]
    operations = [migrations.RunPython(seed, migrations.RunPython.noop)]
