/**
 * Pure scene builder: layout document → primitive boxes grouped by material.
 * No three.js imports, so it is cheap to unit-test. `Room3D` turns each group into one
 * InstancedMesh (one draw call per group, whatever the seat count).
 */
import { cabinGeometry, cabinHeight, innerSeat } from "@/editor/cabin";
import { bentPolyline, flatten, signedArea, type Pt } from "@/editor/outline";
import type { LayoutDocument, LayoutObject, ObjectType } from "@/editor/types";
import { boxCentre, cmToWorld, docRotationToY, rotateOffset } from "./units";

export type PartKind =
  | "seat_desk"
  | "seat_leg"
  | "seat_chair"
  | "seat_back"
  | "seat_post"
  | "seat_base"
  | "cabin_panel"
  | "cabin_door"
  | "desk"
  | "chair"
  | "table"
  | "round_table"
  | "cabinet"
  | "wall"
  | "partition"
  | "door"
  | "window"
  | "lane"
  | "pillar"
  | "bay_pad"
  | "bay_line"
  | "bay_stop"
  | "car_body"
  | "car_cabin"
  | "bike_body"
  | "bike_bar";

/** The parts of a parked vehicle: shown only on a bay that is taken. */
export const VEHICLE_PARTS: readonly PartKind[] = ["car_body", "car_cabin", "bike_body", "bike_bar"];

export interface Part {
  kind: PartKind;
  /** World centre [x, y, z] in metres. */
  position: [number, number, number];
  /** World size [x, y, z] in metres (before rotation). */
  size: [number, number, number];
  rotationY: number;
  /** Seat object id when the part belongs to a seat (used for picking and highlighting). */
  seatId?: string;
  objectId: string;
}

export interface SeatInfo {
  id: string;
  seatNumber: string;
  category?: string;
  tier?: string;
  /** Set on a parking bay: what parks there. */
  vehicle?: "car" | "two_wheeler";
  /** World centre of the whole seat footprint (for labels and camera focus). */
  centre: [number, number, number];
}

export interface BuiltScene {
  room: {
    width: number;
    depth: number;
    height: number;
    /** A shaped room's floor as world [x, z] points; absent for a plain rectangle. */
    outline?: [number, number][];
  };
  /** True when the room has parking bays: it is drawn as a car park, on concrete. */
  parking: boolean;
  parts: Part[];
  seats: SeatInfo[];
  labels: { id: string; text: string; position: [number, number, number] }[];
}

/** Heights in metres. Primitive geometry only, so low-end devices cope (see risk register). */
export const HEIGHTS = {
  wall: 2.8,
  partition: 1.5,
  door: 2.1,
  windowSill: 0.9,
  windowHeight: 1.3,
  desk: 0.75,
  deskTop: 0.04,
  chair: 0.45,
  table: 0.75,
  cabinet: 1.8,
};

const STRUCTURE: ObjectType[] = ["wall", "partition", "door", "window"];

function box(o: LayoutObject, kind: PartKind, height: number, base = 0): Part {
  const [cx, cz] = boxCentre(o.x, o.y, o.width, o.height);
  return {
    kind,
    objectId: o.id,
    position: [cx, base + height / 2, cz],
    size: [cmToWorld(o.width), height, cmToWorld(o.height)],
    rotationY: docRotationToY(o.rotation),
  };
}

/**
 * A seat footprint is split along its local y axis: the desk occupies the front 45 % (the local
 * top edge faces the desk, see 05-layout-document.md) and the chair sits in the back half.
 *
 * The desk is a top on two side legs; the chair a cushion with a backrest on the side away from the
 * desk, on a post and a round base. Every part carries the seat id, so any of them picks the seat.
 */
