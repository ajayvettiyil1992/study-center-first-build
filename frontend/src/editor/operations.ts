/** Pure document operations used by the editor store. All return new arrays/objects (no mutation). */
import { seatLabel, type Scheme } from "@/features/spaces/numbering";
import { newId } from "./catalog";
import { aabb, center, normaliseRotation, round2, unionBox, type Box } from "./geometry";
import { flatten, pointInPolygon } from "./outline";
import { isBookable, numberPrefix, type LayoutDocument, type LayoutObject, type ObjectProperties } from "./types";

const ON_EDGE = new Set(["wall", "door", "window", "partition"]);

export type Align = "left" | "center-x" | "right" | "top" | "center-y" | "bottom";

export function patchObjects(objects: LayoutObject[], ids: Set<string>, patch: (o: LayoutObject) => Partial<LayoutObject>) {
  return objects.map((o) => (ids.has(o.id) ? { ...o, ...patch(o) } : o));
}

export function moveObjects(objects: LayoutObject[], ids: Set<string>, dx: number, dy: number) {
  return patchObjects(objects, ids, (o) => (o.locked ? {} : { x: round2(o.x + dx), y: round2(o.y + dy) }));
}

export function rotateObjects(objects: LayoutObject[], ids: Set<string>, delta: number) {
  return patchObjects(objects, ids, (o) => (o.locked ? {} : { rotation: normaliseRotation(o.rotation + delta) }));
}

/** Align selected objects' bounding boxes to the selection's bounding box. */
export function alignObjects(objects: LayoutObject[], ids: Set<string>, mode: Align) {
  const selected = objects.filter((o) => ids.has(o.id));
  const bounds = unionBox(selected.map(aabb));
  if (!bounds || selected.length < 2) return objects;
  return patchObjects(objects, ids, (o) => {
    if (o.locked) return {};
    const b = aabb(o);
    switch (mode) {
      case "left": return { x: round2(o.x + bounds.minX - b.minX) };
      case "right": return { x: round2(o.x + bounds.maxX - b.maxX) };
      case "center-x": return { x: round2(o.x + (bounds.minX + bounds.maxX) / 2 - (b.minX + b.maxX) / 2) };
      case "top": return { y: round2(o.y + bounds.minY - b.minY) };
      case "bottom": return { y: round2(o.y + bounds.maxY - b.maxY) };
      case "center-y": return { y: round2(o.y + (bounds.minY + bounds.maxY) / 2 - (b.minY + b.maxY) / 2) };
    }
  });
}

/** Spread selected objects so the gaps between their centres are equal. */
export function distributeObjects(objects: LayoutObject[], ids: Set<string>, axis: "x" | "y") {
  const selected = objects.filter((o) => ids.has(o.id)).sort((a, b) => center(a)[axis] - center(b)[axis]);
  if (selected.length < 3) return objects;
  const first = center(selected[0])[axis];
  const last = center(selected[selected.length - 1])[axis];
  const step = (last - first) / (selected.length - 1);
  const target = new Map(selected.map((o, i) => [o.id, first + step * i]));
  return patchObjects(objects, ids, (o) => {
    if (o.locked) return {};
    const t = target.get(o.id)!;
    return axis === "x" ? { x: round2(t - o.width / 2) } : { y: round2(t - o.height / 2) };
  });
}

/** Next free seat number like "S01", "S02"… that doesn't clash with existing numbers. */
export function nextSeatNumber(objects: LayoutObject[], prefix = "S"): string {
  const used = new Set(objects.filter((o) => isBookable(o)).map((o) => o.seatNumber?.toUpperCase()));
  for (let i = 1; i < 100000; i++) {
    const candidate = `${prefix}${String(i).padStart(2, "0")}`;
    if (!used.has(candidate.toUpperCase())) return candidate;
  }
  return `${prefix}${Date.now()}`;
}

/** Duplicate objects with an offset; seat numbers get fresh unique values; groups are re-mapped. */
export function duplicateObjects(objects: LayoutObject[], source: LayoutObject[], offset = 30) {
  const groupMap = new Map<string, string>();
  let all = [...objects];
  const copies: LayoutObject[] = [];
  for (const o of source) {
    const copy: LayoutObject = {
      ...o,
      id: newId(o.type),
      x: round2(o.x + offset),
      y: round2(o.y + offset),
      properties: o.properties ? { ...o.properties } : undefined,
      locked: false,
    };
    if (o.groupId) {
      if (!groupMap.has(o.groupId)) groupMap.set(o.groupId, newId("label").replace("label", "group"));
      copy.groupId = groupMap.get(o.groupId);
    }
    if (isBookable(o)) copy.seatNumber = nextSeatNumber(all, numberPrefix(o));
    all = [...all, copy];
    copies.push(copy);
  }
  return { objects: all, copies };
}

