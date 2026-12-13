import { describe, expect, it } from "vitest";
import { periodFor } from "@/features/booking/RoomBookingPage";
import { formatMoney, tzOffsetMinutes, zonedIso } from "./format";

describe("zonedIso", () => {
  it("converts branch-local wall-clock time to an absolute instant", () => {
    expect(zonedIso("2027-01-05", "10:00", "Asia/Kolkata")).toBe("2027-01-05T04:30:00.000Z");
    expect(zonedIso("2027-01-05", "00:00", "UTC")).toBe("2027-01-05T00:00:00.000Z");
  });

  it("handles daylight-saving offsets", () => {
    expect(zonedIso("2027-07-01", "09:00", "Europe/London")).toBe("2027-07-01T08:00:00.000Z");
    expect(zonedIso("2027-01-01", "09:00", "Europe/London")).toBe("2027-01-01T09:00:00.000Z");
    expect(tzOffsetMinutes(new Date("2027-01-05T00:00:00Z"), "Asia/Kolkata")).toBe(330);
  });
});

describe("periodFor (mirrors the server's schedule)", () => {
  it("hourly bookings run from the chosen time", () => {
    expect(periodFor("hour", "2027-01-05", "10:00", 2, "Asia/Kolkata")).toEqual({ start: "2027-01-05T04:30:00.000Z", end: "2027-01-05T06:30:00.000Z" });
  });
  it("passes cover whole local days, weeks and calendar months", () => {
    expect(periodFor("day", "2027-01-05", "", 2, "Asia/Kolkata")).toEqual({ start: "2027-01-04T18:30:00.000Z", end: "2027-01-06T18:30:00.000Z" });
    expect(periodFor("week", "2027-01-05", "", 1, "UTC").end).toBe("2027-01-12T00:00:00.000Z");
    expect(periodFor("month", "2027-01-31", "", 1, "UTC").end).toBe("2027-02-28T00:00:00.000Z");
    expect(periodFor("quarter", "2027-01-31", "", 1, "UTC").end).toBe("2027-04-30T00:00:00.000Z");
    expect(periodFor("halfyear", "2027-01-15", "", 2, "UTC").end).toBe("2028-01-15T00:00:00.000Z");
  });
});

describe("formatMoney", () => {
  it("formats with the currency and tolerates blanks", () => {
    expect(formatMoney("118.00", "INR")).toMatch(/118/);
    expect(formatMoney(null)).toBe("—");
  });
});