function seatParts(seat: LayoutObject): Part[] {
  const o = innerSeat(seat);
  const w = cmToWorld(o.width);
  const d = cmToWorld(o.height);
  const [cx, cz] = boxCentre(o.x, o.y, o.width, o.height);
  const rot = docRotationToY(o.rotation);
  const topW = w * 0.94;
  const deskDepth = Math.min(d * 0.45, 0.65);
  const chair = Math.min(w * 0.62, d * 0.42, 0.5);
  const deskZ = -d / 2 + deskDepth / 2;
  const chairZ = d / 2 - chair / 2 - d * 0.04;
  const legH = HEIGHTS.desk - HEIGHTS.deskTop;
  const backH = 0.38;
  const at = (dx: number, dz: number, y: number, size: [number, number, number], kind: PartKind): Part => {
    const [ox, oz] = rotateOffset(dx, dz, o.rotation);
    return { kind, objectId: o.id, seatId: o.id, position: [cx + ox, y, cz + oz], size, rotationY: rot };
  };
  const legX = topW / 2 - 0.025;
  return [
    at(0, deskZ, HEIGHTS.desk - HEIGHTS.deskTop / 2, [topW, HEIGHTS.deskTop, deskDepth], "seat_desk"),
    at(-legX, deskZ, legH / 2, [0.03, legH, deskDepth * 0.86], "seat_leg"),
    at(legX, deskZ, legH / 2, [0.03, legH, deskDepth * 0.86], "seat_leg"),
    at(0, chairZ, 0.015, [chair * 0.82, 0.03, chair * 0.82], "seat_base"),
    at(0, chairZ, (HEIGHTS.chair - 0.07) / 2, [0.05, HEIGHTS.chair - 0.07, 0.05], "seat_post"),
    at(0, chairZ, HEIGHTS.chair - 0.035, [chair, 0.07, chair], "seat_chair"),
    at(0, chairZ + chair / 2 - 0.03, HEIGHTS.chair + backH / 2, [chair * 0.94, backH, 0.05], "seat_back"),
    ...cabinParts(seat),
  ];
}

/** A cabin seat's panels and its door, standing open into the cabin. They pick the seat too. */
function cabinParts(o: LayoutObject): Part[] {
  const g = cabinGeometry(o);
  if (!g) return [];
  const height = cmToWorld(cabinHeight(o));
  const rot = docRotationToY(o.rotation);
  const at = (lx: number, ly: number, size: [number, number, number], kind: PartKind, y = size[1] / 2): Part => {
    // local (cm, from the box's top-left) → offset from the box centre → world
    const [ox, oz] = rotateOffset(cmToWorld(lx - o.width / 2), cmToWorld(ly - o.height / 2), o.rotation);
    const [cx, cz] = boxCentre(o.x, o.y, o.width, o.height);
    return { kind, objectId: o.id, seatId: o.id, position: [cx + ox, y, cz + oz], size, rotationY: rot };
  };
  const parts = g.panels.map((p) => at(p.x + p.width / 2, p.y + p.height / 2, [cmToWorld(p.width), height, cmToWorld(p.height)], "cabin_panel"));
  const leaf = g.door.leaf;
  if (leaf) {
    const along = Math.abs(leaf.open.x - leaf.hinge.x) > Math.abs(leaf.open.y - leaf.hinge.y);
    const len = cmToWorld(g.door.width);
    const doorH = Math.min(height, HEIGHTS.door);
    parts.push(at((leaf.hinge.x + leaf.open.x) / 2, (leaf.hinge.y + leaf.open.y) / 2, along ? [len, doorH, 0.03] : [0.03, doorH, len], "cabin_door"));
  }
  return parts;
}

/**
 * A parking bay, opening at its front (local top, like a seat's desk side) onto the lane: a pad that
 * carries the bay's colour, painted lines down both sides and across the back, a wheel stop for a car,
 * and the vehicle itself, which the view shows only while the bay is taken.
 */
function bayParts(o: LayoutObject): Part[] {
  const w = cmToWorld(o.width);
  const d = cmToWorld(o.height);
  const [cx, cz] = boxCentre(o.x, o.y, o.width, o.height);
  const rot = docRotationToY(o.rotation);
  const at = (dx: number, dz: number, y: number, size: [number, number, number], kind: PartKind): Part => {
    const [ox, oz] = rotateOffset(dx, dz, o.rotation);
    return { kind, objectId: o.id, seatId: o.id, position: [cx + ox, y, cz + oz], size, rotationY: rot };
  };
  const line = Math.min(0.1, w * 0.05);
  const out = [
    at(0, 0, 0.006, [w - line * 2.4, 0.012, d - line * 2.4], "bay_pad"),
    at(-w / 2 + line / 2, 0, 0.008, [line, 0.016, d], "bay_line"),
    at(w / 2 - line / 2, 0, 0.008, [line, 0.016, d], "bay_line"),
    at(0, d / 2 - line / 2, 0.008, [w, 0.016, line], "bay_line"),
  ];
  if (o.properties?.vehicle === "two_wheeler") {
    const len = Math.min(1.9, d * 0.82);
    out.push(
      at(0, 0.05, 0.42, [Math.min(0.32, w * 0.4), 0.56, len], "bike_body"),
      at(0, -len * 0.38, 0.98, [Math.min(0.72, w * 0.8), 0.05, 0.06], "bike_bar"),
    );
  } else {
    const bw = Math.min(1.8, w * 0.74), bl = Math.min(4.4, d * 0.86);
    out.push(
      at(0, d / 2 - 0.55, 0.06, [w * 0.5, 0.12, 0.16], "bay_stop"),
      at(0, 0, 0.48, [bw, 0.62, bl], "car_body"),
      at(0, bl * 0.06, 1.02, [bw * 0.86, 0.48, bl * 0.5], "car_cabin"),
    );
  }
  return out;
}