export function groupObjects(objects: LayoutObject[], ids: Set<string>) {
  if (ids.size < 2) return objects;
  const groupId = newId("label").replace("label", "group");
  return patchObjects(objects, ids, () => ({ groupId }));
}

export function ungroupObjects(objects: LayoutObject[], ids: Set<string>) {
  return patchObjects(objects, ids, () => ({ groupId: null }));
}

/** Expands a selection to include every member of any selected group. */
export function expandGroups(objects: LayoutObject[], ids: string[]): string[] {
  const groups = new Set(objects.filter((o) => ids.includes(o.id) && o.groupId).map((o) => o.groupId));
  if (!groups.size) return ids;
  return Array.from(new Set([...ids, ...objects.filter((o) => o.groupId && groups.has(o.groupId)).map((o) => o.id)]));
}

export interface GridSpec {
  rows: number;
  columns: number;
  originX: number;
  originY: number;
  seatWidth: number;
  seatHeight: number;
  spacingX: number;
  spacingY: number;
  scheme: Scheme;
  prefix: string;
  padding: number;
  start: number;
  startRow: number;
  rotation: number;
  properties: ObjectProperties;
  /** What each cell holds: a study seat (the default) or a parking bay. */
  type?: "seat" | "parking_bay";
}

export function generateSeatGrid(spec: GridSpec): LayoutObject[] {
  const out: LayoutObject[] = [];
  const pattern = { scheme: spec.scheme, prefix: spec.prefix, padding: spec.padding, start: spec.start, startRow: spec.startRow };
  for (let r = 0; r < spec.rows; r++) {
    for (let c = 0; c < spec.columns; c++) {
      out.push({
        id: newId(spec.type ?? "seat"),
        type: spec.type ?? "seat",
        seatNumber: seatLabel(pattern, r, c, spec.columns),
        x: round2(spec.originX + c * (spec.seatWidth + spec.spacingX)),
        y: round2(spec.originY + r * (spec.seatHeight + spec.spacingY)),
        width: spec.seatWidth,
        height: spec.seatHeight,
        rotation: normaliseRotation(spec.rotation),
        properties: { ...spec.properties },
      });
    }
  }
  return out;
}

/**
 * Renumber seats in reading order (top→bottom rows, then left→right). Seats whose centres are
 * within `rowTolerance` cm vertically are treated as the same row.
 */
export function renumberSeats(
  objects: LayoutObject[],
  ids: Set<string>,
  pattern: { scheme: Scheme; prefix: string; padding: number; start: number; startRow: number },
  rowTolerance = 30,
) {
  const seats = objects.filter((o) => isBookable(o) && ids.has(o.id)).map((o) => ({ o, c: center(o) }));
  seats.sort((a, b) => a.c.y - b.c.y);
  const rows: (typeof seats)[] = [];
  for (const s of seats) {
    const row = rows[rows.length - 1];
    if (row && Math.abs(row[0].c.y - s.c.y) <= rowTolerance) row.push(s);
    else rows.push([s]);
  }
  const maxCols = Math.max(0, ...rows.map((r) => r.length));
  const numbers = new Map<string, string>();
  rows.forEach((row, r) => {
    row.sort((a, b) => a.c.x - b.c.x);
    row.forEach((s, c) => numbers.set(s.o.id, seatLabel(pattern, r, c, maxCols)));
  });
  return objects.map((o) => (numbers.has(o.id) ? { ...o, seatNumber: numbers.get(o.id) } : o));
}

/** Client-side checks mirroring server validation, used for live highlighting. */
export function findProblems(doc: LayoutDocument): { duplicateIds: Set<string>; outsideIds: Set<string> } {
  const byNumber = new Map<string, string[]>();
  for (const o of doc.objects) {
    if (!isBookable(o) || !o.seatNumber) continue;
    const key = o.seatNumber.toUpperCase();
    byNumber.set(key, [...(byNumber.get(key) ?? []), o.id]);
  }
  const duplicateIds = new Set<string>();
  byNumber.forEach((ids) => ids.length > 1 && ids.forEach((id) => duplicateIds.add(id)));
  const outsideIds = new Set<string>();
  const floor = doc.room.outline?.length ? flatten(doc.room.outline) : null;
  for (const o of doc.objects) {
    const c = center(o);
    // walls, doors and windows may sit on a shaped room's edge
    if (floor && !ON_EDGE.has(o.type)) {
      if (!pointInPolygon(c.x, c.y, floor)) outsideIds.add(o.id);
    } else if (c.x < 0 || c.y < 0 || c.x > doc.room.width || c.y > doc.room.height) outsideIds.add(o.id);
  }
  return { duplicateIds, outsideIds };
}

export function selectionBox(objects: LayoutObject[], ids: Set<string>): Box | null {
  return unionBox(objects.filter((o) => ids.has(o.id)).map(aabb));
}
