import { aabb, boxFromSegment, fromDisplay, normaliseRotation, rulerStep, toDisplay } from "./geometry";
import {
  alignObjects,
  distributeObjects,
  duplicateObjects,
  expandGroups,
  findProblems,
  generateSeatGrid,
  groupObjects,
  nextSeatNumber,
  renumberSeats,
} from "./operations";
import { useEditor } from "./store";
import { emptyDocument, isBookable, numberPrefix, type LayoutObject } from "./types";

const seat = (id: string, n: string, x: number, y: number, extra: Partial<LayoutObject> = {}): LayoutObject => ({
  id, type: "seat", seatNumber: n, x, y, width: 60, height: 60, rotation: 0, properties: { category: "standard" }, ...extra,
});

describe("geometry", () => {
  it("computes rotated bounding boxes about the centre", () => {
    expect(aabb({ x: 0, y: 0, width: 100, height: 20, rotation: 90 })).toEqual({ minX: 40, minY: -40, maxX: 60, maxY: 60 });
  });
  it("builds walls from drawn segments", () => {
    expect(boxFromSegment(0, 0, 300, 0, 15)).toEqual({ x: 0, y: -7.5, width: 300, height: 15, rotation: 0 });
    const v = boxFromSegment(100, 0, 100, 200, 10);
    expect(v.rotation).toBe(90);
    expect(v.x + v.width / 2).toBe(100);
    expect(v.y + v.height / 2).toBe(100);
  });
  it("normalises rotation and converts units", () => {
    expect(normaliseRotation(-90)).toBe(270);
    expect(normaliseRotation(720)).toBe(0);
    expect(toDisplay(250, "m")).toBe(2.5);
    expect(fromDisplay(10, "ft")).toBe(304.8);
    expect(rulerStep(1)).toBe(100);
  });
});

describe("operations", () => {
  const objs = [seat("a", "A01", 0, 0), seat("b", "A02", 100, 50), seat("c", "A03", 400, 10)];

  it("aligns to the selection bounds", () => {
    const out = alignObjects(objs, new Set(["a", "b", "c"]), "top");
    expect(out.map((o) => o.y)).toEqual([0, 0, 0]);
    const right = alignObjects(objs, new Set(["a", "b"]), "right");
    expect(right.find((o) => o.id === "a")!.x).toBe(100);
  });

  it("distributes centres evenly", () => {
    const out = distributeObjects(objs, new Set(["a", "b", "c"]), "x");
    expect(out.find((o) => o.id === "b")!.x).toBe(200);
  });

  it("duplicates with unique seat numbers and remapped groups", () => {
    const grouped = groupObjects(objs, new Set(["a", "b"]));
    const { objects, copies } = duplicateObjects(grouped, grouped.filter((o) => o.groupId));
    expect(copies).toHaveLength(2);
    const numbers = objects.filter((o) => o.type === "seat").map((o) => o.seatNumber);
    expect(new Set(numbers).size).toBe(numbers.length);
    expect(copies[0].groupId).toBeTruthy();
    expect(copies[0].groupId).not.toBe(grouped[0].groupId);
    expect(copies[0].groupId).toBe(copies[1].groupId);
  });

  it("expands selection to whole groups", () => {
    const grouped = groupObjects(objs, new Set(["a", "c"]));
    expect(expandGroups(grouped, ["a"]).sort()).toEqual(["a", "c"]);
  });

  it("generates seat grids with numbering patterns", () => {
    const grid = generateSeatGrid({
      rows: 2, columns: 3, originX: 10, originY: 20, seatWidth: 60, seatHeight: 50, spacingX: 20, spacingY: 30,
      scheme: "row_letter", prefix: "", padding: 2, start: 1, startRow: 0, rotation: 0, properties: { category: "premium" },
    });
    expect(grid.map((g) => g.seatNumber)).toEqual(["A01", "A02", "A03", "B01", "B02", "B03"]);
    expect(grid[1].x).toBe(90);
    expect(grid[3].y).toBe(100);
    expect(grid[0].properties?.category).toBe("premium");
    expect(new Set(grid.map((g) => g.id)).size).toBe(6);
  });

  it("renumbers in reading order with row tolerance", () => {
    const messy = [seat("x", "Z9", 200, 105), seat("y", "Z8", 0, 100), seat("z", "Z7", 100, 0), seat("w", "Z6", 0, 0)];
    const out = renumberSeats(messy, new Set(messy.map((o) => o.id)), { scheme: "row_letter", prefix: "", padding: 2, start: 1, startRow: 0 });
    const by = Object.fromEntries(out.map((o) => [o.id, o.seatNumber]));
    expect(by).toEqual({ w: "A01", z: "A02", y: "B01", x: "B02" });
  });

  it("finds duplicate numbers and out-of-room objects", () => {
    const doc = { ...emptyDocument(500, 500), objects: [seat("a", "A01", 0, 0), seat("b", "a01", 100, 0), seat("c", "C1", 900, 0)] };
    const p = findProblems(doc);
    expect([...p.duplicateIds].sort()).toEqual(["a", "b"]);
    expect([...p.outsideIds]).toEqual(["c"]);
  });

  it("suggests the next free seat number", () => {
    expect(nextSeatNumber([seat("a", "S01", 0, 0), seat("b", "s02", 0, 0)])).toBe("S03");
  });
});

