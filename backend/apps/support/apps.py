from django.apps import AppConfig


class SupportConfig(AppConfig):
    name = "apps.support"
    label = "support"
    verbose_name = "Support tickets"
    default_auto_field = "django.db.models.BigAutoField"
