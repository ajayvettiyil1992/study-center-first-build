import * as React from "react";
import { Link } from "react-router-dom";
import { Hairline } from "@/components/hairline/Hairline";
import { Button } from "@/components/ui/button";
import { type BusinessCopy, useBusiness } from "./business";

/**
 * The home page hero's sample floor, drawn as a Hairline figure picked by the site's kind of business: a
 * reading hall for a study center, a car park for parking, a party hall for a function venue. Point at a spot
 * and a free one answers; a booked one stays put. The figure's read-out ("B2 · free") drives the line under it.
 */
export function HeroHall({ business }: { business?: BusinessCopy } = {}) {
  const site = useBusiness();
  const biz = business ?? site;
  const [read, setRead] = React.useState("rest");
  const [id, state] = read === "rest" ? [biz.hero.home, "free"] : read.split(" · ");
  const resting = read === "rest";
  const [title, text] = resting ? biz.lines.rest : state === "booked" ? biz.lines.booked : biz.lines.free;
  return (
    <div className="rounded-3xl border border-black/[0.05] bg-card p-5 shadow-tier2 sm:p-6">
      <p className="text-right text-sm text-muted-foreground"><span className="tabular-nums">{biz.hero.count}</span> {biz.hero.unit}</p>
      <Hairline source={biz.hero.figure} showReadout={false} onRead={setRead} className="hairline-card -mx-2 -my-6 sm:-my-12" />
      <div className="mt-2 flex flex-wrap items-center justify-between gap-4 border-t border-black/[0.07] pt-4">
        <div className="flex min-w-0 items-center gap-3" aria-live="polite">
          <span className={state === "booked"
            ? "flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-dashed border-foreground/25 font-mono text-sm text-muted-foreground"
            : "flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary font-mono text-sm text-white"}>{id}</span>
          <div className="min-w-0 text-sm leading-snug">
            <div className="font-medium">{title}</div>
            <div className="text-muted-foreground">{text}</div>
          </div>
        </div>
        <Button asChild variant="outline" className="shrink-0"><Link to="/centers">{biz.cta}</Link></Button>
      </div>
    </div>
  );
}
