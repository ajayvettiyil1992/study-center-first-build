"""WebSocket consumers (D13: real-time updates are a projection, never a source of truth).

`ws/rooms/<room>/availability/` streams `{"type": "seat.status", "room", "at"}` whenever seat claims
in the room change. Clients then refetch availability over HTTP, so a message can never grant or
deny a seat by itself. It reveals only that something changed in a room the caller may already see.
"""

from channels.db import database_sync_to_async
from channels.generic.websocket import AsyncJsonWebsocketConsumer


def group_name(room_id: str) -> str:
    return f"room.{room_id}"


@database_sync_to_async
def room_is_visible(room_id: str, user, tenant=None) -> bool:
    """Same rules as the HTTP API, evaluated on the site (organization) the socket connected to."""
    from apps.accounts import rbac
    from apps.availability.api import public_rooms
    from apps.spaces.models import Room
    from apps.tenancy.accounts import can_use_site
    from apps.tenancy.context import use_organization

    with use_organization(tenant):
        if public_rooms().filter(pk=room_id).exists():
            return True
        if user is not None and getattr(user, "is_authenticated", False) and can_use_site(user, tenant):
            scope = rbac.scope_for(user, "spaces.view")
            return Room.objects.filter(pk=room_id).filter(
                scope.q(Room.scope_org_field, Room.scope_branch_field)).exists()
    return False


class RoomAvailabilityConsumer(AsyncJsonWebsocketConsumer):
    async def connect(self):
        self.room_id = str(self.scope["url_route"]["kwargs"]["room_id"])
        if not await room_is_visible(self.room_id, self.scope.get("user"), self.scope.get("tenant")):
            await self.close(code=4404)
            return
        await self.channel_layer.group_add(group_name(self.room_id), self.channel_name)
        await self.accept()
        await self.send_json({"type": "hello", "room": self.room_id})

    async def disconnect(self, code):
        if hasattr(self, "room_id"):
            await self.channel_layer.group_discard(group_name(self.room_id), self.channel_name)

    async def receive_json(self, content, **kwargs):
        if content.get("type") == "ping":
            await self.send_json({"type": "pong"})

    async def seat_status(self, event):
        await self.send_json({"type": "seat.status", "room": event["room"], "at": event["at"]})
