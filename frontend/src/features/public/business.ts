import banquetFigure from "@/components/hairline/banquet.js?raw";
import combFigure from "@/components/hairline/comb.js?raw";
import hallFigure from "@/components/hairline/hall.js?raw";
import lotFigure from "@/components/hairline/lot.js?raw";
import readingHallFigure from "@/components/hairline/reading-hall.js?raw";
import tiersFigure from "@/components/hairline/tiers.js?raw";
import { useSite } from "@/stores/site";
import type { BusinessType } from "@/types/api";

/** The words and drawings a site uses for its kind of business. The platform's own site uses "other". */
export interface BusinessCopy {
  /** The hero card's figure, whose read-out is "<id> · free|booked", and the spot it rests on. */
  hero: { figure: string; home: string; count: string; unit: string };
  /** The hero card's two lines: at rest, over a booked spot, over a free one. */
  lines: { rest: [string, string]; booked: [string, string]; free: [string, string] };
  cta: string;
  headline: string;
  subtitle: { org: string; platform: string };
  closing: { title: string; figure: string };
}

export const BUSINESS: Record<BusinessType, BusinessCopy> = {
  study_center: {
    hero: { figure: readingHallFigure, home: "A3", count: "13 of 18", unit: "desks free" },
    lines: {
      rest: ["Your desk for this afternoon", "Point at another desk to compare"],
      booked: ["Already booked", "Someone has this desk today"],
      free: ["Free right now", "Lifted and ready to book"],
    },
    cta: "Find a desk like this",
    headline: "Choose your desk before you leave home",
    subtitle: {
      org: "See which desks are free at our centers and reserve one by the hour, the day or the month.",
      platform: "Find a study center near you, see which desks are free and reserve one by the hour, the day or the month.",
    },
    closing: { title: "Find a free desk for this afternoon", figure: hallFigure },
  },
  parking: {
    hero: { figure: lotFigure, home: "A3", count: "7 of 12", unit: "bays free" },
    lines: {
      rest: ["Your bay for this evening", "Point at another bay to compare"],
      booked: ["Already booked", "Someone has parked here today"],
      free: ["Free right now", "Lifted and ready to book"],
    },
    cta: "Find a bay like this",
    headline: "Reserve your parking bay before you set off",
    subtitle: {
      org: "See which bays are free at our car parks and reserve one by the hour, the day or the month.",
      platform: "Find a car park near you, see which bays are free and reserve one by the hour, the day or the month.",
    },
    closing: { title: "Find a free bay for this evening", figure: combFigure },
  },
  event_venue: {
    hero: { figure: banquetFigure, home: "T2", count: "2 of 4", unit: "tables free" },
    lines: {
      rest: ["Your table for the party", "Point at another table to compare"],
      booked: ["Already reserved", "Another party has this table"],
      free: ["Free on your date", "Chairs out and ready to book"],
    },
    cta: "Find a table like this",
    headline: "Book the hall, and every seat in it",
    subtitle: {
      org: "See which tables and seats are free for your date, and reserve them for a party, a function or an event.",
      platform: "Find a function hall near you, see which tables are free and reserve them for your date.",
    },
    closing: { title: "Find a hall for your next celebration", figure: tiersFigure },
  },
  other: {
    hero: { figure: lotFigure, home: "A3", count: "7 of 12", unit: "spots free" },
    lines: {
      rest: ["Your spot for this evening", "Point at another bay to compare"],
      booked: ["Already booked", "Someone has parked here today"],
      free: ["Free right now", "Lifted and ready to book"],
    },
    cta: "Find a spot like this",
    headline: "The right space, right when you need it.",
    subtitle: {
      org: "See which spots are free at our venues and reserve one by the hour, the day or the month.",
      platform: "Skip the hassle of searching. Discover available spaces nearby and reserve yours with ease.",
    },
    closing: { title: "Find a free spot for this evening", figure: banquetFigure },
  },
};

/** The current site's kind of business: its organization's, or "other" on the platform's own site. */
export function useBusiness(): BusinessCopy {
  const type = useSite((s) => s.site?.organization?.business_type) ?? "other";
  return BUSINESS[type] ?? BUSINESS.other;
}

/** The kinds of business the platform's own home page shows in turn, with their tab labels. */
export const SHOWCASE: { type: BusinessType; label: string }[] = [
  { type: "study_center", label: "Study centers" },
  { type: "parking", label: "Parking" },
  { type: "event_venue", label: "Function halls" },
];
