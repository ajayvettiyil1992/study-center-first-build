/**
 * Pure scene builder: layout document → primitive boxes grouped by material.
 * No three.js imports, so it is cheap to unit-test. `Room3D` turns each group into one
 * InstancedMesh (one draw call per group, whatever the seat count).
 */
import type { LayoutDocument, LayoutObject, ObjectType } from "@/editor/types";
import { boxCentre, cmToWorld, docRotationToY, rotateOffset } from "./units";

export type PartKind =
  | "seat_desk"
  | "seat_chair"
  | "desk"
  | "chair"
  | "table"
  | "round_table"
  | "cabinet"
  | "wall"
  | "partition"
  | "door"
  | "window";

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
  /** World centre of the whole seat footprint (for labels and camera focus). */
  centre: [number, number, number];
}

export interface BuiltScene {
  room: { width: number; depth: number; height: number };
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
 */
function seatParts(o: LayoutObject): Part[] {
  const w = cmToWorld(o.width);
  const d = cmToWorld(o.height);
  const [cx, cz] = boxCentre(o.x, o.y, o.width, o.height);
  const rot = docRotationToY(o.rotation);
  const deskDepth = d * 0.45;
  const chairSize = Math.min(w * 0.7, d * 0.45);
  const [ddx, ddz] = rotateOffset(0, -d / 2 + deskDepth / 2, o.rotation);
  const [cdx, cdz] = rotateOffset(0, d / 2 - chairSize / 2 - d * 0.03, o.rotation);
  return [
    { kind: "seat_desk", objectId: o.id, seatId: o.id, position: [cx + ddx, HEIGHTS.desk / 2, cz + ddz], size: [w * 0.96, HEIGHTS.desk, deskDepth], rotationY: rot },
    { kind: "seat_chair", objectId: o.id, seatId: o.id, position: [cx + cdx, HEIGHTS.chair / 2, cz + cdz], size: [chairSize, HEIGHTS.chair, chairSize], rotationY: rot },
  ];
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
      case "wall":
        parts.push(box(o, "wall", wallHeight));
        break;
      case "partition":
        parts.push(box(o, "partition", HEIGHTS.partition));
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
  return {
    room: { width: cmToWorld(doc.room.width), depth: cmToWorld(doc.room.height), height: wallHeight },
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
  opts: { status?: Record<string, SeatStatus>; categoryColors?: Record<string, string>; highlighted?: Set<string> },
): string {
  if (opts.highlighted?.has(seat.id)) return STATUS_COLORS.selected;
  const status = opts.status?.[seat.id];
  if (status) return STATUS_COLORS[status];
  return (seat.category && opts.categoryColors?.[seat.category]) || "#64748b";
}
