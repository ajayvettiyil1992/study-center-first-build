/**
 * Room outline geometry (mirror of backend `apps/layouts/geometry.py`).
 *
 * An outline is a list of corners in order (cm, +y down). `bend` is the sagitta of the edge from a corner to
 * the next: positive bulges to the left of travel, outward when the corners go clockwise on screen (as the
 * presets do); at most half the edge (a semicircle). `r` rounds a corner between two straight edges.
 */
import type { LayoutDocument, LayoutObject, OutlineCorner } from "./types";

export type Pt = { x: number; y: number };

export function roomOutline(doc: Pick<LayoutDocument, "room">): OutlineCorner[] {
  if (doc.room.outline?.length) return doc.room.outline;
  const { width: w, height: h } = doc.room;
  return [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];
}

/** Points on the arc from a to b (a included, b excluded) bulging `sagitta` to the left of a→b. */
export function arcPoints(a: Pt, b: Pt, sagitta: number, tol = 2, maxSteps = 64): Pt[] {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const chord = Math.hypot(dx, dy);
  if (chord < 1e-9 || Math.abs(sagitta) < 1e-6) return [a];
  const s = Math.max(-chord / 2, Math.min(chord / 2, sagitta));
  const nx = dy / chord;
  const ny = -dx / chord;
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  const radius = (chord * chord / 4 + s * s) / (2 * Math.abs(s));
  const sign = s > 0 ? 1 : -1;
  const cx = mx - nx * sign * (radius - Math.abs(s));
  const cy = my - ny * sign * (radius - Math.abs(s));
  const a0 = Math.atan2(a.y - cy, a.x - cx);
  const half = Math.atan2(chord / 2, radius - Math.abs(s));
  const apex = Math.atan2(my + ny * s - cy, mx + nx * s - cx);
  const delta = ((apex - a0 + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
  const dir = delta >= 0 ? 1 : -1;
  const step = radius > tol ? 2 * Math.acos(Math.max(-1, Math.min(1, 1 - tol / radius))) : Math.PI / 8;
  const n = Math.max(2, Math.min(maxSteps, Math.ceil((2 * half) / Math.max(step, 1e-3))));
  const out: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const t = a0 + (dir * 2 * half * i) / n;
    out.push({ x: cx + radius * Math.cos(t), y: cy + radius * Math.sin(t) });
  }
  return out;
}

function fillet(prev: Pt, corner: Pt, next: Pt, r: number): { p1: Pt; p2: Pt; sag: number } | null {
  let ux = corner.x - prev.x, uy = corner.y - prev.y, vx = next.x - corner.x, vy = next.y - corner.y;
  const lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy);
  if (r <= 0 || lu < 1e-9 || lv < 1e-9) return null;
  ux /= lu; uy /= lu; vx /= lv; vy /= lv;
  const turn = Math.acos(Math.max(-1, Math.min(1, ux * vx + uy * vy)));
  if (turn < 1e-3 || turn > Math.PI - 1e-3) return null;
  const t = r * Math.tan(turn / 2);
  if (t > Math.min(lu, lv) / 2 + 1e-6) return null;
  const p1 = { x: corner.x - ux * t, y: corner.y - uy * t };
  const p2 = { x: corner.x + vx * t, y: corner.y + vy * t };
  const sag = r * (1 - Math.cos(turn / 2));
  const lx = p2.y - p1.y, ly = -(p2.x - p1.x);
  const toward = (corner.x - (p1.x + p2.x) / 2) * lx + (corner.y - (p1.y + p2.y) / 2) * ly;
  return { p1, p2, sag: toward > 0 ? sag : -sag };
}

/** Whether corner i can be rounded: both edges straight and the radius fits them. */
export function canRound(outline: OutlineCorner[], i: number): boolean {
  const n = outline.length;
  const prev = outline[(i - 1 + n) % n], cur = outline[i], next = outline[(i + 1) % n];
  if (prev.bend || cur.bend) return false;
  return fillet(prev, cur, next, cur.r || 1) !== null;
}

