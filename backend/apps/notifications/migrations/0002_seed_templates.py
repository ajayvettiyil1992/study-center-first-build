"""Platform default notification templates (email + in-app). Organizations can override them."""

from django.db import migrations

T = {
    "booking_confirmed": ("Booking {{ reference }} confirmed",
                          "Hi {{ user.full_name }},\n\nYour booking {{ reference }} at {{ branch }} is confirmed.\n"
                          "Seat(s): {{ seats }}\nFrom: {{ start }}\nUntil: {{ end }}\n\n"
                          "Show the QR code in your account at the reception desk to check in."),
    "booking_cancelled": ("Booking {{ reference }} cancelled",
                          "Hi {{ user.full_name }},\n\nYour booking {{ reference }} at {{ branch }} ({{ start }}) "
                          "has been cancelled.{% if refund_percent %} A refund of {{ refund_percent }}% of the "
                          "amount paid is on its way.{% endif %}"),
    "booking_reminder": ("Reminder: your seat at {{ branch }} starts soon",
                         "Hi {{ user.full_name }},\n\nYour booking {{ reference }} (seat {{ seats }}) starts at "
                         "{{ start }}."),
    "payment_received": ("Payment received: {{ currency }} {{ amount }}",
                         "Hi {{ user.full_name }},\n\nWe received {{ currency }} {{ amount }} for {{ description }}."
                         "{% if invoice %}\nInvoice: {{ invoice }} (download it from your account).{% endif %}"),
    "payment_refunded": ("Refund issued: {{ currency }} {{ amount }}",
                         "Hi {{ user.full_name }},\n\nA refund of {{ currency }} {{ amount }} was issued for payment "
                         "{{ reference }}. Reason: {{ reason }}. Depending on your bank it can take 5–7 working days "
                         "to appear."),
    "membership_activated": ("Your {{ plan }} membership is active",
                             "Hi {{ user.full_name }},\n\nYour membership {{ reference }} at {{ branch }} runs from "
                             "{{ start }} to {{ end }}.{% if seat %}\nYour reserved seat: {{ seat }}.{% endif %}"),
    "membership_expiring": ("Your {{ plan }} membership ends soon",
                            "Hi {{ user.full_name }},\n\nYour membership {{ reference }} ends on {{ end }}. Renew it "
                            "from your account to keep your access{% if seat %} and seat {{ seat }}{% endif %}."),
    "event_registered": ("You're registered: {{ event }}",
                         "Hi {{ user.full_name }},\n\nYou are registered for {{ event }} on {{ start }} at {{ branch }}"
                         ", room {{ room }}.{% if seat %} Your seat: {{ seat }}.{% endif %}"),
    "event_reminder": ("Tomorrow: {{ event }}",
                       "Hi {{ user.full_name }},\n\n{{ event }} starts on {{ start }} at {{ branch }}, room {{ room }}."
                       "{% if seat %} Your seat: {{ seat }}.{% endif %}"),
    "event_registration_cancelled": ("Registration cancelled: {{ event }}",
                                     "Hi {{ user.full_name }},\n\nYour registration {{ reference }} for {{ event }} "
                                     "was cancelled.{% if refund_percent %} {{ refund_percent }}% of the amount paid "
                                     "will be refunded.{% endif %}"),
    "event_cancelled": ("Event cancelled: {{ event }}",
                        "Hi {{ user.full_name }},\n\nUnfortunately {{ event }} on {{ start }} has been cancelled. "
                        "{{ reason }}\nAny amount you paid will be refunded in full."),
}


def seed(apps, schema_editor):
    NotificationTemplate = apps.get_model("notifications", "NotificationTemplate")
    for code, (subject, body) in T.items():
        for channel in ("email", "in_app"):
            text = body if channel == "email" else body.split("\n\n", 1)[-1]
            NotificationTemplate.objects.get_or_create(organization=None, code=code, channel=channel,
                                                       defaults={"subject": subject, "body": text})


class Migration(migrations.Migration):
    dependencies = [("notifications", "0001_initial")]
    operations = [migrations.RunPython(seed, migrations.RunPython.noop)]
