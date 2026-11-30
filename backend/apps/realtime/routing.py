from django.urls import path

from .consumers import RoomAvailabilityConsumer

websocket_urlpatterns = [
    path("ws/rooms/<uuid:room_id>/availability/", RoomAvailabilityConsumer.as_asgi()),
]
