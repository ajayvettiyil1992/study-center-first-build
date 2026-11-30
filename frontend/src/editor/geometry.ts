import type { LayoutObject } from "./types";

export type DisplayUnit = "m" | "ft";
export const CM_PER: Record<DisplayUnit, number> = { m: 100, ft: 30.48 };

export interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function center(o: Pick<LayoutObject, "x" | "y" | "width" | "height">): { x: number; y: number } {
  return { x: o.x + o.width / 2, y: o.y + o.height / 2 };
}

/** Axis-aligned bounding box of a rotated object (mirrors backend `aabb`). */
export function aabb(o: Pick<LayoutObject, "x" | "y" | "width" | "height" | "rotation">): Box {
  const c = center(o);
  const rad = (o.rotation * Math.PI) / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  const hw = (o.width * cos + o.height * sin) / 2;
  const hh = (o.width * sin + o.height * cos) / 2;
  return { minX: c.x - hw, minY: c.y - hh, maxX: c.x + hw, maxY: c.y + hh };
}

export function unionBox(boxes: Box[]): Box | null {
  if (!boxes.length) return null;
  return boxes.reduce((a, b) => ({
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
  }));
}

export function intersects(a: Box, b: Box): boolean {
  return a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY;
}

export function snap(value: number, step: number): number {
  return step > 0 ? Math.round(value / step) * step : value;
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function normaliseRotation(deg: number): number {
  const r = round2(((deg % 360) + 360) % 360);
  return r >= 360 ? 0 : r;
}

/** Build a wall/partition box from a drawn segment (start → end), thickness centred on the line. */
export function boxFromSegment(x1: number, y1: number, x2: number, y2: number, thickness: number) {
  const length = Math.hypot(x2 - x1, y2 - y1);
  const cx = (x1 + x2) / 2;
  const cy = (y1 + y2) / 2;
  const rotation = normaliseRotation((Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI);
  return {
    x: round2(cx - length / 2),
    y: round2(cy - thickness / 2),
    width: round2(length),
    height: thickness,
    rotation,
  };
}

export function formatLength(cm: number, unit: DisplayUnit): string {
  const v = cm / CM_PER[unit];
  return `${v.toFixed(2)} ${unit}`;
}

export function toDisplay(cm: number, unit: DisplayUnit): number {
  return round2(cm / CM_PER[unit]);
}

export function fromDisplay(value: number, unit: DisplayUnit): number {
  return round2(value * CM_PER[unit]);
}

/** A "nice" ruler step (cm) so labelled ticks are ~80px apart on screen. */
export function rulerStep(pxPerCm: number): number {
  const target = 80 / pxPerCm;
  const steps = [10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000];
  return steps.find((s) => s >= target) ?? 10000;
}
