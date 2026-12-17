/**
 * A cabin seat: a seat closed in by panels on every side, with a door to enter by. The seat box is the
 * cabin's outside; the desk and chair sit inside the panels. The desk is at the front (local top), so
 * the door is in the back or one of the sides.
 *
 * Pure geometry in the seat's local box (cm, 0..width × 0..height), shared by the designer, the seat
 * map, the preview and the 3D view.
 */
import type { CabinDoorSide, LayoutObject } from "./types";

/** Panel thickness, cm. */
export const CABIN_PANEL = 5;
/** Default panel height, cm. */
export const CABIN_HEIGHT = 150;
/** Smallest cabin that still fits a desk, a chair and a door. */
export const CABIN_MIN = { width: 100, height: 120 };

export interface LocalRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface P {
  x: number;
  y: number;
}

export interface CabinGeometry {
  /** The panels, door side split around its opening. */
  panels: LocalRect[];
  /** Inside the panels: where the desk and chair go. Same centre as the seat box. */
  inner: LocalRect;
  door: {
    side: CabinDoorSide;
    width: number;
    /** The two ends of the opening, on the panels' inner face. */
    from: P;
    to: P;
    /** Set when there is a door leaf: it is drawn standing open into the cabin. */
    leaf?: { hinge: P; open: P; arc: P[] };
  };
}

export const isCabin = (o: LayoutObject) => o.type === "seat" && !!o.properties?.cabin;

export function cabinHeight(o: LayoutObject): number {
  return o.properties?.cabin?.height ?? CABIN_HEIGHT;
}

export function cabinGeometry(o: LayoutObject): CabinGeometry | null {
  const cabin = o.type === "seat" ? o.properties?.cabin : undefined;
  if (!cabin) return null;
  const { width: w, height: h } = o;
  const t = Math.min(CABIN_PANEL, w / 4, h / 4);
  const side = cabin.door ?? "back";
  const along = side === "back" ? w : h;
  const free = along - 2 * t;
  const dw = Math.max(0, Math.min(70, Math.max(free - 20, Math.min(40, free))));
  // a back door is centred; a side door sits towards the back, by the chair, away from the desk
  const start = side === "back" ? (along - dw) / 2 : Math.max(t, along - t - 10 - dw);
  const end = start + dw;

  const panels: LocalRect[] = [{ x: 0, y: 0, width: w, height: t }];
  const segments = (a: number, b: number, make: (from: number, to: number) => LocalRect) => {
    if (start - a > 0.5) panels.push(make(a, start));
    if (b - end > 0.5) panels.push(make(end, b));
  };
  if (side === "back") segments(0, w, (a, b) => ({ x: a, y: h - t, width: b - a, height: t }));
  else panels.push({ x: 0, y: h - t, width: w, height: t });
  if (side === "left") segments(t, h - t, (a, b) => ({ x: 0, y: a, width: t, height: b - a }));
  else panels.push({ x: 0, y: t, width: t, height: h - 2 * t });
  if (side === "right") segments(t, h - t, (a, b) => ({ x: w - t, y: a, width: t, height: b - a }));
  else panels.push({ x: w - t, y: t, width: t, height: h - 2 * t });

  // the opening's ends on the inner face, and the inward direction
  const [from, to, inward]: [P, P, P] =
    side === "back" ? [{ x: start, y: h - t }, { x: end, y: h - t }, { x: 0, y: -1 }]
      : side === "left" ? [{ x: t, y: start }, { x: t, y: end }, { x: 1, y: 0 }]
        : [{ x: w - t, y: start }, { x: w - t, y: end }, { x: -1, y: 0 }];

  const door: CabinGeometry["door"] = { side, width: dw, from, to };
  const swing = cabin.swing ?? "right";
  if (swing !== "none" && dw > 0) {
    // "left" and "right" are as seen from outside, facing the door: facing f = inward, left of f = (f.y, −f.x)
    const leftDir = { x: inward.y, y: -inward.x };
    const hingeAtFrom = (from.x - to.x) * leftDir.x + (from.y - to.y) * leftDir.y > 0 ? swing === "left" : swing === "right";
    const hinge = hingeAtFrom ? from : to;
    const closed = hingeAtFrom ? to : from;
    const open = { x: hinge.x + inward.x * dw, y: hinge.y + inward.y * dw };
    const a0 = Math.atan2(open.y - hinge.y, open.x - hinge.x);
    let a1 = Math.atan2(closed.y - hinge.y, closed.x - hinge.x);
    if (a1 - a0 > Math.PI) a1 -= 2 * Math.PI;
    if (a0 - a1 > Math.PI) a1 += 2 * Math.PI;
    const arc = Array.from({ length: 13 }, (_, i) => {
      const a = a0 + ((a1 - a0) * i) / 12;
      return { x: hinge.x + Math.cos(a) * dw, y: hinge.y + Math.sin(a) * dw };
    });
    door.leaf = { hinge, open, arc };
  }

  const gap = 2;
  return { panels, inner: { x: t + gap, y: t + gap, width: Math.max(1, w - 2 * (t + gap)), height: Math.max(1, h - 2 * (t + gap)) }, door };
}

/** The seat as a box of the inside only (same centre and rotation), for drawing its desk and chair. */
export function innerSeat(o: LayoutObject): LayoutObject {
  const g = cabinGeometry(o);
  if (!g) return o;
  return { ...o, x: o.x + g.inner.x, y: o.y + g.inner.y, width: g.inner.width, height: g.inner.height };
}