/** Largest radius that fits corner i (0 when it can't be rounded). */
export function maxRadius(outline: OutlineCorner[], i: number): number {
  const n = outline.length;
  const prev = outline[(i - 1 + n) % n], cur = outline[i], next = outline[(i + 1) % n];
  if (prev.bend || cur.bend) return 0;
  const lu = Math.hypot(cur.x - prev.x, cur.y - prev.y), lv = Math.hypot(next.x - cur.x, next.y - cur.y);
  const ux = (cur.x - prev.x) / lu, uy = (cur.y - prev.y) / lu, vx = (next.x - cur.x) / lv, vy = (next.y - cur.y) / lv;
  const turn = Math.acos(Math.max(-1, Math.min(1, ux * vx + uy * vy)));
  if (turn < 1e-3 || turn > Math.PI - 1e-3) return 0;
  return Math.floor((Math.min(lu, lv) / 2) / Math.tan(turn / 2));
}

/** The outline as a closed polygon (last point not repeated). */
export function flatten(outline: OutlineCorner[], tol = 2, maxSteps = 64): Pt[] {
  const n = outline.length;
  const fillets = outline.map((c, i) => {
    const prev = outline[(i - 1 + n) % n];
    return c.r && !prev.bend && !c.bend ? fillet(prev, c, outline[(i + 1) % n], c.r) : null;
  });
  const out: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const f = fillets[i];
    let start: Pt = outline[i];
    if (f) {
      out.push(...arcPoints(f.p1, f.p2, f.sag, tol, maxSteps));
      start = f.p2;
    }
    const nf = fillets[(i + 1) % n];
    const end: Pt = nf ? nf.p1 : outline[(i + 1) % n];
    const bend = outline[i].bend ?? 0;
    if (bend) out.push(...arcPoints(start, end, bend, tol, maxSteps));
    else out.push({ x: start.x, y: start.y });
  }
  return out;
}

export function bounds(points: Pt[]) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y);
  }
  return { minX, minY, maxX, maxY };
}

/** Positive when clockwise on screen (+y down). */
export function signedArea(points: Pt[]): number {
  let s = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
}

