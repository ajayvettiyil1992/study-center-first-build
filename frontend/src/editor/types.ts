/**
 * Layout document: mirror of backend `apps/layouts/document.py`. The server validates every save.
 *
 * Geometry (centimetres): (x, y) is the top-left corner of the *unrotated* box; rotation is degrees
 * clockwise about the box centre. A seat's front is its local top edge (−y): rotation 0 faces the
 * top of the room.
 */
export type ObjectType =
  | "seat"
  | "desk"
  | "chair"
  | "table"
  | "round_table"
  | "wall"
  | "door"
  | "window"
  | "partition"
  | "cabinet"
  | "label"
  | "parking_bay"
  | "lane"
  | "pillar";

export type Vehicle = "car" | "two_wheeler";

/** Objects a customer can book: study seats, and parking bays (booked like a seat, with a vehicle). */
export const BOOKABLE_TYPES: ReadonlySet<ObjectType> = new Set<ObjectType>(["seat", "parking_bay"]);
export const isBookable = (o: { type: ObjectType }) => BOOKABLE_TYPES.has(o.type);
export const isBay = (o: { type: ObjectType }) => o.type === "parking_bay";
export const BAY_CATEGORY: Record<Vehicle, string> = { car: "car_bay", two_wheeler: "two_wheeler_bay" };
export const PARKING_CATEGORIES = new Set(Object.values(BAY_CATEGORY));
/** The letter a new number starts with: S for a seat, P for a car bay, T for a two-wheeler bay. */
export const numberPrefix = (o: { type: ObjectType; properties?: ObjectProperties }) =>
  o.type !== "parking_bay" ? "S" : o.properties?.vehicle === "two_wheeler" ? "T" : "P";
export const vehicleOf = (o: { properties?: ObjectProperties }): Vehicle => (o.properties?.vehicle === "two_wheeler" ? "two_wheeler" : "car");

/** Where a cabin seat's door is: the desk is at the front, so the back or a side. */
export type CabinDoorSide = "back" | "left" | "right";

/** A seat closed in by panels, entered by a door. */
export interface CabinSettings {
  door: CabinDoorSide;
  /** Which side the door is hinged, seen from outside; none = an open doorway. */
  swing?: "left" | "right" | "none";
  /** Panel height, cm. */
  height?: number;
}

export interface ObjectProperties {
  category?: string;
  tier?: "standard" | "premium";
  hasPowerSocket?: boolean;
  zone?: string | null;
  color?: string;
  swing?: "left" | "right" | "none";
  fontSize?: number;
  vehicle?: Vehicle;
  /** wall, partition, lane: how far the middle bows out from straight (cm); + towards the local top. */
  bend?: number;
  /** seat: a cabin around it, with a door. */
  cabin?: CabinSettings;
}

/** A corner of a free-form room. `bend` curves the edge to the next corner; `r` rounds this corner. */
export interface OutlineCorner {
  x: number;
  y: number;
  r?: number;
  bend?: number;
}

/** Placement of the uploaded floor-plan picture under the drawing (designer only). */
export interface LayoutBackground {
  x: number;
  y: number;
  width: number;
  height: number;
  opacity?: number;
  locked?: boolean;
  hidden?: boolean;
}

export interface LayoutObject {
  id: string;
  type: ObjectType;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  label?: string;
  seatNumber?: string;
  groupId?: string | null;
  locked?: boolean;
  properties?: ObjectProperties;
}

export interface LayoutDocument {
  layout_version: 1;
  unit: "cm";
  room: { width: number; height: number; outline?: OutlineCorner[]; wall?: { thickness: number } };
  grid?: { size: number };
  objects: LayoutObject[];
  background?: LayoutBackground;
}

export interface ValidationIssue {
  code: string;
  message: string;
  object_ids: string[];
}

export interface ValidationReport {
  valid: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  stats: { objects?: number; seats?: number };
}

export function emptyDocument(width = 1000, height = 800): LayoutDocument {
  return { layout_version: 1, unit: "cm", room: { width, height }, grid: { size: 10 }, objects: [] };
}
