"""Generators for the platform's predefined seating arrangements (organization = NULL templates).

Documents are generated in code so they are always schema-valid and consistent; the data migration
stores them as TemplateVersion 1 of each system template.
"""

from __future__ import annotations

import math

from apps.spaces.numbering import row_letters

from .document import SCHEMA_VERSION

SEAT_W, SEAT_H = 60.0, 60.0


def _doc(width: float, height: float, objects: list[dict]) -> dict:
    return {"layout_version": SCHEMA_VERSION, "unit": "cm", "room": {"width": width, "height": height},
            "grid": {"size": 10}, "objects": objects}


def _seat(seat_id: str, number: str, x: float, y: float, rotation: float = 0, category: str = "standard",
          w: float = SEAT_W, h: float = SEAT_H, **props) -> dict:
    return {"id": seat_id, "type": "seat", "seatNumber": number, "x": round(x, 2), "y": round(y, 2), "width": w,
            "height": h, "rotation": rotation % 360, "properties": {"category": category, **props}}


def _box(obj_id: str, kind: str, x: float, y: float, w: float, h: float, rotation: float = 0, label: str = "",
         **props) -> dict:
    obj = {"id": obj_id, "type": kind, "x": round(x, 2), "y": round(y, 2), "width": w, "height": h,
           "rotation": rotation % 360}
    if label:
        obj["label"] = label
    if props:
        obj["properties"] = props
    return obj


def _door(x: float, y: float) -> dict:
    """A 90 cm door whose centre sits on the wall line at (x + 45, y)."""
    return _box("door-main", "door", x, y - 5, 90, 10, swing="right")


def grid_seats(rows: int, cols: int, *, x0: float, y0: float, gap_x: float, gap_y: float, category="standard",
               sequential=False, padding=2) -> list[dict]:
    seats = []
    for r in range(rows):
        for c in range(cols):
            number = str(r * cols + c + 1).zfill(3) if sequential else f"{row_letters(r)}{str(c + 1).zfill(padding)}"
            seats.append(_seat(f"seat-{number.lower()}", number, x0 + c * (SEAT_W + gap_x), y0 + r * (SEAT_H + gap_y),
                               category=category))
    return seats


def standard_rows() -> dict:
    return _doc(1000, 800, [
        *grid_seats(6, 8, x0=80, y0=120, gap_x=40, gap_y=50),
        _door(880, 790),
    ])


def exam_hall() -> dict:
    return _doc(1200, 1000, [
        _box("desk-invigilator", "table", 500, 30, 200, 70, label="Invigilator"),
        *grid_seats(8, 10, x0=60, y0=170, gap_x=55, gap_y=50, category="examination", sequential=True, padding=3),
        _door(1080, 990),
    ])


def group_study() -> dict:
    objects = []
    centers = [(250, 250), (650, 250), (250, 620), (650, 620)]
    for t, (cx, cy) in enumerate(centers):
        letter = row_letters(t)
        objects.append(
            _box(f"table-{letter.lower()}", "round_table", cx - 70, cy - 70, 140, 140, label=f"Table {letter}"))
        for i in range(6):
            angle = math.radians(i * 60)
            sx, sy = cx + math.cos(angle) * 115, cy + math.sin(angle) * 115
            number = f"{letter}{i + 1:02d}"
            # A seat's front is its local -y edge (rotation 0 faces the top of the room);
            # rotate by (angle - 90) so the front faces the table centre.
            rotation = (math.degrees(angle) - 90) % 360
            objects.append(_seat(f"seat-{number.lower()}", number, sx - 25, sy - 25, rotation, "group_study",
                                 w=50, h=50))
    objects.append(_door(780, 890))
    return _doc(900, 900, objects)


def u_shape() -> dict:
    objects, n = [], 0
    width, height = 900, 800
    for i in range(8):  # left side, top to bottom
        n += 1
        objects.append(_seat(f"seat-u{n:02d}", f"U{n:02d}", 80, 120 + i * 75, 90))
    for i in range(8):  # bottom side
        n += 1
        objects.append(_seat(f"seat-u{n:02d}", f"U{n:02d}", 170 + i * 70, 680, 0))
    for i in range(8):  # right side, bottom to top
        n += 1
        objects.append(_seat(f"seat-u{n:02d}", f"U{n:02d}", 760, 645 - i * 75, 270))
    objects.append(_box("label-front", "label", 330, 40, 240, 40, label="Front / Presenter", fontSize=24))
    objects.append(_door(30, 790))
    return _doc(width, height, objects)


def classroom() -> dict:
    return _doc(1000, 900, [
        _box("board", "partition", 300, 20, 400, 12, label="Whiteboard"),
        _box("desk-teacher", "desk", 420, 80, 160, 70, label="Teacher"),
        *grid_seats(6, 6, x0=110, y0=240, gap_x=70, gap_y=45),
        _door(30, 890),
    ])


def premium_cubicles() -> dict:
    objects = []
    cols, rows = 6, 2
    cub_w, cub_h = 140, 160
    for r in range(rows):
        y = 60 + r * (cub_h + 200)
        for c in range(cols):
            x = 60 + c * cub_w
            number = f"P{r * cols + c + 1:02d}"
            objects.append(_seat(f"seat-{number.lower()}", number, x + 30, y + 40, 180 if r else 0,
                                 "private_cubicle", w=80, h=80, tier="premium", hasPowerSocket=True))
            objects.append(_box(f"part-{r}-{c}", "partition", x - 3, y, 6, cub_h))
        objects.append(_box(f"part-{r}-end", "partition", 60 + cols * cub_w - 3, y, 6, cub_h))
    objects.append(_door(900, 790))
    return _doc(1000, 800, objects)


def conference() -> dict:
    objects = [_box("table-main", "table", 200, 300, 600, 160, label="Conference table")]
    for i in range(8):
        objects.append(_seat(f"seat-n{i + 1:02d}", f"N{i + 1:02d}", 215 + i * 72, 225, 180))
        objects.append(_seat(f"seat-s{i + 1:02d}", f"S{i + 1:02d}", 215 + i * 72, 475, 0))
    objects.append(_seat("seat-head", "H01", 115, 350, 90))
    objects.append(_door(880, 690))
    return _doc(1000, 700, objects)


def custom() -> dict:
    return _doc(1000, 800, [])


SYSTEM_TEMPLATES = [
    ("standard_rows", "Standard rows", "Evenly spaced rows of individual study seats.", standard_rows),
    ("exam_hall", "Examination hall", "Widely spaced exam seats with sequential numbering and an invigilator desk.",
     exam_hall),
    ("group_study", "Group study", "Round tables with six seats each for collaborative study.", group_study),
    ("u_shape", "U-shaped", "Seats on three sides facing an open front, for discussions and seminars.", u_shape),
    ("classroom", "Classroom", "Rows facing a whiteboard and teacher desk.", classroom),
    ("premium_cubicles", "Premium individual cubicles", "Partitioned premium cubicles with power sockets.",
     premium_cubicles),
    ("conference", "Conference", "A long table with seats on both sides and one at the head.", conference),
    ("custom", "Blank room", "An empty room to design from scratch.", custom),
]