export function pointInPolygon(x: number, y: number, points: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[i], b = points[j];
    if ((a.y > y) !== (b.y > y) && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function cross(o: Pt, a: Pt, b: Pt) {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

export function selfIntersects(points: Pt[]): boolean {
  const n = points.length;
  for (let i = 0; i < n; i++) {
    const a = points[i], b = points[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const c = points[j], d = points[(j + 1) % n];
      const d1 = cross(c, d, a), d2 = cross(c, d, b), d3 = cross(a, b, c), d4 = cross(a, b, d);
      if (d1 > 0 !== d2 > 0 && d3 > 0 !== d4 > 0 && d1 && d2 && d3 && d4) return true;
    }
  }
  return false;
}

export function edgeLength(outline: OutlineCorner[], i: number): number {
  const a = outline[i], b = outline[(i + 1) % outline.length];
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/** SVG path of a closed polygon. */
export function pathOf(points: Pt[]): string {
  return points.length ? `M${points.map((p) => `${round(p.x)} ${round(p.y)}`).join("L")}Z` : "";
}

const round = (v: number) => Math.round(v * 100) / 100;

/**
 * Keep the floor in positive coordinates and the room box around it: moves the outline (and everything on it)
 * so its bounding box starts at 0, and sets width/height to the bounding box.
 */
export function normalise(doc: LayoutDocument): LayoutDocument {
  if (!doc.room.outline?.length) return doc;
  const b = bounds(flatten(doc.room.outline));
  const dx = -b.minX, dy = -b.minY;
  const shift = Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01;
  const outline = doc.room.outline.map((c) => ({ ...c, x: round(c.x + dx), y: round(c.y + dy) }));
  return {
    ...doc,
    room: { ...doc.room, outline, width: Math.max(50, Math.ceil(b.maxX - b.minX)), height: Math.max(50, Math.ceil(b.maxY - b.minY)) },
    objects: shift ? doc.objects.map((o) => ({ ...o, x: round(o.x + dx), y: round(o.y + dy) })) : doc.objects,
    background: doc.background && shift ? { ...doc.background, x: round(doc.background.x + dx), y: round(doc.background.y + dy) } : doc.background,
  };
}

/** Why an outline can't be saved (empty when fine); mirrors the server. */
export function outlineProblems(outline: OutlineCorner[]): string[] {
  const problems: string[] = [];
  outline.forEach((c, i) => {
    const len = edgeLength(outline, i);
    if (len < 1) problems.push(`Corners ${i + 1} and ${((i + 1) % outline.length) + 1} are on top of each other`);
    else if (Math.abs(c.bend ?? 0) > len / 2 + 0.01) problems.push(`The edge after corner ${i + 1} bends more than a half circle`);
    if (c.r && !canRound(outline, i)) problems.push(`The rounding of corner ${i + 1} doesn't fit its edges`);
  });
  if (!problems.length && selfIntersects(flatten(outline, 8, 12))) problems.push("The outline crosses itself");
  return problems;
}

// ── curved walls, partitions and lanes ───────────────────────────────────
export const BENDABLE = new Set(["wall", "partition", "lane"]);

/** A box's centre line (along its longer side) and thickness, in room coordinates. */
export function centreLine(o: Pick<LayoutObject, "x" | "y" | "width" | "height" | "rotation">) {
  const along = o.width >= o.height;
  const half = (along ? o.width : o.height) / 2;
  const rad = (o.rotation * Math.PI) / 180;
  const cx = o.x + o.width / 2, cy = o.y + o.height / 2;
  const rot = (lx: number, ly: number): Pt => ({ x: cx + lx * Math.cos(rad) - ly * Math.sin(rad), y: cy + lx * Math.sin(rad) + ly * Math.cos(rad) });
  return along
    ? { a: rot(-half, 0), b: rot(half, 0), thickness: o.height }
    : { a: rot(0, half), b: rot(0, -half), thickness: o.width };
}

/** The bent centre line as points, a→b both included. Positive bend bows towards the box's local top (front). */
export function bentPolyline(o: LayoutObject, tol = 2): Pt[] {
  const { a, b } = centreLine(o);
  const bend = o.properties?.bend ?? 0;
  return bend ? [...arcPoints(a, b, bend, tol, 48), b] : [a, b];
}

/** Local-box points of a bent object's centre line, for drawing inside its (unrotated) box. */
export function bentLocal(o: Pick<LayoutObject, "width" | "height" | "properties">, tol = 2): Pt[] {
  const bend = o.properties?.bend ?? 0;
  const along = o.width >= o.height;
  const a = along ? { x: 0, y: o.height / 2 } : { x: o.width / 2, y: o.height };
  const b = along ? { x: o.width, y: o.height / 2 } : { x: o.width / 2, y: 0 };
  return bend ? [...arcPoints(a, b, bend, tol, 48), b] : [a, b];
}

// ── presets ──────────────────────────────────────────────────────────────
export type PresetKey = "rectangle" | "rounded" | "l" | "u" | "t" | "circle" | "oval" | "hexagon" | "trapezoid";

export const PRESETS: { key: PresetKey; label: string }[] = [
  { key: "rectangle", label: "Rectangle" },
  { key: "rounded", label: "Rounded" },
  { key: "l", label: "L shape" },
  { key: "u", label: "U shape" },
  { key: "t", label: "T shape" },
  { key: "circle", label: "Circle" },
  { key: "oval", label: "Oval" },
  { key: "hexagon", label: "Hexagon" },
  { key: "trapezoid", label: "Trapezoid" },
];

/** A preset sized to w × h (clockwise on screen, so positive bends bulge outward). */
export function preset(key: PresetKey, w: number, h: number): OutlineCorner[] {
  const r = (v: number) => Math.round(v);
  switch (key) {
    case "rectangle":
      return [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];
    case "rounded": {
      const rad = r(Math.min(w, h) * 0.15);
      return [{ x: 0, y: 0, r: rad }, { x: w, y: 0, r: rad }, { x: w, y: h, r: rad }, { x: 0, y: h, r: rad }];
    }
    case "l":
      return [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: r(h / 2) }, { x: r(w / 2), y: r(h / 2) }, { x: r(w / 2), y: h }, { x: 0, y: h }];
    case "u": {
      const arm = r(w / 3);
      return [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: w - arm, y: h }, { x: w - arm, y: r(h / 2) }, { x: arm, y: r(h / 2) }, { x: arm, y: h }, { x: 0, y: h }];
    }
    case "t": {
      const stem = r(w / 3);
      return [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: r(h / 2.5) }, { x: w - stem, y: r(h / 2.5) }, { x: w - stem, y: h }, { x: stem, y: h }, { x: stem, y: r(h / 2.5) }, { x: 0, y: r(h / 2.5) }];
    }
    case "circle": {
      const d = Math.min(w, h), rad = d / 2, s = r(rad * (1 - Math.cos(Math.PI / 4)));
      return [{ x: r(rad), y: 0, bend: s }, { x: d, y: r(rad), bend: s }, { x: r(rad), y: d, bend: s }, { x: 0, y: r(rad), bend: s }];
    }
    case "oval": {
      // eight arcs through points of the ellipse; each arc bulges by the ellipse's distance from its chord
      const pts = Array.from({ length: 8 }, (_, i) => {
        const t = -Math.PI / 2 + (i * Math.PI) / 4;
        return { x: w / 2 + (w / 2) * Math.cos(t), y: h / 2 + (h / 2) * Math.sin(t) };
      });
      return pts.map((p, i) => {
        const q = pts[(i + 1) % 8];
        const tm = -Math.PI / 2 + ((i + 0.5) * Math.PI) / 4;
        const m = { x: w / 2 + (w / 2) * Math.cos(tm), y: h / 2 + (h / 2) * Math.sin(tm) };
        const chord = Math.hypot(q.x - p.x, q.y - p.y);
        const nx = (q.y - p.y) / chord, ny = -(q.x - p.x) / chord;
        const bend = (m.x - (p.x + q.x) / 2) * nx + (m.y - (p.y + q.y) / 2) * ny;
        return { x: r(p.x), y: r(p.y), bend: r(bend) };
      });
    }
    case "hexagon":
      return [{ x: r(w / 4), y: 0 }, { x: r((3 * w) / 4), y: 0 }, { x: w, y: r(h / 2) }, { x: r((3 * w) / 4), y: h }, { x: r(w / 4), y: h }, { x: 0, y: r(h / 2) }];
    case "trapezoid":
      return [{ x: r(w * 0.2), y: 0 }, { x: r(w * 0.8), y: 0 }, { x: w, y: h }, { x: 0, y: h }];
  }
}

/** Floor area in square metres. */
export function areaM2(outline: OutlineCorner[]): number {
  return Math.abs(signedArea(flatten(outline))) / 10_000;
}

// ── editing ──────────────────────────────────────────────────────────────
/** Middle, left normal and length of the edge a→b. */
export function edgeFrame(a: Pt, b: Pt) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  return { mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, n: { x: dy / len, y: -dx / len }, len };
}

