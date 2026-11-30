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
  | "label";

export interface ObjectProperties {
  category?: string;
  tier?: "standard" | "premium";
  hasPowerSocket?: boolean;
  zone?: string | null;
  color?: string;
  swing?: "left" | "right" | "none";
  fontSize?: number;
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
  room: { width: number; height: number };
  grid?: { size: number };
  objects: LayoutObject[];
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
