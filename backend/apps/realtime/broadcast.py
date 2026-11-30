import logging

from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer
from django.utils import timezone

from .consumers import group_name

log = logging.getLogger(__name__)


def broadcast_rooms(room_ids) -> None:
    """Availability listener (runs after commit): tell each room's subscribers that seat status changed."""
    layer = get_channel_layer()
    if layer is None:
        return
    at = timezone.now().isoformat()
    for room_id in room_ids:
        try:
            async_to_sync(layer.group_send)(group_name(room_id), {"type": "seat.status", "room": room_id, "at": at})
        except Exception:  # noqa: BLE001 - Redis being down must never break a booking
            log.warning("seat status broadcast failed for room %s", room_id)