/** The new corner when an edge is split: where the user clicked on a straight edge, the arc's middle on a bent one. */
export function splitEdge(outline: OutlineCorner[], i: number, at: Pt): OutlineCorner[] {
  const a = outline[i], b = outline[(i + 1) % outline.length];
  const { mid, n, len } = edgeFrame(a, b);
  const bend = a.bend ?? 0;
  let p: Pt;
  let halfBend = 0;
  if (bend) {
    p = { x: mid.x + n.x * bend, y: mid.y + n.y * bend };
    const radius = (len * len / 4 + bend * bend) / (2 * Math.abs(bend));
    const half = Math.atan2(len / 2, radius - Math.abs(bend));
    halfBend = Math.sign(bend) * radius * (1 - Math.cos(half / 2));
  } else {
    const t = Math.max(0.05, Math.min(0.95, ((at.x - a.x) * (b.x - a.x) + (at.y - a.y) * (b.y - a.y)) / (len * len)));
    p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
  }
  const r = (v: number) => Math.round(v);
  const next = outline.slice();
  next[i] = { ...a, ...(bend ? { bend: r(halfBend) } : {}) };
  if (!bend) delete next[i].bend;
  next.splice(i + 1, 0, { x: r(p.x), y: r(p.y), ...(bend ? { bend: r(halfBend) } : {}) });
  return next;
}

