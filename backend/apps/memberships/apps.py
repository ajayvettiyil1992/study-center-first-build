from django.apps import AppConfig


class MembershipsConfig(AppConfig):
    name = "apps.memberships"
    label = "memberships"

    def ready(self):
        from apps.bookings.api import register_customer_link
        from apps.pricing.services import register_coverage_provider

        from . import payables, services

        payables.register()
        register_coverage_provider(services.coverage_provider)
        register_customer_link(services.customer_link)
