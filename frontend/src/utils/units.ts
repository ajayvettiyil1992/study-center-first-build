import type { BookingUnit, PeriodUnit } from "@/types/domain";

/** Booking types in display order; the server uses the same codes (apps/spaces/models.py BOOKING_UNITS). */
export const BOOKING_UNITS: BookingUnit[] = ["hour", "day", "week", "month", "quarter", "halfyear"];
export const PERIOD_UNITS: PeriodUnit[] = ["day", "week", "month", "quarter", "halfyear"];

/** "Hourly", "Quarterly", ... for pickers and badges. */
export const UNIT_LABEL: Record<BookingUnit, string> = {
  hour: "Hourly", day: "Daily", week: "Weekly", month: "Monthly", quarter: "Quarterly", halfyear: "Half-yearly",
};

/** The unit as a noun: "per hour", "per half year". */
export const UNIT_NOUN: Record<BookingUnit, string> = {
  hour: "hour", day: "day", week: "week", month: "month", quarter: "quarter", halfyear: "half year",
};

/** Label of the "how many" field. */
export const UNIT_QTY: Record<BookingUnit, string> = {
  hour: "Hours", day: "Days", week: "Weeks", month: "Months", quarter: "Quarters", halfyear: "Half years",
};

/** Upper limit of the "how many" field (availability looks at most a year ahead). */
export const UNIT_MAX: Record<BookingUnit, number> = { hour: 16, day: 31, week: 12, month: 12, quarter: 4, halfyear: 2 };

export function unitNoun(unit: string, count = 1): string {
  const noun = UNIT_NOUN[unit as BookingUnit] ?? unit;
  return count === 1 ? noun : `${noun}s`;
}

/** Calendar months in one period unit (0 for day/week). */
export const MONTHS_IN: Record<PeriodUnit, number> = { day: 0, week: 0, month: 1, quarter: 3, halfyear: 6 };
