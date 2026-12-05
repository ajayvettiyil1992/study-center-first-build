import * as React from "react";
import { Link } from "react-router-dom";
import { Hairline } from "@/components/hairline/Hairline";
import readingHall from "@/components/hairline/reading-hall.js?raw";
import { Button } from "@/components/ui/button";

/**
 * The home page hero's sample reading hall, drawn as a Hairline figure (design/hairline/reading-hall.js):
 * point at a desk and a free one lifts and its chair slides out; a booked one keeps its book. The figure's
 * read-out ("B2 · free") drives the line under it.
 */
export function HeroHall() {
  const [read, setRead] = React.useState("rest");
  const [id, state] = read === "rest" ? ["A3", "free"] : read.split(" · ");
  const resting = read === "rest";
  return (
    <div className="rounded-3xl border border-black/[0.05] bg-card p-5 shadow-tier2 sm:p-6">
      <p className="text-right text-sm text-muted-foreground"><span className="tabular-nums">13 of 18</span> desks free</p>
      <Hairline source={readingHall} showReadout={false} onRead={setRead} className="hairline-card -mx-2 -my-6 sm:-my-12" />
      <div className="mt-2 flex flex-wrap items-center justify-between gap-4 border-t border-black/[0.07] pt-4">
        <div className="flex min-w-0 items-center gap-3" aria-live="polite">
          <span className={state === "booked"
            ? "flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-dashed border-foreground/25 font-mono text-sm text-muted-foreground"
            : "flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary font-mono text-sm text-white"}>{id}</span>
          <div className="min-w-0 text-sm leading-snug">
            <div className="font-medium">{resting ? "Your desk for this afternoon" : state === "booked" ? "Already booked" : "Free right now"}</div>
            <div className="text-muted-foreground">{resting ? "Point at another desk to compare" : state === "booked" ? "Someone has this desk today" : "Lifted and ready to book"}</div>
          </div>
        </div>
        <Button asChild variant="outline" className="shrink-0"><Link to="/centers">Find a desk like this</Link></Button>
      </div>
    </div>
  );
}
