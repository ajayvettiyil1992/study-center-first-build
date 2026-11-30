from django.apps import AppConfig


class RealtimeConfig(AppConfig):
    name = "apps.realtime"
    label = "realtime"

    def ready(self):
        from apps.availability.services import on_change

        from .broadcast import broadcast_rooms

        on_change(broadcast_rooms)
