/** Building blocks of the public website (brand-coloured through the --primary token). */
import { MapPin } from "lucide-react";
import * as React from "react";
import { Link } from "react-router-dom";
import { Badge } from "@/components/ui/badge";
import type { PublicBranch } from "@/types/api";
import { cn } from "@/utils/cn";
import { useVenueBase } from "./venue-base";

export function Eyebrow({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <span className={cn("paper-label", className)}>
      {children}
    </span>
  );
}

export function SectionHeading({ eyebrow, title, text, action, className }: { eyebrow?: string; title: string; text?: string; action?: React.ReactNode; className?: string }) {
  return (
    <div className={cn("mb-8 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between", className)}>
      <div className="max-w-2xl space-y-2">
        {eyebrow ? <p className="paper-label">{eyebrow}</p> : null}
        <h2 className="text-balance text-3xl font-medium tracking-[-0.035em] sm:text-[2.6rem] sm:leading-[1.1]">{title}</h2>
        {text ? <p className="text-muted-foreground">{text}</p> : null}
      </div>
      {action}
    </div>
  );
}

/** Initials of a name, for card covers without photos. */
export function initials(name: string): string {
  return name.replace(/\[.*?\]/g, "").trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("") || "SC";
}

/** Branded cover art (no stock photos: centers have no uploaded images). The angle varies per name. */
export function CoverArt({ name, className, children }: { name: string; className?: string; children?: React.ReactNode }) {
  const angle = [...name].reduce((a, c) => a + c.charCodeAt(0), 0) % 360;
  return (
    <div
      className={cn("relative overflow-hidden", className)}
      style={{ backgroundImage: `linear-gradient(${angle}deg, hsl(var(--primary)), hsl(var(--primary) / 0.55))` }}
    >
      <div className="absolute inset-0 opacity-30 [background-image:radial-gradient(white_1px,transparent_1px)] [background-size:16px_16px]" />
      <SeatPattern className="absolute -bottom-3 -right-3 h-28 w-40 text-white/25" />
      {children}
    </div>
  );
}

/** A small grid of desk-and-chair shapes, used as a decorative motif. */
export function SeatPattern({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 160 112" className={className} aria-hidden="true">
      {Array.from({ length: 12 }).map((_, i) => {
        const x = (i % 4) * 40 + 4;
        const y = Math.floor(i / 4) * 36 + 4;
        return (
          <g key={i} fill="currentColor">
            <rect x={x} y={y} width="30" height="8" rx="2" />
            <rect x={x + 7} y={y + 11} width="16" height="14" rx="4" />
          </g>
        );
      })}
    </svg>
  );
}

export function BranchCard({ b }: { b: PublicBranch }) {
  const base = useVenueBase();
  const place = [b.city, b.state].filter(Boolean).join(", ");
  return (
    <Link to={`${base}/${b.id}`} className="group block h-full min-w-0 rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <article className="flex h-full flex-col overflow-hidden rounded-2xl border bg-card shadow-tier1 transition-[transform,box-shadow] duration-200 group-hover:-translate-y-0.5 group-hover:shadow-tier2">
        <CoverArt name={b.name} className="h-36">
          <span className="absolute left-4 top-4 flex h-11 w-11 items-center justify-center rounded-xl bg-white/90 text-sm font-semibold text-primary shadow-sm">{initials(b.name)}</span>
          {place ? <span className="absolute bottom-3 left-4 inline-flex items-center gap-1 rounded-full bg-black/25 px-2.5 py-1 text-xs font-medium text-white backdrop-blur"><MapPin className="h-3 w-3" />{place}</span> : null}
        </CoverArt>
        <div className="flex flex-1 flex-col gap-3 p-5">
          <div>
            <h3 className="text-lg font-semibold leading-tight group-hover:text-primary">{b.name}</h3>
            <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{b.description || b.organization_name}</p>
          </div>
          {b.facilities.length ? (
            <div className="mt-auto flex flex-wrap gap-1.5">
              {b.facilities.slice(0, 4).map((f) => <Badge key={f.id} variant="secondary" className="rounded-full">{f.name}</Badge>)}
              {b.facilities.length > 4 ? <Badge variant="outline" className="rounded-full">+{b.facilities.length - 4}</Badge> : null}
            </div>
          ) : null}
        </div>
      </article>
    </Link>
  );
}

/** Calendar-style date tile for event cards. */
export function DateTile({ iso, className }: { iso: string; className?: string }) {
  const d = new Date(iso);
  return (
    <div className={cn("flex w-14 shrink-0 flex-col items-center overflow-hidden rounded-xl border bg-card text-center shadow-sm", className)}>
      <span className="w-full bg-primary py-0.5 font-mono text-[10.5px] text-primary-foreground">{d.toLocaleDateString(undefined, { month: "short" })}</span>
      <span className="py-1 text-xl font-semibold leading-none">{d.getDate()}</span>
      <span className="pb-1 font-mono text-[10.5px] text-muted-foreground">{d.toLocaleDateString(undefined, { weekday: "short" })}</span>
    </div>
  );
}

/** Header band for public listing pages (centers, events, about). */
export function PageHero({ eyebrow, title, text, children }: { eyebrow: string; title: string; text?: string; children?: React.ReactNode }) {
  return (
    <section className="relative overflow-hidden border-b">
      <div className="stagger-in container space-y-4 py-12 sm:py-16">
        <Eyebrow>{eyebrow}</Eyebrow>
        <h1 className="text-balance text-4xl font-medium tracking-[-0.04em] sm:text-[3.25rem] sm:leading-[1.05]">{title}</h1>
        {text ? <p className="max-w-2xl text-lg text-muted-foreground">{text}</p> : null}
        {children}
      </div>
    </section>
  );
}
