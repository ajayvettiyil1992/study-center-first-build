import blindsFigure from "./blinds.js?raw";
import combFigure from "./comb.js?raw";
import tiersFigure from "./tiers.js?raw";
import { Hairline } from "./Hairline";
import { cn } from "@/utils/cn";

const FIGURES = { comb: combFigure, tiers: tiersFigure, blinds: blindsFigure };

/**
 * A faint Hairline figure laid behind a section's content: the honeycomb the mark is cut from, a lecture
 * hall's flip seats or an evening window's blinds. It sits under the content, so it answers the pointer only where the page is
 * empty, and fades out at its edges.
 */
export function HairlineBackdrop({ figure, className }: { figure: keyof typeof FIGURES; className?: string }) {
  return (
    <div aria-hidden="true" className={cn("hairline-faint pointer-events-none absolute hidden md:block", className)}>
      <Hairline source={FIGURES[figure]} decorative className="pointer-events-auto w-full" />
    </div>
  );
}
