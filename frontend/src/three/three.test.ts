import { describe, expect, it } from "vitest";
import type { LayoutDocument } from "@/editor/types";
import { buildScene, groupParts, seatColor, STATUS_COLORS } from "./scene";
import { boxCentre, cmToWorld, docRotationToY, rotateOffset } from "./units";

const doc = (objects: LayoutDocument["objects"]): LayoutDocument => ({
  layout_version: 1,
  unit: "cm",
  room: { width: 1000, height: 800 },
  objects,
});

describe("units", () => {
  it("converts centimetres to metres and finds box centres", () => {
    expect(cmToWorld(250)).toBe(2.5);
    expect(boxCentre(100, 200, 60, 40)).toEqual([1.3, 2.2]);
  });

  it("maps clockwise document rotation to a negative Y rotation", () => {
    expect(docRotationToY(90)).toBeCloseTo(-Math.PI / 2);
    expect(docRotationToY(0)).toBe(-0);
  });

  it("rotates offsets clockwise in plan view (+x towards +y)", () => {
    const [x, z] = rotateOffset(1, 0, 90);
    expect(x).toBeCloseTo(0);
    expect(z).toBeCloseTo(1);
  });
});

describe("buildScene", () => {
  it("splits a seat into a desk at the front and a chair at the back", () => {
    const s = buildScene(doc([{ id: "s1", type: "seat", seatNumber: "A01", x: 100, y: 100, width: 60, height: 60, rotation: 0, properties: { category: "premium" } }]));
    const groups = groupParts(s.parts);
    const desk = groups.get("seat_desk")![0];
    const chair = groups.get("seat_chair")![0];
    // Rotation 0 faces the top of the room (−z), so the desk is nearer z = 1.0 than the chair.
    expect(desk.position[2]).toBeLessThan(chair.position[2]);
    expect(desk.seatId).toBe("s1");
    expect(s.seats).toEqual([{ id: "s1", seatNumber: "A01", category: "premium", tier: undefined, centre: [1.3, 0.75, 1.3] }]);
  });

  it("puts a desk behind the chair when the seat faces the bottom (180°)", () => {
    const s = buildScene(doc([{ id: "s1", type: "seat", seatNumber: "A01", x: 100, y: 100, width: 60, height: 60, rotation: 180 }]));
    const g = groupParts(s.parts);
    expect(g.get("seat_desk")![0].position[2]).toBeGreaterThan(g.get("seat_chair")![0].position[2]);
  });

  it("builds walls at room height and windows above the sill", () => {
    const s = buildScene(
      doc([
        { id: "w", type: "wall", x: 0, y: 0, width: 1000, height: 15, rotation: 0 },
        { id: "win", type: "window", x: 100, y: 0, width: 200, height: 15, rotation: 0 },
        { id: "lbl", type: "label", x: 10, y: 10, width: 100, height: 20, rotation: 0, label: "Quiet zone" },
      ]),
      3.2,
    );
    const g = groupParts(s.parts);
    expect(g.get("wall")![0].size).toEqual([10, 3.2, 0.15]);
    const win = g.get("window")![0];
    expect(win.position[1] - win.size[1] / 2).toBeCloseTo(0.9);
    expect(s.labels[0].text).toBe("Quiet zone");
    expect(s.room).toEqual({ width: 10, depth: 8, height: 3.2 });
  });
});

describe("seatColor", () => {
  const seat = { id: "s1", category: "premium" };
  it("prefers highlight, then status, then category colour", () => {
    expect(seatColor(seat, { categoryColors: { premium: "#abcdef" } })).toBe("#abcdef");
    expect(seatColor(seat, { status: { s1: "occupied" }, categoryColors: { premium: "#abcdef" } })).toBe(STATUS_COLORS.occupied);
    expect(seatColor(seat, { status: { s1: "occupied" }, highlighted: new Set(["s1"]) })).toBe(STATUS_COLORS.selected);
    expect(seatColor({ id: "x" }, {})).toBe("#64748b");
  });
});
