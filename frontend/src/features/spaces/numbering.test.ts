import { previewGrid, rowLetters, seatLabel } from "./numbering";

describe("seat numbering (mirrors backend)", () => {
  it("produces spreadsheet-style row letters", () => {
    expect([0, 25, 26, 27, 701, 702].map(rowLetters)).toEqual(["A", "Z", "AA", "AB", "ZZ", "AAA"]);
  });
  it("supports the three schemes", () => {
    expect(previewGrid({ scheme: "row_letter", prefix: "", padding: 2, start: 1, startRow: 0 }, 2, 2)).toEqual([
      ["A01", "A02"],
      ["B01", "B02"],
    ]);
    expect(previewGrid({ scheme: "sequential", prefix: "", padding: 3, start: 1, startRow: 0 }, 2, 2).flat()).toEqual([
      "001", "002", "003", "004",
    ]);
    expect(seatLabel({ scheme: "row_number", prefix: "P", padding: 2, start: 1, startRow: 0 }, 0, 1, 2)).toBe("P1-02");
    expect(seatLabel({ scheme: "row_letter", prefix: "", padding: 2, start: 1, startRow: 1 }, 0, 0, 1)).toBe("B01");
  });
});
