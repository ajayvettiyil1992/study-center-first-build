import {
  Armchair,
  Archive,
  Bike,
  Car,
  Circle,
  Columns2,
  DoorClosed,
  DoorOpen,
  Minus,
  PanelTop,
  RectangleHorizontal,
  Square,
  SquareStack,
  Table,
  Type,
  Waypoints,
  type LucideIcon,
} from "lucide-react";
import { isBookable, type LayoutObject, type ObjectProperties, type ObjectType } from "./types";

export interface CatalogItem {
  key: string;
  type: ObjectType;
  label: string;
  group: "Seats" | "Parking" | "Furniture" | "Structure" | "Annotation";
  icon: LucideIcon;
  width: number;
  height: number;
  properties?: ObjectProperties;
  text?: string;
}

export const CATALOG: CatalogItem[] = [
  { key: "seat", type: "seat", label: "Study seat", group: "Seats", icon: Armchair, width: 60, height: 60, properties: { category: "standard" } },
  { key: "seat-premium", type: "seat", label: "Premium seat", group: "Seats", icon: Armchair, width: 70, height: 70, properties: { category: "premium", tier: "premium", hasPowerSocket: true } },
  { key: "seat-cubicle", type: "seat", label: "Cubicle seat", group: "Seats", icon: SquareStack, width: 80, height: 80, properties: { category: "private_cubicle", tier: "premium", hasPowerSocket: true } },
  { key: "seat-cabin", type: "seat", label: "Cabin seat", group: "Seats", icon: DoorClosed, width: 120, height: 150, properties: { category: "private_cubicle", tier: "premium", hasPowerSocket: true, cabin: { door: "back", swing: "right", height: 150 } } },
  { key: "seat-exam", type: "seat", label: "Exam seat", group: "Seats", icon: Armchair, width: 60, height: 60, properties: { category: "examination" } },
  { key: "bay-car", type: "parking_bay", label: "Car bay", group: "Parking", icon: Car, width: 250, height: 500, properties: { vehicle: "car", category: "car_bay" } },
  { key: "bay-two-wheeler", type: "parking_bay", label: "Two-wheeler bay", group: "Parking", icon: Bike, width: 100, height: 200, properties: { vehicle: "two_wheeler", category: "two_wheeler_bay" } },
  { key: "lane", type: "lane", label: "Drive lane", group: "Parking", icon: Waypoints, width: 1000, height: 550 },
  { key: "pillar", type: "pillar", label: "Pillar", group: "Parking", icon: Columns2, width: 60, height: 60 },
  { key: "desk", type: "desk", label: "Desk", group: "Furniture", icon: RectangleHorizontal, width: 120, height: 60 },
  { key: "chair", type: "chair", label: "Chair", group: "Furniture", icon: Square, width: 45, height: 45 },
  { key: "table", type: "table", label: "Table", group: "Furniture", icon: Table, width: 180, height: 90 },
  { key: "round_table", type: "round_table", label: "Round table", group: "Furniture", icon: Circle, width: 140, height: 140 },
  { key: "cabinet", type: "cabinet", label: "Cabinet / locker", group: "Furniture", icon: Archive, width: 90, height: 45 },
  { key: "wall", type: "wall", label: "Wall", group: "Structure", icon: Minus, width: 300, height: 15 },
  { key: "partition", type: "partition", label: "Partition", group: "Structure", icon: Minus, width: 150, height: 6 },
  { key: "door", type: "door", label: "Door", group: "Structure", icon: DoorOpen, width: 90, height: 10, properties: { swing: "right" } },
  { key: "window", type: "window", label: "Window", group: "Structure", icon: PanelTop, width: 120, height: 10 },
  { key: "label", type: "label", label: "Text label", group: "Annotation", icon: Type, width: 160, height: 40, text: "Label", properties: { fontSize: 24 } },
];

export const CATALOG_BY_KEY = Object.fromEntries(CATALOG.map((c) => [c.key, c])) as Record<string, CatalogItem>;

export const TYPE_LABEL: Record<ObjectType, string> = {
  seat: "Seat",
  desk: "Desk",
  chair: "Chair",
  table: "Table",
  round_table: "Round table",
  wall: "Wall",
  door: "Door",
  window: "Window",
  partition: "Partition",
  cabinet: "Cabinet",
  label: "Label",
  parking_bay: "Parking bay",
  lane: "Drive lane",
  pillar: "Pillar",
};

let counter = 0;
export function newId(type: ObjectType): string {
  counter = (counter + 1) % 1_000_000;
  const rand = Math.random().toString(36).slice(2, 8);
  return `${type.replace("_", "")}-${Date.now().toString(36)}${rand}${counter}`.slice(0, 64);
}

/** Creates an object from a catalogue item centred on (cx, cy). */
export function createFromCatalog(item: CatalogItem, cx: number, cy: number, seatNumber?: string): LayoutObject {
  const obj: LayoutObject = {
    id: newId(item.type),
    type: item.type,
    x: Math.round(cx - item.width / 2),
    y: Math.round(cy - item.height / 2),
    width: item.width,
    height: item.height,
    rotation: 0,
  };
  if (item.properties) obj.properties = { ...item.properties, ...(item.properties.cabin ? { cabin: { ...item.properties.cabin } } : {}) };
  if (item.text) obj.label = item.text;
  if (isBookable(obj)) obj.seatNumber = seatNumber ?? (obj.type === "parking_bay" ? "P01" : "S01");
  return obj;
}
