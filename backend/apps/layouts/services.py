"""Layout & template business logic. Views call these; nothing here depends on HTTP."""

from __future__ import annotations

import copy
import uuid
from decimal import ROUND_HALF_UP, Decimal

from django.db import IntegrityError, transaction
from django.db.models import Max, Q
from django.utils import timezone

from apps.spaces.models import Room, Seat, SeatCategory

from . import hooks
from apps.spaces.models import PARKING_CATEGORY_CODES

from .document import SCHEMA_VERSION, ValidationReport, category_of, is_bookable, validate_for_publish, validate_structure
from .models import Layout, LayoutObject, LayoutVersion, SeatingTemplate, TemplateVersion

UNIT_TO_CM = {"m": Decimal("100"), "ft": Decimal("30.48"), "cm": Decimal("1")}


class LayoutError(Exception):
    """Base class for domain errors raised by this module."""


class LayoutValidationError(LayoutError):
    def __init__(self, report: ValidationReport):
        super().__init__("; ".join(report.messages()))
        self.report = report


class RevisionConflict(LayoutError):
    def __init__(self, current_revision: int):
        super().__init__("The layout was changed by someone else. Reload to get the latest draft.")
        self.current_revision = current_revision


class InUseConflict(LayoutError):
    pass


def _d(value: float) -> Decimal:
    return Decimal(str(value)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def _rotation(value: float) -> Decimal:
    r = _d(value)
    return Decimal("0.00") if r >= 360 else r


# ── documents ─────────────────────────────────────────────────────────────


def room_size_cm(room: Room) -> tuple[float, float]:
    factor = UNIT_TO_CM[room.unit]
    return float(room.length * factor), float(room.width * factor)


def document_from_room(room: Room) -> dict:
    """Initial draft for a room that has never been designed: its size plus any existing seats.

    Seats without a `layout_key` (created manually) get one now so they stay linked to the drawing.
    """
    width, height = room_size_cm(room)
    objects = []
    seats = list(Seat.objects.filter(room=room).select_related("category", "zone").order_by("seat_number"))
    for seat in seats:
        if not seat.layout_key:
            seat.layout_key = f"seat-{seat.pk.hex[:12]}"
            seat.save(update_fields=["layout_key", "updated_at"])
        bay = seat.category.code in PARKING_CATEGORY_CODES
        if bay:
            props = {"category": seat.category.code,
                     "vehicle": "two_wheeler" if seat.category.code == "two_wheeler_bay" else "car"}
        else:
            props = {"category": seat.category.code, "tier": seat.tier, "hasPowerSocket": seat.has_power_socket}
        if seat.zone_id:
            props["zone"] = seat.zone.code
        objects.append({
            "id": seat.layout_key, "type": "parking_bay" if bay else "seat", "seatNumber": seat.seat_number,
            "x": float(seat.x), "y": float(seat.y), "width": float(seat.width), "height": float(seat.height),
            "rotation": float(seat.rotation), "properties": props,
        })
    return {"layout_version": SCHEMA_VERSION, "unit": "cm", "room": {"width": width, "height": height},
            "grid": {"size": 10}, "objects": objects}


def get_or_create_layout(room: Room) -> Layout:
    try:
        return Layout.objects.select_related("published_version", "draft_source_template_version__template").get(
            room=room)
    except Layout.DoesNotExist:
        pass
    try:
        with transaction.atomic():
            return Layout.objects.create(room=room, draft_document=document_from_room(room))
    except IntegrityError:  # created concurrently
        return Layout.objects.get(room=room)


def category_lookup(organization_id, branch_id=None) -> dict[str, SeatCategory]:
    """code → category; organization categories override system ones with the same code.

    With a branch, categories that belong to another branch are left out."""
    qs = SeatCategory.objects.filter(Q(organization__isnull=True) | Q(organization_id=organization_id))
    if branch_id is not None:
        qs = qs.filter(Q(branch__isnull=True) | Q(branch_id=branch_id))
    cats = {}
    for cat in qs.order_by("-organization_id"):
        if cat.organization_id is None:
            cats.setdefault(cat.code, cat)
        else:
            cats[cat.code] = cat
    return cats


def validate_layout_document(layout: Layout, document: dict | None = None) -> ValidationReport:
    room = layout.room
    return validate_for_publish(
        document if document is not None else layout.draft_document,
        category_codes=set(category_lookup(room.branch.organization_id, room.branch_id)),
        zone_codes=set(room.zones.values_list("code", flat=True)),
        capacity=room.capacity,
    )


# ── draft ─────────────────────────────────────────────────────────────────


@transaction.atomic
def save_draft(layout: Layout, document: dict, base_revision: int, user, *, source_template_version=None,
               clear_source: bool = False) -> Layout:
    locked = Layout.objects.select_for_update().get(pk=layout.pk)
    if base_revision != locked.draft_revision:
        raise RevisionConflict(locked.draft_revision)
    report = validate_structure(document)
    if not report.valid:
        raise LayoutValidationError(report)
    locked.draft_document = document
    locked.draft_revision += 1
    locked.draft_updated_by = user
    if source_template_version is not None:
        locked.draft_source_template_version = source_template_version
    elif clear_source:
        locked.draft_source_template_version = None
    locked.save()
    return locked


def apply_template(layout: Layout, template_version: TemplateVersion, base_revision: int, user,
                   keep_room_size: bool = False) -> Layout:
    document = copy.deepcopy(template_version.document)
    if keep_room_size:
        document["room"] = copy.deepcopy(layout.draft_document["room"])
    return save_draft(layout, document, base_revision, user, source_template_version=template_version)


def restore_version(layout: Layout, version: LayoutVersion, base_revision: int, user) -> Layout:
    return save_draft(layout, copy.deepcopy(version.document), base_revision, user,
                      source_template_version=version.source_template_version,
                      clear_source=version.source_template_version is None)


# ── publish ───────────────────────────────────────────────────────────────


@transaction.atomic
def publish(layout: Layout, user, notes: str = "") -> tuple[LayoutVersion, dict]:
    """Snapshot the draft as a new immutable version and sync the room's seat inventory to it.

    Seats are matched by `layout_key` == object id, so a seat keeps its identity (and future booking
    history) when moved or renumbered. Seats no longer in the drawing are soft-deleted, unless a
    registered removal guard (e.g. future bookings, added in M4) objects.
    """
    layout = Layout.objects.select_for_update().select_related("room__branch").get(pk=layout.pk)
    room = Room.objects.select_for_update().get(pk=layout.room_id)
    doc = copy.deepcopy(layout.draft_document)
    report = validate_layout_document(layout, doc)
    if not report.valid:
        raise LayoutValidationError(report)

    categories = category_lookup(room.branch.organization_id, room.branch_id)
    zones = {z.code: z for z in room.zones.all()}
    seat_objs = {o["id"]: o for o in doc["objects"] if is_bookable(o)}
    live = list(Seat.objects.select_for_update().filter(room=room))
    existing = {s.layout_key: s for s in live if s.layout_key}

    removed = [s for s in live if not s.layout_key or s.layout_key not in seat_objs]
    conflicts = hooks.check_seat_removal(removed)
    if conflicts:
        raise InUseConflict("Some seats cannot be removed: " + "; ".join(conflicts[:10]))
    if removed:
        Seat.objects.filter(pk__in=[s.pk for s in removed]).update(deleted_at=timezone.now(), updated_at=timezone.now())

    def apply_fields(seat: Seat, obj: dict) -> None:
        props = obj.get("properties", {})
        cat = categories[category_of(obj)]
        seat.category = cat
        seat.x, seat.y = _d(obj["x"]), _d(obj["y"])
        seat.width, seat.height = _d(obj["width"]), _d(obj["height"])
        seat.rotation = _rotation(obj["rotation"])
        seat.tier = props.get("tier") or (Seat.Tier.PREMIUM if cat.is_premium else Seat.Tier.STANDARD)
        seat.has_power_socket = bool(props.get("hasPowerSocket", False))
        seat.zone = zones.get(props.get("zone")) if props.get("zone") else None
        seat.updated_at = timezone.now()

    to_update, renumbered = [], []
    for key, obj in seat_objs.items():
        seat = existing.get(key)
        if seat is None:
            continue
        if seat.seat_number != obj["seatNumber"]:
            renumbered.append(seat)
        to_update.append((seat, obj))
    # Two-phase renumbering avoids transient unique-constraint clashes (e.g. swapping A01 and A02).
    for seat in renumbered:
        seat.seat_number = f"~{uuid.uuid4().hex[:18]}"
    if renumbered:
        Seat.objects.bulk_update(renumbered, ["seat_number"])
    for seat, obj in to_update:
        seat.seat_number = obj["seatNumber"]
        apply_fields(seat, obj)
    fields = ["seat_number", "category", "x", "y", "width", "height", "rotation", "tier", "has_power_socket",
              "zone", "updated_at"]
    if to_update:
        Seat.objects.bulk_update([s for s, _ in to_update], fields)

    created = []
    for key, obj in seat_objs.items():
        if key in existing:
            continue
        seat = Seat(room=room, branch_id=room.branch_id, floor_id=room.floor_id, layout_key=key,
                    seat_number=obj["seatNumber"])
        apply_fields(seat, obj)
        created.append(seat)
    Seat.objects.bulk_create(created)

    factor = UNIT_TO_CM[room.unit]
    room.length = (Decimal(str(doc["room"]["width"])) / factor).quantize(Decimal("0.01"))
    room.width = (Decimal(str(doc["room"]["height"])) / factor).quantize(Decimal("0.01"))
    room.save(update_fields=["length", "width", "updated_at"])

    number = (layout.versions.aggregate(m=Max("version_number"))["m"] or 0) + 1
    version = LayoutVersion.objects.create(
        layout=layout, version_number=number, document=doc, notes=notes[:255], created_by=user,
        seat_count=len(seat_objs), object_count=len(doc["objects"]),
        source_template_version=layout.draft_source_template_version,
    )
    seat_ids = {s.layout_key: s.pk for s in Seat.objects.filter(room=room)}
    LayoutObject.objects.bulk_create([
        LayoutObject(
            version=version, object_id=o["id"], object_type=o["type"], seat_id=seat_ids.get(o["id"]),
            label=o.get("seatNumber") or o.get("label", ""), x=o["x"], y=o["y"], width=o["width"],
            height=o["height"], rotation=o["rotation"], properties=o.get("properties", {}),
        )
        for o in doc["objects"]
    ])
    layout.published_version = version
    layout.save(update_fields=["published_version", "updated_at"])
    summary = {"created": len(created), "updated": len(to_update), "removed": len(removed),
               "renumbered": len(renumbered)}
    return version, summary


# ── templates ─────────────────────────────────────────────────────────────


def _count_seats(document: dict) -> int:
    return sum(1 for o in document.get("objects", []) if is_bookable(o))


@transaction.atomic
def create_template(*, organization, branch, name, description, arrangement_type, document, user,
                    notes: str = "Initial version") -> SeatingTemplate:
    report = validate_structure(document)
    if not report.valid:
        raise LayoutValidationError(report)
    template = SeatingTemplate.objects.create(
        organization=organization, branch=branch, name=name, description=description,
        arrangement_type=arrangement_type, created_by=user,
    )
    version = TemplateVersion.objects.create(template=template, version_number=1, document=document, notes=notes,
                                             seat_count=_count_seats(document), created_by=user)
    template.current_version = version
    template.save(update_fields=["current_version", "updated_at"])
    return template


@transaction.atomic
def add_template_version(template: SeatingTemplate, document: dict, user, notes: str = "") -> TemplateVersion:
    report = validate_structure(document)
    if not report.valid:
        raise LayoutValidationError(report)
    template = SeatingTemplate.objects.select_for_update().get(pk=template.pk)
    number = (template.versions.aggregate(m=Max("version_number"))["m"] or 0) + 1
    version = TemplateVersion.objects.create(template=template, version_number=number, document=document,
                                             notes=notes[:255], seat_count=_count_seats(document), created_by=user)
    template.current_version = version
    template.save(update_fields=["current_version", "updated_at"])
    return version


def duplicate_template(template: SeatingTemplate, *, name, organization, branch, user) -> SeatingTemplate:
    source = template.current_version
    return create_template(
        organization=organization, branch=branch, name=name, description=template.description,
        arrangement_type=template.arrangement_type, document=copy.deepcopy(source.document), user=user,
        notes=f"Duplicated from {template.name} v{source.version_number}",
    )


def template_in_use(template: SeatingTemplate) -> bool:
    return (
        LayoutVersion.objects.filter(source_template_version__template=template).exists()
        or Layout.objects.filter(draft_source_template_version__template=template).exists()
        or hooks.template_in_use(template)
    )


def delete_template(template: SeatingTemplate) -> None:
    if template_in_use(template):
        raise InUseConflict("This template has been used by rooms or events and cannot be deleted. "
                            "Rename it or keep it for history.")
    template.soft_delete()