/**
 * Boxes along a polyline: one per segment, lengthened at each joint by the mitre so neighbours meet.
 * `out` shifts every box sideways (cm, + to the left of travel), e.g. to stand an outer wall outside the floor.
 */
export function polylineParts(points: Pt[], thickness: number, kind: PartKind, height: number, objectId: string,
                              opts: { closed?: boolean; out?: number } = {}): Part[] {
  const { closed = false, out = 0 } = opts;
  const n = points.length;
  const segs = closed ? n : n - 1;
  const dirAt = (i: number) => {
    const a = points[((i % n) + n) % n], b = points[(((i + 1) % n) + n) % n];
    return Math.atan2(b.y - a.y, b.x - a.x);
  };
  const mitre = (i: number, j: number) => {
    let turn = Math.abs(dirAt(j) - dirAt(i));
    if (turn > Math.PI) turn = 2 * Math.PI - turn;
    return Math.min(thickness, (thickness / 2) * Math.abs(Math.tan(turn / 2)));
  };
  const parts: Part[] = [];
  for (let i = 0; i < segs; i++) {
    const a = points[i], b = points[(i + 1) % n];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 0.5) continue;
    const ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;
    const extA = closed || i > 0 ? mitre(i - 1, i) : 0;
    const extB = closed || i < segs - 1 ? mitre(i, i + 1) : 0;
    const L = len + extA + extB;
    const cx = (a.x + b.x) / 2 + ux * (extB - extA) / 2 + uy * out;
    const cy = (a.y + b.y) / 2 + uy * (extB - extA) / 2 - ux * out;
    const piece: LayoutObject = {
      id: objectId, type: "wall", x: cx - L / 2, y: cy - thickness / 2, width: L, height: thickness,
      rotation: ((Math.atan2(uy, ux) * 180) / Math.PI + 360) % 360,
    };
    parts.push(box(piece, kind, height));
  }
  return parts;
}

function bentParts(o: LayoutObject, kind: PartKind, height: number): Part[] {
  return polylineParts(bentPolyline(o, 4), Math.min(o.width, o.height), kind, height, o.id);
}