describe("editor store history", () => {
  beforeEach(() => useEditor.getState().load(emptyDocument()));

  it("undoes and redoes committed changes", () => {
    const s = useEditor.getState();
    s.addObjects([seat("a", "A01", 0, 0)]);
    s.nudge(10, 0);
    expect(useEditor.getState().doc.objects[0].x).toBe(10);
    expect(useEditor.getState().dirty).toBe(true);
    useEditor.getState().undo();
    expect(useEditor.getState().doc.objects[0].x).toBe(0);
    useEditor.getState().undo();
    expect(useEditor.getState().doc.objects).toHaveLength(0);
    expect(useEditor.getState().selected).toEqual([]);
    useEditor.getState().redo();
    useEditor.getState().redo();
    expect(useEditor.getState().doc.objects[0].x).toBe(10);
  });

  it("does not move or delete locked objects", () => {
    const s = useEditor.getState();
    s.addObjects([seat("a", "A01", 0, 0, { locked: true })]);
    s.nudge(50, 50);
    s.deleteSelected();
    expect(useEditor.getState().doc.objects).toHaveLength(1);
    expect(useEditor.getState().doc.objects[0].x).toBe(0);
  });

  it("copies, pastes and duplicates selection", () => {
    const s = useEditor.getState();
    s.addObjects([seat("a", "A01", 0, 0)]);
    s.copySelected();
    useEditor.getState().paste();
    useEditor.getState().duplicateSelected();
    const objects = useEditor.getState().doc.objects;
    expect(objects).toHaveLength(3);
    expect(new Set(objects.map((o) => o.seatNumber)).size).toBe(3);
  });
});

describe("parking bays", () => {
  const bay = (id: string, n: string, vehicle: "car" | "two_wheeler" = "car"): LayoutObject => ({
    id, type: "parking_bay", seatNumber: n, x: 0, y: 0, width: 250, height: 500, rotation: 0, properties: { vehicle },
  });
  it("numbers bays by vehicle and never reuses a number a seat or bay holds", () => {
    expect(numberPrefix(bay("a", "P01"))).toBe("P");
    expect(numberPrefix(bay("a", "T01", "two_wheeler"))).toBe("T");
    expect(numberPrefix(seat("s", "S01", 0, 0))).toBe("S");
    expect(nextSeatNumber([bay("a", "P01"), bay("b", "p02")], "P")).toBe("P03");
    expect(nextSeatNumber([bay("a", "S01")], "S")).toBe("S02");
  });
  it("copies a bay with a fresh number of its own kind, and flags two bays with one number", () => {
    const { copies } = duplicateObjects([bay("a", "T01", "two_wheeler")], [bay("a", "T01", "two_wheeler")]);
    expect(copies[0].seatNumber).toBe("T02");
    expect(isBookable(copies[0])).toBe(true);
    const doc = { ...emptyDocument(), objects: [bay("a", "P01"), bay("b", "P01")] };
    expect(findProblems(doc).duplicateIds).toEqual(new Set(["a", "b"]));
  });
  it("lays out a row of bays from the generator", () => {
    const bays = generateSeatGrid({
      type: "parking_bay", rows: 1, columns: 3, originX: 0, originY: 0, seatWidth: 250, seatHeight: 500, spacingX: 0, spacingY: 0,
      scheme: "sequential", prefix: "P", padding: 2, start: 1, startRow: 0, rotation: 0, properties: { vehicle: "car", category: "car_bay" },
    });
    expect(bays.map((b) => [b.type, b.seatNumber, b.x])).toEqual([["parking_bay", "P01", 0], ["parking_bay", "P02", 250], ["parking_bay", "P03", 500]]);
  });
});
