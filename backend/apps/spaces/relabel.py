"""Rename seats and change their category, also in rooms drawn in the floor designer.

A designed room keeps its seats in two places: the Seat rows (what is booked) and the layout documents
(what is drawn). A rename or category change here updates both, so the next publish from the designer
keeps it instead of undoing it. The published version is patched in place: it is what customers see,
and only labels and categories change, never the drawing itself.
"""

from __future__ import annotations

import re
import uuid

from django.db import transaction
from django.utils import timezone

from .models import PARKING_CATEGORY_CODES, Room, Seat, SeatCategory

NUMBER_RE = re.compile(r"^\S(.*\S)?$")


class RelabelError(Exception):
    def __init__(self, message: str, field: str = "seats"):
        super().__init__(message)
        self.field = field


def check_category(category: SeatCategory, room: Room) -> None:
    """A seat may use a category of its organisation (or a platform one), of its branch, of its kind."""
    if category.organization_id not in (None, room.branch.organization_id):
        raise RelabelError("This category belongs to another organisation.", "category")
    if category.branch_id not in (None, room.branch_id):
        raise RelabelError(f"'{category.name}' is only for another branch.", "category")
    bay = category.code in PARKING_CATEGORY_CODES
    if bay != (room.category == Room.Category.PARKING):
        raise RelabelError("Parking bays need a parking category, and seats a seat category.", "category")


def clean_number(value: str) -> str:
    value = re.sub(r"\s+", " ", (value or "").strip())
    if not value or len(value) > 20 or not NUMBER_RE.match(value):
        raise RelabelError("A seat name needs 1 to 20 characters.", "seat_number")
    return value


@transaction.atomic
def relabel_seats(room: Room, changes: list[dict]) -> list[Seat]:
    """changes: [{"seat": Seat id, "seat_number"?: str, "category"?: SeatCategory}] for seats of one room."""
    live = {s.id: s for s in Seat.objects.select_for_update().select_related("category").filter(room=room)}
    touched: dict = {}
    for ch in changes:
        seat = live.get(ch["seat"])
        if seat is None:
            raise RelabelError("A seat is not in this room, or was removed.")
        if seat.id in touched:
            raise RelabelError(f"Seat {seat.seat_number} is listed twice.")
        touched[seat.id] = ch

    # The names after the change must stay unique in the room (case-insensitive, as in the designer).
    final = {sid: clean_number(touched[sid]["seat_number"]) if touched.get(sid, {}).get("seat_number") is not None
             else s.seat_number for sid, s in live.items()}
    seen: dict[str, str] = {}
    for sid, number in final.items():
        if number.upper() in seen:
            raise RelabelError(f"Two seats would both be called {number}.", "seat_number")
        seen[number.upper()] = sid

    renamed = [live[sid] for sid in touched if final[sid] != live[sid].seat_number]
    # Two phases so swaps (A01 <-> A02) do not trip the unique constraint.
    for seat in renamed:
        seat.seat_number = f"~{uuid.uuid4().hex[:18]}"
    if renamed:
        Seat.objects.bulk_update(renamed, ["seat_number"])

    now = timezone.now()
    for sid, ch in touched.items():
        seat = live[sid]
        seat.seat_number = final[sid]
        category = ch.get("category")
        if category is not None and category.id != seat.category_id:
            check_category(category, room)
            seat.category = category
        seat.updated_at = now
    seats = [live[sid] for sid in touched]
    Seat.objects.bulk_update(seats, ["seat_number", "category", "updated_at"])
    sync_layout(room, seats)
    return seats


def sync_layout(room: Room, seats: list[Seat]) -> None:
    """Write the seats' names and categories into the room's draft and published layout."""
    from apps.layouts.models import Layout, LayoutObject

    layout = Layout.objects.select_for_update(of=("self",)).filter(room=room).select_related("published_version").first()
    by_key = {s.layout_key: s for s in seats if s.layout_key}
    if layout is None or not by_key:
        return

    def patch(document: dict) -> bool:
        changed = False
        for obj in document.get("objects", []):
            seat = by_key.get(obj.get("id"))
            if seat is None:
                continue
            props = obj.setdefault("properties", {})
            if obj.get("seatNumber") != seat.seat_number or props.get("category") != seat.category.code:
                obj["seatNumber"], props["category"] = seat.seat_number, seat.category.code
                changed = True
        return changed

    if patch(layout.draft_document):
        layout.draft_revision += 1  # an open designer reloads instead of saving over the change
        layout.save(update_fields=["draft_document", "draft_revision", "updated_at"])
    version = layout.published_version
    if version is not None and patch(version.document):
        version.save(update_fields=["document", "updated_at"])
        for obj in LayoutObject.objects.filter(version=version, object_id__in=list(by_key)):
            seat = by_key[obj.object_id]
            obj.label = seat.seat_number
            obj.properties = {**(obj.properties or {}), "category": seat.category.code}
            obj.save(update_fields=["label", "properties"])
