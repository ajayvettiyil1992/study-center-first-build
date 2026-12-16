import { describe, expect, it } from "vitest";
import { buildScene } from "@/three/scene";
import { findProblems } from "./operations";
import { bentPolyline, bounds, flatten, normalise, outlineProblems, pointInPolygon, preset, roomOutline, signedArea, splitEdge } from "./outline";

import type { LayoutDocument, LayoutObject } from "./types";

const L = preset("l", 1000, 800);
const doc = (extra: Partial<LayoutDocument["room"]> = {}, objects: LayoutObject[] = []): LayoutDocument => ({
  layout_version: 1, unit: "cm", room: { width: 1000, height: 800, ...extra }, grid: { size: 10 }, objects,
});
const seat = (id: string, x: number, y: number): LayoutObject => ({ id, type: "seat", seatNumber: id, x, y, width: 60, height: 60, rotation: 0 });

describe("room outline", () => {
  it("is the old rectangle when there is none", () => {
    expect(flatten(roomOutline(doc()))).toEqual([{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 800 }, { x: 0, y: 800 }]);
  });

  it("draws a circle from four bent edges", () => {
    const c = preset("circle", 800, 800);
    expect(Math.abs(signedArea(flatten(c)) / (Math.PI * 400 * 400) - 1)).toBeLessThan(0.01);
    const b = bounds(flatten(c));
    expect(b.minX).toBeGreaterThan(-2);
    expect(b.maxX).toBeLessThan(802);
  });

  it("rounds a corner tangent to both edges", () => {
    const pts = flatten([{ x: 0, y: 0, r: 100 }, { x: 1000, y: 0 }, { x: 1000, y: 800 }, { x: 0, y: 800 }]);
    const rounded = pts.map((p) => [Math.round(p.x), Math.round(p.y)]);
    expect(rounded).toContainEqual([0, 100]);
    expect(rounded).toContainEqual([100, 0]);
    expect(pointInPolygon(5, 5, pts)).toBe(false);
  });

  it("knows what is inside an L", () => {
    const pts = flatten(L);
    expect(pointInPolygon(200, 600, pts)).toBe(true);
    expect(pointInPolygon(800, 600, pts)).toBe(false);
  });

  it("refuses broken outlines", () => {
    expect(outlineProblems(L)).toEqual([]);
    expect(outlineProblems([{ x: 0, y: 0 }, { x: 1000, y: 800 }, { x: 1000, y: 0 }, { x: 0, y: 800 }])).toContain("The outline crosses itself");
    expect(outlineProblems([{ x: 0, y: 0, bend: 900 }, { x: 1000, y: 0 }, { x: 500, y: 800 }])[0]).toMatch(/half circle/);
  });

  it("keeps the floor in positive coordinates, moving what stands on it", () => {
    // the top edge bulges 100 cm above y = 0
    const d = normalise(doc({ outline: [{ x: 0, y: 0, bend: 100 }, { x: 1000, y: 0 }, { x: 1000, y: 800 }, { x: 0, y: 800 }] }, [seat("A1", 100, 100)]));
    expect(d.room.outline![0].y).toBe(100);
    expect(d.objects[0].y).toBe(200);
    expect(d.room.height).toBe(900);
  });

  it("splits a bent edge at its middle into two gentler arcs", () => {
    const o = [{ x: 0, y: 0, bend: 200 }, { x: 800, y: 0 }, { x: 800, y: 600 }, { x: 0, y: 600 }];
    const next = splitEdge(o, 0, { x: 0, y: 0 });
    expect(next).toHaveLength(5);
    expect(next[1]).toMatchObject({ x: 400, y: -200 });
    expect(next[0].bend).toBeGreaterThan(0);
    expect(next[0].bend!).toBeLessThan(200);
  });
});

describe("shaped rooms elsewhere", () => {
  it("flags objects in an L's notch", () => {
    const p = findProblems(doc({ outline: L }, [seat("A1", 100, 100), seat("A2", 800, 600)]));
    expect([...p.outsideIds]).toEqual(["A2"]);
  });

  it("stands an outer wall along every edge and shapes the floor", () => {
    const scene = buildScene(doc({ outline: L, wall: { thickness: 20 } }));
    expect(scene.room.outline).toHaveLength(6);
    const walls = scene.parts.filter((p) => p.objectId === "outer-wall");
    expect(walls).toHaveLength(6);
    // the top wall sits just above the floor (outside), not across it
    const top = walls.find((w) => Math.abs(w.rotationY) < 1e-6 && w.position[2] < 0.5)!;
    expect(top.position[2]).toBeCloseTo(-0.1, 5);
  });

  it("splits a curved wall into short straight pieces", () => {
    const wall: LayoutObject = { id: "w", type: "wall", x: 100, y: 300, width: 400, height: 15, rotation: 0, properties: { bend: 100 } };
    expect(bentPolyline(wall)[0]).toEqual({ x: 100, y: 307.5 });
    const parts = buildScene(doc({}, [wall])).parts.filter((p) => p.objectId === "w");
    expect(parts.length).toBeGreaterThan(4);
    const minZ = Math.min(...parts.map((p) => p.position[2]));
    expect(minZ).toBeLessThan(2.2); // bows towards the top: apex at 2.075 m, a straight wall sits at 3.075 m
  });
});
