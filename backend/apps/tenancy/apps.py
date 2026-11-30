from django.apps import AppConfig


def provision_site(sender, instance, **kwargs):
    """Every live organization gets site settings and its <slug>.PLATFORM_DOMAIN address."""
    if instance.deleted_at is None:
        from .services import ensure_site

        ensure_site(instance)


class TenancyConfig(AppConfig):
    name = "apps.tenancy"
    label = "tenancy"

    def ready(self):
        from django.db.models.signals import post_save

        from apps.organizations.models import Organization

        # Module-level receiver: signals hold weak references, so a nested function would be collected.
        post_save.connect(provision_site, sender=Organization, dispatch_uid="tenancy.provision_site")
