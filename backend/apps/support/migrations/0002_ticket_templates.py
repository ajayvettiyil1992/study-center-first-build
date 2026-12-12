"""Notification texts for support tickets (email + in-app). Organizations can override them."""

from django.db import migrations

T = {
    "ticket_opened": ("New ticket {{ reference }}: {{ subject }}",
                      "Hi {{ user.full_name }},\n\n{{ author }} opened ticket {{ reference }}"
                      "{% if branch %} about {{ branch }}{% endif %}: {{ subject }}\n\n{{ message }}"),
    "ticket_reply": ("Reply on ticket {{ reference }}",
                     "Hi {{ user.full_name }},\n\n{{ author }} replied on ticket {{ reference }} ({{ subject }}):"
                     "\n\n{{ message }}"),
    "ticket_status": ("Ticket {{ reference }} is {{ status|lower }}",
                      "Hi {{ user.full_name }},\n\nYour ticket {{ reference }} ({{ subject }}) is now "
                      "{{ status|lower }}.\n\n{{ message }}"),
}


def seed(apps, schema_editor):
    NotificationTemplate = apps.get_model("notifications", "NotificationTemplate")
    for code, (subject, body) in T.items():
        for channel in ("email", "in_app"):
            text = body if channel == "email" else body.split("\n\n", 1)[-1]
            NotificationTemplate.objects.get_or_create(organization=None, code=code, channel=channel,
                                                       defaults={"subject": subject, "body": text})


class Migration(migrations.Migration):
    dependencies = [("support", "0001_initial"), ("notifications", "0003_site_link_in_emails")]
    operations = [migrations.RunPython(seed, migrations.RunPython.noop)]
