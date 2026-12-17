"""Layout document: the single source of truth for 2D editing, 3D rendering and seat inventory.

Canonical geometry (docs/architecture/05-layout-document.md):
* Units are centimetres. Origin is the room's top-left corner, +x right, +y down.
* Every object is a box: (x, y) is the top-left corner of the *unrotated* box, width along x,
  height along y. `rotation` is degrees clockwise about the box centre.
* Walls, partitions, doors and windows are boxes too (width = length, height = thickness).

Two validation levels:
* `validate_structure` runs on every draft save: JSON schema, unique ids, unique seat numbers.
* `validate_for_publish` adds the semantic checks needed before seats become bookable inventory.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field

from jsonschema import Draft202012Validator

from .geometry import bounds, flatten, outline_problems, point_in_polygon

SCHEMA_VERSION = 1
MAX_OBJECTS = 3000
MAX_CORNERS = 64

OBJECT_TYPES = [
    "seat", "desk", "chair", "table", "round_table", "wall", "door", "window", "partition", "cabinet", "label",
    "parking_bay", "lane", "pillar",
]
# Objects that become bookable `Seat` rows when a layout is published. A parking bay is booked exactly like a
# seat; its vehicle (car or two-wheeler) picks its seat category.
BOOKABLE_TYPES = frozenset({"seat", "parking_bay"})
VEHICLES = ("car", "two_wheeler")


def is_bookable(obj: dict) -> bool:
    return obj.get("type") in BOOKABLE_TYPES


def default_category(obj: dict) -> str:
    """The seat category code an object books as when it does not name one."""
    if obj.get("type") == "parking_bay":
        return {"car": "car_bay", "two_wheeler": "two_wheeler_bay"}[obj.get("properties", {}).get("vehicle", "car")]
    return "standard"


def category_of(obj: dict) -> str:
    return obj.get("properties", {}).get("category") or default_category(obj)
STRUCTURAL_TYPES = {"wall", "door", "window", "partition"}

_num = {"type": "number"}
_size = {"type": "number", "exclusiveMinimum": 0, "maximum": 100000}

SCHEMA = {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "type": "object",
    "required": ["layout_version", "unit", "room", "objects"],
    "additionalProperties": False,
    "properties": {
        "layout_version": {"const": SCHEMA_VERSION},
        "unit": {"const": "cm"},
        "room": {
            "type": "object",
            "required": ["width", "height"],
            "additionalProperties": False,
            "properties": {
                "width": {"type": "number", "minimum": 50, "maximum": 100000},
                "height": {"type": "number", "minimum": 50, "maximum": 100000},
                # A free-form floor (see geometry.py); without it the room is the width × height rectangle.
                "outline": {
                    "type": "array", "minItems": 3, "maxItems": MAX_CORNERS,
                    "items": {
                        "type": "object", "required": ["x", "y"], "additionalProperties": False,
                        "properties": {
                            "x": {"type": "number", "minimum": 0, "maximum": 100000},
                            "y": {"type": "number", "minimum": 0, "maximum": 100000},
                            "r": {"type": "number", "minimum": 0, "maximum": 50000},
                            "bend": {"type": "number", "minimum": -50000, "maximum": 50000},
                        },
                    },
                },
                "wall": {
                    "type": "object", "additionalProperties": False,
                    "properties": {"thickness": {"type": "number", "minimum": 0, "maximum": 100}},
                },
            },
        },
        # Where the uploaded floor-plan image sits under the drawing, for tracing (designer only).
        "background": {
            "type": "object", "required": ["x", "y", "width", "height"], "additionalProperties": False,
            "properties": {
                "x": {"type": "number", "minimum": -100000, "maximum": 200000},
                "y": {"type": "number", "minimum": -100000, "maximum": 200000},
                "width": _size, "height": _size,
                "opacity": {"type": "number", "minimum": 0, "maximum": 1},
                "locked": {"type": "boolean"},
                "hidden": {"type": "boolean"},
            },
        },
        "grid": {
            "type": "object",
            "additionalProperties": False,
            "properties": {"size": {"type": "number", "minimum": 1, "maximum": 500}},
        },
        "objects": {"type": "array", "maxItems": MAX_OBJECTS, "items": {"$ref": "#/$defs/object"}},
    },
    "$defs": {
        "object": {
            "type": "object",
            "required": ["id", "type", "x", "y", "width", "height", "rotation"],
            "additionalProperties": False,
            "properties": {
                "id": {"type": "string", "pattern": "^[A-Za-z0-9_-]{1,64}$"},
                "type": {"enum": OBJECT_TYPES},
                "x": {**_num, "minimum": -100000, "maximum": 200000},
                "y": {**_num, "minimum": -100000, "maximum": 200000},
                "width": _size,
                "height": _size,
                "rotation": {"type": "number", "minimum": 0, "exclusiveMaximum": 360},
                "label": {"type": "string", "maxLength": 100},
                "seatNumber": {"type": "string", "minLength": 1, "maxLength": 20, "pattern": "^\\S(.*\\S)?$"},
                "groupId": {"type": ["string", "null"], "maxLength": 64},
                "locked": {"type": "boolean"},
                "properties": {
                    "type": "object",
                    "additionalProperties": False,
                    "properties": {
                        "category": {"type": "string", "maxLength": 64},
                        "tier": {"enum": ["standard", "premium"]},
                        "hasPowerSocket": {"type": "boolean"},
                        "zone": {"type": ["string", "null"], "maxLength": 32},
                        "color": {"type": "string", "pattern": "^#[0-9a-fA-F]{6}$"},
                        "swing": {"enum": ["left", "right", "none"]},
                        "fontSize": {"type": "number", "minimum": 4, "maximum": 400},
                        "vehicle": {"enum": list(VEHICLES)},
                        # wall, partition, lane: how far the middle bows out from straight (cm)
                        "bend": {"type": "number", "minimum": -50000, "maximum": 50000},
                        # seat: closed in by panels on every side, with a door in the back or a side
                        "cabin": {
                            "type": "object",
                            "additionalProperties": False,
                            "required": ["door"],
                            "properties": {
                                "door": {"enum": ["back", "left", "right"]},
                                "swing": {"enum": ["left", "right", "none"]},
                                "height": {"type": "number", "minimum": 50, "maximum": 400},
                            },
                        },
                    },
                },
            },
            "allOf": [{"if": {"properties": {"type": {"enum": sorted(BOOKABLE_TYPES)}}},
                       "then": {"required": ["seatNumber"]}}],
        }
    },
}

_validator = Draft202012Validator(SCHEMA)


@dataclass
class Issue:
    code: str
    message: str
    object_ids: list[str] = field(default_factory=list)

    def as_dict(self) -> dict:
        return {"code": self.code, "message": self.message, "object_ids": self.object_ids}


@dataclass
class ValidationReport:
    errors: list[Issue] = field(default_factory=list)
    warnings: list[Issue] = field(default_factory=list)
    stats: dict = field(default_factory=dict)

    @property
    def valid(self) -> bool:
        return not self.errors

    def as_dict(self) -> dict:
        return {
            "valid": self.valid,
            "errors": [e.as_dict() for e in self.errors],
            "warnings": [w.as_dict() for w in self.warnings],
            "stats": self.stats,
        }

    def messages(self) -> list[str]:
        return [e.message for e in self.errors]


def empty_document(width: float = 1000, height: float = 800) -> dict:
    return {"layout_version": SCHEMA_VERSION, "unit": "cm", "room": {"width": width, "height": height},
            "grid": {"size": 10}, "objects": []}


def _path(err) -> str:
    return "/".join(str(p) for p in err.absolute_path) or "document"


def validate_structure(doc) -> ValidationReport:
    report = ValidationReport()
    if not isinstance(doc, dict):
        report.errors.append(Issue("invalid_document", "Layout document must be a JSON object."))
        return report
    schema_errors = sorted(_validator.iter_errors(doc), key=lambda e: list(e.absolute_path))
    for err in schema_errors[:20]:
        ids = []
        path = list(err.absolute_path)
        if len(path) >= 2 and path[0] == "objects" and isinstance(path[1], int):
            obj = doc.get("objects", [])[path[1]] if path[1] < len(doc.get("objects", [])) else None
            if isinstance(obj, dict) and isinstance(obj.get("id"), str):
                ids = [obj["id"]]
        report.errors.append(Issue("schema", f"{_path(err)}: {err.message}", ids))
    if report.errors:
        return report

    seen_ids: dict[str, int] = {}
    numbers: dict[str, list[str]] = {}
    for obj in doc["objects"]:
        seen_ids[obj["id"]] = seen_ids.get(obj["id"], 0) + 1
        if is_bookable(obj):
            numbers.setdefault(obj["seatNumber"].upper(), []).append(obj["id"])
    dup_ids = [i for i, n in seen_ids.items() if n > 1]
    if dup_ids:
        report.errors.append(Issue("duplicate_id", f"Object ids must be unique: {', '.join(dup_ids[:10])}", dup_ids))
    for number, ids in numbers.items():
        if len(ids) > 1:
            report.errors.append(Issue("duplicate_seat_number", f"Seat number {number} is used {len(ids)} times.", ids))

    outline = doc["room"].get("outline")
    if outline:
        problems = outline_problems(outline)
        if not problems:
            min_x, min_y, max_x, max_y = bounds(flatten(outline))
            if min(min_x, min_y) < -1 or max_x > doc["room"]["width"] + 1 or max_y > doc["room"]["height"] + 1:
                problems = ["The room's outline goes beyond the room's width and depth."]
        for problem in problems:
            report.errors.append(Issue("room_outline", problem))

    report.stats = {
        "objects": len(doc["objects"]),
        "seats": sum(1 for o in doc["objects"] if is_bookable(o)),
    }
    return report


def center(obj: dict) -> tuple[float, float]:
    return obj["x"] + obj["width"] / 2, obj["y"] + obj["height"] / 2


def aabb(obj: dict) -> tuple[float, float, float, float]:
    """Axis-aligned bounding box of the rotated object: (min_x, min_y, max_x, max_y)."""
    cx, cy = center(obj)
    rad = math.radians(obj["rotation"])
    c, s = abs(math.cos(rad)), abs(math.sin(rad))
    hw = (obj["width"] * c + obj["height"] * s) / 2
    hh = (obj["width"] * s + obj["height"] * c) / 2
    return cx - hw, cy - hh, cx + hw, cy + hh


def _overlap(a, b, tolerance: float = 1.0) -> bool:
    return a[0] < b[2] - tolerance and b[0] < a[2] - tolerance and a[1] < b[3] - tolerance and b[1] < a[3] - tolerance


def validate_for_publish(doc, *, category_codes: set[str], zone_codes: set[str], capacity: int = 0) -> ValidationReport:
    report = validate_structure(doc)
    if not report.valid:
        return report
    rw, rh = doc["room"]["width"], doc["room"]["height"]
    floor = flatten(doc["room"]["outline"]) if doc["room"].get("outline") else None
    outside, unknown_cat, unknown_zone = [], [], []
    seats = [o for o in doc["objects"] if is_bookable(o)]
    for obj in doc["objects"]:
        cx, cy = center(obj)
        # Walls, doors and windows may sit on the boundary itself.
        on_edge_ok = obj["type"] in STRUCTURAL_TYPES
        if floor is not None and not on_edge_ok:
            if not point_in_polygon(cx, cy, floor):
                outside.append(obj["id"])
        elif not (0 <= cx <= rw and 0 <= cy <= rh):
            outside.append(obj["id"])
        if is_bookable(obj):
            props = obj.get("properties", {})
            if category_of(obj) not in category_codes:
                unknown_cat.append(obj["id"])
            if props.get("zone") and props["zone"] not in zone_codes:
                unknown_zone.append(obj["id"])
    if outside:
        report.errors.append(Issue("outside_room", f"{len(outside)} object(s) are outside the room boundary.", outside))
    if unknown_cat:
        report.errors.append(Issue("unknown_category", f"{len(unknown_cat)} seat(s) use an unknown seat category.",
                                   unknown_cat))
    if unknown_zone:
        report.errors.append(Issue("unknown_zone", f"{len(unknown_zone)} seat(s) reference a zone that does not exist "
                                   "in this room.", unknown_zone))
    if not seats:
        report.warnings.append(Issue("no_seats", "The layout has no seats; nothing will be bookable in this room."))

    # Seat overlap (bounding-box approximation; a warning, since rotated boxes may touch legitimately).
    boxes = [(s["id"], aabb(s)) for s in seats]
    boxes.sort(key=lambda t: t[1][0])
    overlapping: set[str] = set()
    for i, (id_a, a) in enumerate(boxes):
        for id_b, b in boxes[i + 1:]:
            if b[0] >= a[2]:
                break
            if _overlap(a, b):
                overlapping.update((id_a, id_b))
    if overlapping:
        report.warnings.append(
            Issue("seat_overlap", f"{len(overlapping)} seats overlap other seats.", sorted(overlapping)))
    if capacity and len(seats) > capacity:
        report.warnings.append(Issue("over_capacity", f"{len(seats)} seats exceed the room capacity of {capacity}."))
    return report
