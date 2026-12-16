"""Room outline geometry, mirrored by `frontend/src/editor/outline.ts`.

A room outline is a list of corners `{x, y, r?, bend?}` in order (centimetres, +y down):

* `bend` is the sagitta of the edge from this corner to the next: how far its middle bulges away from the
  straight line. Positive bulges to the left of the direction of travel, which is outward when the corners
  go clockwise on screen (as every preset does). `|bend|` is at most half the edge, a semicircle.
* `r` rounds the corner with an arc of that radius, when both edges meeting there are straight.

Curves are flattened into short straight pieces for containment tests and drawing.
"""

from __future__ import annotations

import math

Point = tuple[float, float]


def room_outline(doc: dict) -> list[dict]:
    room = doc["room"]
    outline = room.get("outline")
    if outline:
        return outline
    w, h = room["width"], room["height"]
    return [{"x": 0, "y": 0}, {"x": w, "y": 0}, {"x": w, "y": h}, {"x": 0, "y": h}]


def arc_points(a: Point, b: Point, sagitta: float, tol: float = 2.0, max_steps: int = 64) -> list[Point]:
    """Points along the arc from a to b (a included, b excluded) bulging `sagitta` to the left of a→b."""
    dx, dy = b[0] - a[0], b[1] - a[1]
    chord = math.hypot(dx, dy)
    if chord < 1e-9 or abs(sagitta) < 1e-6:
        return [a]
    s = max(-chord / 2, min(chord / 2, sagitta))
    nx, ny = dy / chord, -dx / chord  # left of travel (screen coordinates, +y down)
    mx, my = (a[0] + b[0]) / 2, (a[1] + b[1]) / 2
    radius = (chord * chord / 4 + s * s) / (2 * abs(s))
    sign = 1 if s > 0 else -1
    cx, cy = mx - nx * sign * (radius - abs(s)), my - ny * sign * (radius - abs(s))
    a0 = math.atan2(a[1] - cy, a[0] - cx)
    half = math.atan2(chord / 2, radius - abs(s))
    # Sweep towards the apex (at most a quarter turn away from a, so the shorter way round is right).
    apex_angle = math.atan2(my + ny * s - cy, mx + nx * s - cx)
    delta = (apex_angle - a0 + math.pi) % (2 * math.pi) - math.pi
    direction = 1 if delta >= 0 else -1
    step = 2 * math.acos(max(-1.0, min(1.0, 1 - tol / radius))) if radius > tol else math.pi / 8
    n = max(2, min(max_steps, math.ceil(2 * half / max(step, 1e-3))))
    return [(cx + radius * math.cos(a0 + direction * 2 * half * i / n),
             cy + radius * math.sin(a0 + direction * 2 * half * i / n)) for i in range(n)]


def _fillet(prev: Point, corner: Point, nxt: Point, r: float) -> tuple[Point, Point, float] | None:
    """Tangent points and signed sagitta of a corner rounded with radius r, or None when it can't be."""
    ux, uy = corner[0] - prev[0], corner[1] - prev[1]
    vx, vy = nxt[0] - corner[0], nxt[1] - corner[1]
    lu, lv = math.hypot(ux, uy), math.hypot(vx, vy)
    if r <= 0 or lu < 1e-9 or lv < 1e-9:
        return None
    ux, uy, vx, vy = ux / lu, uy / lu, vx / lv, vy / lv
    turn = math.acos(max(-1.0, min(1.0, ux * vx + uy * vy)))  # 0 = straight on
    if turn < 1e-3 or turn > math.pi - 1e-3:
        return None
    t = r * math.tan(turn / 2)
    if t > min(lu, lv) / 2 + 1e-6:
        return None
    p1 = (corner[0] - ux * t, corner[1] - uy * t)
    p2 = (corner[0] + vx * t, corner[1] + vy * t)
    sag = r * (1 - math.cos(turn / 2))
    # Bulge towards the corner.
    cx, cy = (p2[0] - p1[0]), (p2[1] - p1[1])
    left = (cy, -cx)
    toward = (corner[0] - (p1[0] + p2[0]) / 2) * left[0] + (corner[1] - (p1[1] + p2[1]) / 2) * left[1]
    return p1, p2, sag if toward > 0 else -sag