export function buildScene(doc: LayoutDocument, roomHeightM = HEIGHTS.wall): BuiltScene {
  const parts: Part[] = [];
  const seats: SeatInfo[] = [];
  const labels: BuiltScene["labels"] = [];
  const wallHeight = Math.max(1, Math.min(roomHeightM, 10));

  for (const o of doc.objects) {
    switch (o.type) {
      case "seat": {
        parts.push(...seatParts(o));
        const [cx, cz] = boxCentre(o.x, o.y, o.width, o.height);
        seats.push({
          id: o.id,
          seatNumber: o.seatNumber ?? "",
          category: o.properties?.category,
          tier: o.properties?.tier,
          centre: [cx, HEIGHTS.desk, cz],
        });
        break;
      }
      case "parking_bay": {
        parts.push(...bayParts(o));
        const [cx, cz] = boxCentre(o.x, o.y, o.width, o.height);
        const vehicle = o.properties?.vehicle === "two_wheeler" ? "two_wheeler" : "car";
        seats.push({
          id: o.id,
          seatNumber: o.seatNumber ?? "",
          category: o.properties?.category ?? (vehicle === "car" ? "car_bay" : "two_wheeler_bay"),
          vehicle,
          centre: [cx, vehicle === "car" ? 1.3 : 1.0, cz],
        });
        break;
      }
      case "lane":
        parts.push(...(o.properties?.bend ? bentParts(o, "lane", 0.004) : [box(o, "lane", 0.004)]));
        break;
      case "pillar":
        parts.push(box(o, "pillar", wallHeight));
        break;
      case "wall":
        parts.push(...(o.properties?.bend ? bentParts(o, "wall", wallHeight) : [box(o, "wall", wallHeight)]));
        break;
      case "partition":
        parts.push(...(o.properties?.bend ? bentParts(o, "partition", HEIGHTS.partition) : [box(o, "partition", HEIGHTS.partition)]));
        break;
      case "door":
        parts.push(box(o, "door", HEIGHTS.door));
        break;
      case "window":
        parts.push(box(o, "window", HEIGHTS.windowHeight, HEIGHTS.windowSill));
        break;
      case "desk":
        parts.push(box(o, "desk", HEIGHTS.desk));
        break;
      case "chair":
        parts.push(box(o, "chair", HEIGHTS.chair));
        break;
      case "table":
        parts.push(box(o, "table", HEIGHTS.table));
        break;
      case "round_table":
        parts.push(box(o, "round_table", HEIGHTS.table));
        break;
      case "cabinet":
        parts.push(box(o, "cabinet", HEIGHTS.cabinet));
        break;
      case "label": {
        const [cx, cz] = boxCentre(o.x, o.y, o.width, o.height);
        if (o.label) labels.push({ id: o.id, text: o.label, position: [cx, 0.02, cz] });
        break;
      }
    }
  }
  let outline: [number, number][] | undefined;
  if (doc.room.outline?.length) {
    const floor = flatten(doc.room.outline, 3);
    outline = floor.map((p) => [cmToWorld(p.x), cmToWorld(p.y)]);
    const t = doc.room.wall?.thickness ?? 0;
    // the outer wall stands just outside the floor, which keeps its full area
    if (t > 0) parts.push(...polylineParts(floor, t, "wall", wallHeight, "outer-wall", { closed: true, out: signedArea(floor) > 0 ? t / 2 : -t / 2 }));
  }
  return {
    room: { width: cmToWorld(doc.room.width), depth: cmToWorld(doc.room.height), height: wallHeight, outline },
    parking: seats.some((s) => s.vehicle),
    parts,
    seats,
    labels,
  };
}

export function groupParts(parts: Part[]): Map<PartKind, Part[]> {
  const groups = new Map<PartKind, Part[]>();
  for (const p of parts) {
    const list = groups.get(p.kind);
    if (list) list.push(p);
    else groups.set(p.kind, [p]);
  }
  return groups;
}

export function isStructure(type: ObjectType): boolean {
  return STRUCTURE.includes(type);
}

export type SeatStatus = "available" | "occupied" | "held" | "selected" | "unavailable" | "mine";

export const STATUS_COLORS: Record<SeatStatus, string> = {
  available: "#22c55e",
  occupied: "#ef4444",
  held: "#f59e0b",
  selected: "#2563eb",
  unavailable: "#94a3b8",
  mine: "#7c3aed",
};

/** Seat colour: availability status wins over category colour; highlight wins over both. */
export function seatColor(
  seat: Pick<SeatInfo, "id" | "category">,
  opts: { status?: Record<string, SeatStatus>; categoryColors?: Record<string, string>; highlighted?: Set<string>; palette?: Record<SeatStatus, string> },
): string {
  const palette = opts.palette ?? STATUS_COLORS;
  if (opts.highlighted?.has(seat.id)) return palette.selected;
  const status = opts.status?.[seat.id];
  if (status) return palette[status];
  return (seat.category && opts.categoryColors?.[seat.category]) || "#64748b";
}

/** The area worth framing: everything but the room's shell, padded, inside the room. The whole room when it is empty. */
export function focusOf(scene: BuiltScene, pad = 0.8): { cx: number; cz: number; width: number; depth: number } {
  const { width: W, depth: D } = scene.room;
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const p of scene.parts) {
    if (p.kind === "wall" || p.kind === "window" || p.kind === "door") continue;
    const r = Math.max(p.size[0], p.size[2]) / 2;
    x0 = Math.min(x0, p.position[0] - r); x1 = Math.max(x1, p.position[0] + r);
    z0 = Math.min(z0, p.position[2] - r); z1 = Math.max(z1, p.position[2] + r);
  }
  if (!Number.isFinite(x0)) return { cx: W / 2, cz: D / 2, width: W, depth: D };
  x0 = Math.max(0, x0 - pad); z0 = Math.max(0, z0 - pad);
  x1 = Math.min(W, x1 + pad); z1 = Math.min(D, z1 + pad);
  return { cx: (x0 + x1) / 2, cz: (z0 + z1) / 2, width: x1 - x0, depth: z1 - z0 };
}
