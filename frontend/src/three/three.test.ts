import { describe, expect, it } from "vitest";
import type { LayoutDocument } from "@/editor/types";
import { buildScene, focusOf, groupParts, seatColor, STATUS_COLORS } from "./scene";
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

describe("seat furniture", () => {
  const s = buildScene(doc([{ id: "s1", type: "seat", seatNumber: "A01", x: 100, y: 100, width: 60, height: 60, rotation: 0 }]));
  const g = groupParts(s.parts);

  it("builds a desk on two legs and a chair with a back, post and base, all picking the seat", () => {
    expect(g.get("seat_leg")).toHaveLength(2);
    for (const k of ["seat_desk", "seat_chair", "seat_back", "seat_post", "seat_base"] as const) expect(g.get(k)).toHaveLength(1);
    expect(s.parts.every((p) => p.seatId === "s1")).toBe(true);
  });

  it("puts the chair's back on the side away from the desk, above the cushion", () => {
    const back = g.get("seat_back")![0], cushion = g.get("seat_chair")![0], desk = g.get("seat_desk")![0];
    expect(back.position[2]).toBeGreaterThan(cushion.position[2]);
    expect(back.position[1]).toBeGreaterThan(cushion.position[1]);
    // the desk top sits at desk height
    expect(desk.position[1] + desk.size[1] / 2).toBeCloseTo(0.75);
  });
});

describe("focusOf", () => {
  it("frames the furniture, padded and kept inside the room, and the whole room when it is empty", () => {
    const s = buildScene(doc([
      { id: "w", type: "wall", x: 0, y: 0, width: 1000, height: 15, rotation: 0 },
      { id: "s1", type: "seat", seatNumber: "A01", x: 100, y: 100, width: 60, height: 60, rotation: 0 },
    ]));
    const f = focusOf(s, 0.5);
    expect(f.cx).toBeCloseTo(1.3, 1);
    expect(f.width).toBeLessThan(2);
    expect(focusOf(buildScene(doc([])))).toEqual({ cx: 5, cz: 4, width: 10, depth: 8 });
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

describe("parking", () => {
  const bay = (id: string, n: string, x: number, vehicle: "car" | "two_wheeler") => ({
    id, type: "parking_bay" as const, seatNumber: n, x, y: 0, width: vehicle === "car" ? 250 : 100, height: vehicle === "car" ? 500 : 200, rotation: 0,
    properties: { vehicle },
  });
  it("makes bays bookable like seats, with their vehicle, and draws lanes and pillars as scenery", () => {
    const s = buildScene(doc([
      bay("b1", "P01", 0, "car"), bay("b2", "T01", 300, "two_wheeler"),
      { id: "l", type: "lane", x: 0, y: 500, width: 1000, height: 300, rotation: 0 },
      { id: "p", type: "pillar", x: 900, y: 0, width: 60, height: 60, rotation: 0 },
    ]));
    expect(s.parking).toBe(true);
    expect(s.seats.map((x) => [x.seatNumber, x.vehicle, x.category])).toEqual([["P01", "car", "car_bay"], ["T01", "two_wheeler", "two_wheeler_bay"]]);
    const g = groupParts(s.parts);
    expect(g.get("bay_pad")).toHaveLength(2);
    expect(g.get("bay_line")).toHaveLength(6);
    // a car bay gets a wheel stop and a car; a two-wheeler bay a bike
    expect(g.get("bay_stop")!.map((p) => p.seatId)).toEqual(["b1"]);
    expect(g.get("car_body")!.map((p) => p.seatId)).toEqual(["b1"]);
    expect(g.get("bike_body")!.map((p) => p.seatId)).toEqual(["b2"]);
    expect(g.get("lane")).toHaveLength(1);
    expect(g.get("pillar")![0].size[1]).toBeCloseTo(2.8);
    expect(buildScene(doc([])).parking).toBe(false);
  });
});
