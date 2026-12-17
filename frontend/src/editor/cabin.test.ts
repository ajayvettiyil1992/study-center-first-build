import { describe, expect, it } from "vitest";
import { buildScene } from "@/three/scene";
import { cabinGeometry, CABIN_PANEL, innerSeat } from "./cabin";
import { emptyDocument, type CabinSettings, type LayoutObject } from "./types";

const cabinSeat = (cabin?: CabinSettings, w = 120, h = 150): LayoutObject => ({
  id: "c1", type: "seat", x: 100, y: 100, width: w, height: h, rotation: 0, seatNumber: "C01",
  properties: { category: "standard", ...(cabin ? { cabin } : {}) },
});

describe("cabin seats", () => {
  it("a plain seat has no cabin", () => {
    expect(cabinGeometry(cabinSeat())).toBeNull();
    expect(innerSeat(cabinSeat())).toEqual(cabinSeat());
  });

  it("closes the front and both sides, and leaves a doorway in the back", () => {
    const g = cabinGeometry(cabinSeat({ door: "back", swing: "none" }))!;
    // front + two sides whole, the back in two pieces around the doorway
    expect(g.panels).toHaveLength(5);
    const back = g.panels.filter((p) => p.y === 150 - CABIN_PANEL);
    const covered = back.reduce((s, p) => s + p.width, 0);
    expect(covered + g.door.width).toBeCloseTo(120);
    expect(g.door.width).toBe(70);
    expect(g.door.leaf).toBeUndefined();
  });

  it("hangs the door on the side asked, seen from outside, opening into the cabin", () => {
    // from outside the back, facing in (up the plan), left is the smaller x
    const left = cabinGeometry(cabinSeat({ door: "back", swing: "left" }))!;
    const right = cabinGeometry(cabinSeat({ door: "back", swing: "right" }))!;
    expect(left.door.leaf!.hinge.x).toBeLessThan(right.door.leaf!.hinge.x);
    expect(left.door.leaf!.open.y).toBeLessThan(left.door.leaf!.hinge.y);
    // a door in the left side opens to the right, into the cabin
    const side = cabinGeometry(cabinSeat({ door: "left" }))!;
    expect(side.door.leaf!.open.x).toBeGreaterThan(side.door.leaf!.hinge.x);
    // a side door sits towards the back, by the chair
    expect((side.door.from.y + side.door.to.y) / 2).toBeGreaterThan(75);
  });

  it("keeps the desk and chair inside the panels, on the same centre", () => {
    const o = cabinSeat({ door: "right" });
    const inner = innerSeat(o);
    expect(inner.x + inner.width / 2).toBeCloseTo(o.x + o.width / 2);
    expect(inner.y + inner.height / 2).toBeCloseTo(o.y + o.height / 2);
    expect(inner.width).toBeLessThan(o.width - 2 * CABIN_PANEL);
  });

  it("stands its panels and door up in 3D, and they pick the seat", () => {
    const doc = emptyDocument();
    doc.objects = [cabinSeat({ door: "back", swing: "right", height: 180 })];
    const parts = buildScene(doc).parts;
    const panels = parts.filter((p) => p.kind === "cabin_panel");
    expect(panels).toHaveLength(5);
    expect(panels.every((p) => p.size[1] === 1.8 && p.seatId === "c1")).toBe(true);
    expect(parts.filter((p) => p.kind === "cabin_door")).toHaveLength(1);
    expect(buildScene(doc).seats).toHaveLength(1);
  });
});
