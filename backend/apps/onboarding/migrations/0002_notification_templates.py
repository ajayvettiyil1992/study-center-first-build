"""Notification texts for organisation requests (email + in-app)."""

from django.db import migrations

T = {
    "org_request_new": ("New organisation request from {{ applicant }}",
                        "Hi {{ user.full_name }},\n\n{{ applicant }} asked to {{ kind|lower }}: {{ organisation }}. "
                        "Review it in Organisation requests."),
    "org_request_approved": ("Your organisation request was approved",
                             "Hi {{ user.full_name }},\n\nYour request ({{ kind|lower }}: {{ organisation }}) was "
                             "approved{% if role %} with the role {{ role }}{% endif %}. You now have access to the "
                             "admin dashboard.{% if note %}\n\n{{ note }}{% endif %}"),
    "org_request_rejected": ("Your organisation request was not approved",
                             "Hi {{ user.full_name }},\n\nYour request ({{ kind|lower }}: {{ organisation }}) was not "
                             "approved.\n\nReason: {{ note }}"),
}


def seed(apps, schema_editor):
    NotificationTemplate = apps.get_model("notifications", "NotificationTemplate")
    for code, (subject, body) in T.items():
        for channel in ("email", "in_app"):
            text = body if channel == "email" else body.split("\n\n", 1)[-1]
            NotificationTemplate.objects.get_or_create(organization=None, code=code, channel=channel,
                                                       defaults={"subject": subject, "body": text})


class Migration(migrations.Migration):
    dependencies = [("onboarding", "0001_initial"), ("notifications", "0003_site_link_in_emails")]
    operations = [migrations.RunPython(seed, migrations.RunPython.noop)]
