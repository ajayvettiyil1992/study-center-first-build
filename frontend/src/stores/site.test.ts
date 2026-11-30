import { describe, expect, it } from "vitest";
import { hexToHslTriplet } from "./site";

describe("hexToHslTriplet", () => {
  it("converts brand colours to the HSL token format", () => {
    expect(hexToHslTriplet("#1d4ed8")).toBe("224 76% 48%");
    expect(hexToHslTriplet("#ffffff")).toBe("0 0% 100%");
    expect(hexToHslTriplet("0f766e")).toBe("175 77% 26%");
  });
  it("rejects anything that is not a 6-digit hex colour", () => {
    expect(hexToHslTriplet("teal")).toBeNull();
    expect(hexToHslTriplet("#fff")).toBeNull();
  });
});
