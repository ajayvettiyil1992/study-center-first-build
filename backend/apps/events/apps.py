from django.apps import AppConfig


class EventsConfig(AppConfig):
    name = "apps.events"
    label = "events"

    def ready(self):
        from django.db.models import Q

        from apps.bookings.api import register_customer_link
        from apps.layouts import hooks as layout_hooks

        from . import payables, services
        from .models import EventRegistration

        payables.register()
        layout_hooks.register_template_usage_check(services.seating_template_in_use)
        register_customer_link(lambda scope: Q(event_registrations__in=EventRegistration.objects.filter(
            scope.q("event__organization_id", "event__branch_id"))))