def fillet_fits(outline: list[dict], i: int) -> bool:
    n = len(outline)
    prev, cur, nxt = outline[i - 1], outline[i], outline[(i + 1) % n]
    if not cur.get("r"):
        return True
    if prev.get("bend") or cur.get("bend"):
        return False
    return _fillet((prev["x"], prev["y"]), (cur["x"], cur["y"]), (nxt["x"], nxt["y"]), cur["r"]) is not None


def flatten(outline: list[dict], tol: float = 2.0, max_steps: int = 64) -> list[Point]:
    """The outline as a closed polygon (last point not repeated)."""
    n = len(outline)
    pts = [(c["x"], c["y"]) for c in outline]
    fillets: list[tuple[Point, Point, float] | None] = []
    for i in range(n):
        c = outline[i]
        ok = c.get("r") and not outline[i - 1].get("bend") and not c.get("bend")
        fillets.append(_fillet(pts[i - 1], pts[i], pts[(i + 1) % n], c["r"]) if ok else None)
    out: list[Point] = []
    for i in range(n):
        f = fillets[i]
        start = pts[i]
        if f:
            out.extend(arc_points(f[0], f[1], f[2], tol, max_steps))
            start = f[1]
        nf = fillets[(i + 1) % n]
        end = nf[0] if nf else pts[(i + 1) % n]
        bend = outline[i].get("bend") or 0
        out.extend(arc_points(start, end, bend, tol, max_steps) if bend else [start])
    return out


def bounds(points: list[Point]) -> tuple[float, float, float, float]:
    xs, ys = [p[0] for p in points], [p[1] for p in points]
    return min(xs), min(ys), max(xs), max(ys)


def signed_area(points: list[Point]) -> float:
    """Positive when the corners go clockwise on screen (+y down)."""
    return sum(points[i][0] * points[(i + 1) % len(points)][1] - points[(i + 1) % len(points)][0] * points[i][1]
               for i in range(len(points))) / 2


def point_in_polygon(x: float, y: float, points: list[Point]) -> bool:
    inside = False
    j = len(points) - 1
    for i in range(len(points)):
        xi, yi = points[i]
        xj, yj = points[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


def _cross(o: Point, a: Point, b: Point) -> float:
    return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])


def _segments_cross(p1: Point, p2: Point, p3: Point, p4: Point) -> bool:
    d1, d2 = _cross(p3, p4, p1), _cross(p3, p4, p2)
    d3, d4 = _cross(p1, p2, p3), _cross(p1, p2, p4)
    return ((d1 > 0) != (d2 > 0)) and ((d3 > 0) != (d4 > 0)) and 0 not in (d1, d2, d3, d4)


def self_intersects(points: list[Point]) -> bool:
    n = len(points)
    for i in range(n):
        a, b = points[i], points[(i + 1) % n]
        for j in range(i + 2, n):
            if i == 0 and j == n - 1:
                continue  # neighbours through the closing edge
            if _segments_cross(a, b, points[j], points[(j + 1) % n]):
                return True
    return False


def outline_problems(outline: list[dict]) -> list[str]:
    """Why an outline can't be used, in plain words (empty when it's fine)."""
    problems = []
    n = len(outline)
    for i, c in enumerate(outline):
        nxt = outline[(i + 1) % n]
        chord = math.hypot(nxt["x"] - c["x"], nxt["y"] - c["y"])
        if chord < 1:
            problems.append(f"Corners {i + 1} and {(i + 1) % n + 1} are on top of each other.")
        elif abs(c.get("bend") or 0) > chord / 2 + 0.01:
            problems.append(f"The edge after corner {i + 1} bends more than a half circle.")
        if not fillet_fits(outline, i):
            problems.append(f"The rounding of corner {i + 1} doesn't fit its edges.")
    if problems:
        return problems
    poly = flatten(outline, tol=8.0, max_steps=12)
    if self_intersects(poly):
        problems.append("The room's outline crosses itself.")
    elif abs(signed_area(poly)) < 2500:
        problems.append("The room's outline encloses no floor.")
    return problems
