import { useQuery } from "@tanstack/react-query";
import {
  ArrowRight, Box, Building2, CalendarCheck, CalendarDays, CheckCircle2, Clock, CreditCard, DoorOpen, Grid3x3, Mail,
  MapPin, MousePointerClick, Phone, QrCode, Search, Sparkles, Ticket, Users,
} from "lucide-react";
import * as React from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { EmptyState } from "@/components/data-table";
import { CountUp } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/services/api";
import { useAuth } from "@/stores/auth";
import { useBranding, useSite } from "@/stores/site";
import type { OperatingHours, Paginated, PublicBranch, PublicRoom } from "@/types/api";
import type { StudyEvent } from "@/types/domain";
import { cn } from "@/utils/cn";
import { titleCase } from "@/utils/format";
import { BranchPlans } from "./BranchPlans";
import { EventCard } from "./PublicEvents";
import { BranchCard, CoverArt, Eyebrow, initials, PageHero, SectionHeading } from "./site-ui";

function usePublicBranches(search = "") {
  return useQuery({
    queryKey: ["public-branches", search],
    queryFn: () => api.get<Paginated<PublicBranch>>("/public/branches/", { search, page_size: 50 }, false),
  });
}

function useUpcomingEvents(branch?: string, size = 6) {
  return useQuery({
    queryKey: ["public-events", "upcoming", branch ?? "all", size],
    queryFn: () => api.get<Paginated<StudyEvent>>("/public/events/", { branch, page_size: size }, false),
  });
}

// ── home ─────────────────────────────────────────────────────────────────
const FEATURES = [
  { icon: Grid3x3, title: "Pick your exact seat", text: "A live floor plan shows which seats are free right now: standard, premium or a private cubicle.", wide: true },
  { icon: Box, title: "Explore rooms in 3D", text: "Walk around the study hall before you book." },
  { icon: CalendarCheck, title: "Hourly to monthly", text: "Book an hour, a day pass, a week or a month, or repeat weekly." },
  { icon: Sparkles, title: "Memberships", text: "Flexible hours or your own reserved seat, with pause when you travel.", wide: true },
  { icon: Ticket, title: "Study events", text: "Workshops, mock exams and group sessions with seat choice, from one place.", wide: true },
  { icon: QrCode, title: "QR check-in", text: "Your pass lives in your account. Show it at the desk and you're in." },
];

const STEPS = [
  { icon: Search, title: "Find a center", text: "Browse centers, opening hours and facilities." },
  { icon: MousePointerClick, title: "Choose your seat", text: "Pick a time and a free seat on the live floor plan." },
  { icon: CreditCard, title: "Pay securely", text: "Pay online or at the desk and get an invoice." },
  { icon: QrCode, title: "Check in with QR", text: "Show your pass at reception. That's it." },
];

/** Seats in the hero illustration that keep changing state, so the map feels live. */
const LIVE_SEATS = [3, 9, 17];

/** Illustration of the live seat map (decorative: not real availability). */
function HeroSeatMap() {
  const states = ["free", "taken", "free", "free", "held", "free", "taken", "free", "free", "free", "taken", "free", "selected", "free", "free", "taken", "free", "free", "free", "held", "free", "taken", "free", "free"];
  const fill: Record<string, string> = {
    free: "hsl(var(--seat-available))", taken: "hsl(var(--seat-occupied))", held: "hsl(var(--seat-held))", selected: "hsl(var(--primary))",
  };
  const tile: Record<string, { fill: string; stroke: string; dash?: string }> = {
    free: { fill: "#F0FDF4", stroke: "hsl(var(--seat-available))" },
    taken: { fill: "#FEF2F2", stroke: "#FCA5A5" },
    held: { fill: "#FFFBEB", stroke: "hsl(var(--seat-held))", dash: "3 2" },
    selected: { fill: "hsl(var(--primary))", stroke: "hsl(var(--primary))" },
  };
  return (
    <div className="relative" aria-hidden="true">
      <div className="absolute -inset-6 -z-10 rounded-[2rem] bg-primary/10 blur-2xl" />
      <div className="animate-float-slow rounded-3xl border bg-card/90 p-5 shadow-2xl shadow-primary/10 backdrop-blur">
        <div className="mb-4 flex items-center justify-between">
          <div>
            <div className="text-sm font-semibold">Reading Hall · Floor 1</div>
            <div className="text-xs text-muted-foreground">Today, 10:00 – 12:00</div>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700">
            <span className="relative flex h-1.5 w-1.5"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" /><span className="relative h-1.5 w-1.5 rounded-full bg-emerald-500" /></span> Live
          </span>
        </div>
        <svg viewBox="0 0 320 200" className="w-full">
          <rect x="1" y="1" width="318" height="198" rx="14" fill="hsl(var(--muted))" stroke="hsl(var(--border))" />
          <rect x="230" y="12" width="78" height="10" rx="3" fill="hsl(var(--muted-foreground) / 0.25)" />
          {states.map((s, i) => {
            const x = 22 + (i % 6) * 48;
            const y = 40 + Math.floor(i / 6) * 38;
            return (
              <g key={i} className="animate-pop" style={{ animationDelay: `${350 + i * 35}ms`, transformBox: "fill-box", transformOrigin: "center" }}>
                <rect x={x} y={y} width="34" height="7" rx="2" fill="hsl(var(--muted-foreground) / 0.35)" />
                {s === "selected" ? <rect x={x} y={y + 6} width="34" height="26" rx="7" fill="none" stroke="hsl(var(--primary) / 0.35)" strokeWidth="3" className="animate-pulse" /> : null}
                <rect x={x + 3} y={y + 9} width="28" height="20" rx="5" fill={tile[s].fill} stroke={tile[s].stroke} strokeWidth="1.5" strokeDasharray={tile[s].dash}
                  className={LIVE_SEATS.includes(i) ? "animate-seat-cycle" : undefined} style={LIVE_SEATS.includes(i) ? { animationDelay: `${LIVE_SEATS.indexOf(i) * -2.3}s` } : undefined} />
              </g>
            );
          })}
        </svg>
        <div className="mt-4 flex flex-wrap gap-3 text-xs text-muted-foreground">
          {[["Free", "free"], ["Your seat", "selected"], ["Being booked", "held"], ["Booked", "taken"]].map(([label, key]) => (
            <span key={key} className="flex items-center gap-1.5"><span className="h-3 w-3 rounded-[3px] border-[1.5px]" style={{ background: tile[key].fill, borderColor: fill[key], borderStyle: tile[key].dash ? "dashed" : "solid" }} />{label}</span>
          ))}
        </div>
      </div>
      <div className="absolute -bottom-12 left-6 hidden animate-float rounded-2xl border bg-card px-4 py-3 shadow-xl [animation-delay:-3s] sm:block">
        <div className="flex items-center gap-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10 text-primary"><QrCode className="h-5 w-5" /></span>
          <div className="text-xs"><div className="font-semibold">Your pass is ready</div><div className="text-muted-foreground">Show it at reception</div></div>
        </div>
      </div>
    </div>
  );
}

function HeroSearch() {
  const navigate = useNavigate();
  const [q, setQ] = React.useState("");
  return (
    <form
      onSubmit={(e) => { e.preventDefault(); navigate(q.trim() ? `/centers?q=${encodeURIComponent(q.trim())}` : "/centers"); }}
      className="flex w-full max-w-xl items-center gap-2 rounded-2xl border bg-card p-2 shadow-lg shadow-primary/5"
      role="search"
    >
      <Search className="ml-2 h-5 w-5 shrink-0 text-muted-foreground" />
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by city or center name" aria-label="Search study centers"
        className="h-10 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground" />
      <Button type="submit" className="h-10 rounded-xl px-5">Search</Button>
    </form>
  );
}

function Stat({ value, label }: { value: number; label: string }) {
  return (
    <div>
      <div className="text-2xl font-bold tabular-nums"><CountUp value={value} /></div>
      <div className="text-xs text-muted-foreground">{label}</div>
    </div>
  );
}

export function HomePage() {
  const branches = usePublicBranches();
  const events = useUpcomingEvents(undefined, 3);
  const brand = useBranding();
  const orgSite = useSite((s) => s.site?.mode === "organization");
  const status = useAuth((s) => s.status);
  const list = branches.data?.results ?? [];
  const cities = new Set(list.map((b) => b.city).filter(Boolean)).size;
  const stats = [
    { value: branches.data?.count ?? 0, label: orgSite ? "study centers" : "study centers listed" },
    { value: cities, label: cities === 1 ? "city" : "cities" },
    { value: events.data?.count ?? 0, label: "upcoming events" },
  ].filter((s) => s.value > 0);

  return (
    <>
      {/* Hero */}
      <section className="relative overflow-hidden border-b">
        <div className="bg-hero-glow absolute inset-0 -z-10" />
        <div className="bg-dots absolute inset-0 -z-10 [mask-image:linear-gradient(to_bottom,black,transparent)]" />
        <div aria-hidden="true" className="pointer-events-none absolute -z-10 h-72 w-72 animate-blob rounded-full bg-primary/20 blur-3xl" style={{ top: "8%", right: "8%" }} />
        <div aria-hidden="true" className="pointer-events-none absolute -z-10 h-64 w-64 animate-blob rounded-full bg-violet-400/20 blur-3xl [animation-delay:-6s]" style={{ bottom: "-4%", left: "2%" }} />
        <div aria-hidden="true" className="pointer-events-none absolute -z-10 h-56 w-56 animate-blob rounded-full bg-sky-300/25 blur-3xl [animation-delay:-12s]" style={{ top: "40%", left: "45%" }} />
        <div className="container grid items-center gap-12 py-16 sm:py-20 lg:grid-cols-[1.1fr_1fr] lg:py-24">
          <div className="stagger-in space-y-7">
            <Eyebrow><Sparkles className="h-3.5 w-3.5" />{orgSite ? brand.name : "Seat booking for study centers"}</Eyebrow>
            <h1 className="text-balance text-4xl font-extrabold leading-[1.08] tracking-display sm:text-5xl lg:text-6xl">
              {brand.hero_title || "Find a quiet seat. Book it in seconds."}
            </h1>
            <p className="max-w-xl text-lg text-muted-foreground">
              {brand.hero_subtitle || (orgSite
                ? "Choose your seat on the floor plan and reserve it for an hour or a month."
                : "Browse study centers near you, choose a seat on the floor plan and reserve it for an hour or a month.")}
            </p>
            <HeroSearch />
            <div className="flex flex-wrap items-center gap-3">
              <Button size="lg" className="rounded-full px-6" asChild><Link to="/centers">{orgSite ? "See our centers" : "Browse study centers"} <ArrowRight /></Link></Button>
              {status !== "authenticated" ? <Button size="lg" variant="ghost" className="rounded-full" asChild><Link to="/register">Create an account</Link></Button> : null}
            </div>
            {stats.length ? <div className="flex gap-10 border-t pt-6">{stats.map((s) => <Stat key={s.label} {...s} />)}</div> : null}
          </div>
          <div className="mx-auto w-full max-w-lg animate-fade-up pb-8 [animation-delay:250ms] lg:max-w-none"><HeroSeatMap /></div>
        </div>
      </section>

      {/* How it works */}
      <section className="container py-20">
        <SectionHeading eyebrow="How it works" title="From search to seat in four steps" />
        <ol data-reveal-stagger className="grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
          {STEPS.map((s, i) => (
            <li key={s.title} className="lift group relative rounded-2xl border bg-card p-6 shadow-sm">
              <span className="absolute right-5 top-5 text-4xl font-semibold text-muted-foreground/15">{i + 1}</span>
              <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-primary/10 text-primary transition-transform duration-300 group-hover:rotate-6 group-hover:scale-110"><s.icon className="h-5 w-5" /></span>
              <h3 className="mt-4 font-semibold">{s.title}</h3>
              <p className="mt-1 text-sm text-muted-foreground">{s.text}</p>
            </li>
          ))}
        </ol>
      </section>

      {/* Features */}
      <section className="border-y bg-muted/30">
        <div className="container py-20">
          <SectionHeading eyebrow="Why book here" title="Everything you need to study, in one place" text="Built for students who want a reliable seat, and for centers that want a full room." />
          <div data-reveal-stagger className="grid gap-4 md:grid-cols-3">
            {FEATURES.map((f) => (
              <div key={f.title} className={cn("lift group relative overflow-hidden rounded-2xl border bg-card p-6 shadow-sm", f.wide && "md:col-span-2")}>
                <span className="pointer-events-none absolute -right-10 -top-10 h-32 w-32 rounded-full bg-primary/10 opacity-0 blur-2xl transition-opacity duration-500 group-hover:opacity-100" aria-hidden="true" />
                <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-sm shadow-primary/30 transition-transform duration-300 group-hover:-rotate-6 group-hover:scale-110"><f.icon className="h-5 w-5" /></span>
                <h3 className="mt-4 text-lg font-semibold">{f.title}</h3>
                <p className="mt-1 max-w-md text-sm text-muted-foreground">{f.text}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Centers */}
      <section className="container py-20">
        <SectionHeading eyebrow={orgSite ? "Our centers" : "Study centers"} title={orgSite ? "Visit one of our centers" : "Popular places to study"}
          action={<Button variant="outline" className="rounded-full" asChild><Link to="/centers">View all <ArrowRight /></Link></Button>} />
        <BranchGrid data={list.slice(0, 6)} loading={branches.isLoading} />
      </section>

      {/* Events */}
      {events.data?.results.length ? (
        <section className="container pb-20">
          <SectionHeading eyebrow="Coming up" title="Workshops, mock exams and sessions"
            action={<Button variant="outline" className="rounded-full" asChild><Link to="/events">All events <ArrowRight /></Link></Button>} />
          <div data-reveal-stagger className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{events.data.results.map((e) => <EventCard key={e.id} e={e} />)}</div>
        </section>
      ) : null}

      {/* Mobile sticky action bar (Stitch mobile home) */}
      <div className="fixed inset-x-0 bottom-0 z-30 border-t bg-card/95 p-3 shadow-tier3 backdrop-blur animate-in slide-in-from-bottom duration-500 md:hidden">
        <Button className="h-12 w-full text-base" asChild><Link to="/centers">Book a seat <ArrowRight /></Link></Button>
      </div>

      {/* CTA */}
      <section className="container pb-20">
        <div data-reveal className="relative overflow-hidden rounded-3xl bg-[linear-gradient(120deg,hsl(var(--primary)),#4f46e5,hsl(var(--primary)),#0369a1)] bg-[length:300%_300%] px-6 py-14 text-primary-foreground shadow-xl shadow-primary/20 animate-gradient-x sm:px-12">
          <div className="absolute inset-0 opacity-20 [background-image:radial-gradient(white_1px,transparent_1px)] [background-size:18px_18px]" />
          <div className="relative flex flex-col items-start justify-between gap-6 lg:flex-row lg:items-center">
            <div className="max-w-xl space-y-2">
              <h2 className="text-balance text-3xl font-semibold tracking-tight">Your next study session starts here</h2>
              <p className="text-primary-foreground/80">Book a seat in under a minute. No queues, no surprises at the door.</p>
            </div>
            <div className="flex flex-wrap gap-3">
              <Button size="lg" variant="secondary" className="rounded-full px-6" asChild><Link to="/centers">Book a seat <ArrowRight /></Link></Button>
              {status !== "authenticated" ? <Button size="lg" variant="ghost" className="rounded-full text-primary-foreground hover:bg-white/10 hover:text-primary-foreground" asChild><Link to="/register">Create a free account</Link></Button> : null}
            </div>
          </div>
        </div>
      </section>
    </>
  );
}

function BranchGrid({ data, loading }: { data?: PublicBranch[]; loading: boolean }) {
  if (loading) return <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-72 rounded-2xl" />)}</div>;
  if (!data?.length) return <div className="rounded-2xl border bg-card"><EmptyState title="No study centers listed yet" description="Centers appear here once they are published." /></div>;
  return <div data-reveal-stagger className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">{data.map((b) => <BranchCard key={b.id} b={b} />)}</div>;
}

// ── centers ──────────────────────────────────────────────────────────────
export function CentersPage() {
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = React.useState(params.get("q") ?? "");
  const [debounced, setDebounced] = React.useState(search);
  const [city, setCity] = React.useState("");
  React.useEffect(() => {
    const t = setTimeout(() => {
      setDebounced(search);
      setParams(search ? { q: search } : {}, { replace: true });
    }, 300);
    return () => clearTimeout(t);
  }, [search, setParams]);
  const branches = usePublicBranches(debounced);
  const all = branches.data?.results ?? [];
  const cities = Array.from(new Set(all.map((b) => b.city).filter(Boolean))).sort();
  const shown = city ? all.filter((b) => b.city === city) : all;
  return (
    <>
      <PageHero eyebrow="Study centers" title="Find your place to focus" text="Search by name or city, then pick a seat on the live floor plan.">
        <div className="flex w-full max-w-xl items-center gap-2 rounded-2xl border bg-card p-2 shadow-lg shadow-primary/5">
          <Search className="ml-2 h-5 w-5 shrink-0 text-muted-foreground" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="City or center…" aria-label="Search"
            className="h-10 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground" />
        </div>
      </PageHero>
      <div className="container py-10">
        <div className="mb-6 flex flex-wrap items-center gap-2">
          {cities.length > 1 ? (
            <>
              <button onClick={() => setCity("")} className={cn("h-9 rounded-full border bg-card px-4 text-sm text-muted-foreground transition-colors hover:border-slate-300", !city && "border-[1.5px] border-primary bg-primary/10 font-semibold text-primary")}>All cities</button>
              {cities.map((c) => (
                <button key={c} onClick={() => setCity(c === city ? "" : c)} className={cn("h-9 rounded-full border bg-card px-4 text-sm text-muted-foreground transition-colors hover:border-slate-300", city === c && "border-[1.5px] border-primary bg-primary/10 font-semibold text-primary")}>{c}</button>
              ))}
            </>
          ) : null}
          <span className="ml-auto text-sm text-muted-foreground">{branches.isLoading ? "Loading…" : `${shown.length} center${shown.length === 1 ? "" : "s"}`}</span>
        </div>
        <BranchGrid data={shown} loading={branches.isLoading} />
      </div>
    </>
  );
}

// ── branch detail ────────────────────────────────────────────────────────
const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const ROOM_ICON: Record<string, typeof DoorOpen> = { group_study: Users, conference: Users, exam_hall: Ticket, classroom: Building2 };

/** Weekday (0 = Monday) and "HH:MM" right now in the center's timezone. */
function nowIn(tz: string): { weekday: number; time: string } {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date()).map((p) => [p.type, p.value]));
  return { weekday: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(parts.weekday), time: `${parts.hour}:${parts.minute}` };
}

function openState(hours: OperatingHours[] | undefined, tz: string): { open: boolean; label: string } | null {
  if (!hours?.length) return null;
  const { weekday, time } = nowIn(tz);
  const today = hours.find((h) => h.weekday === weekday);
  if (!today || today.is_closed || !today.opens_at || !today.closes_at) return { open: false, label: "Closed today" };
  const opens = today.opens_at.slice(0, 5);
  const closes = today.closes_at.slice(0, 5);
  if (time < opens) return { open: false, label: `Opens at ${opens}` };
  if (time >= closes) return { open: false, label: "Closed now" };
  return { open: true, label: `Open now · until ${closes}` };
}

function RoomCard({ r, branchId }: { r: PublicRoom; branchId: string }) {
  const Icon = ROOM_ICON[r.category] ?? DoorOpen;
  return (
    <article className="flex flex-col rounded-2xl border bg-card p-5 shadow-sm transition-shadow hover:shadow-md">
      <div className="flex items-start gap-3">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary"><Icon className="h-5 w-5" /></span>
        <div className="min-w-0">
          <h3 className="font-semibold leading-tight">{r.name}</h3>
          <p className="text-sm text-muted-foreground">Room {r.number} · {titleCase(r.category)}</p>
        </div>
      </div>
      <div className="mt-4 flex flex-wrap gap-2 text-xs">
        <span className="rounded-full bg-muted px-2.5 py-1">{r.seat_count} seats</span>
        <span className="rounded-full bg-muted px-2.5 py-1">{Number(r.length)} × {Number(r.width)} {r.unit}</span>
        {r.facilities.slice(0, 2).map((f) => <span key={f.id} className="rounded-full bg-muted px-2.5 py-1">{f.name}</span>)}
      </div>
      <div className="mt-5">
        {r.has_seat_map ? (
          <Button className="w-full rounded-xl" asChild><Link to={`/centers/${branchId}/rooms/${r.id}`}>Book a seat <ArrowRight /></Link></Button>
        ) : (
          <p className="rounded-xl bg-muted/60 px-3 py-2 text-xs text-muted-foreground">Seat map not published yet. Contact the center to book.</p>
        )}
      </div>
    </article>
  );
}

export function BranchDetailPage() {
  const { id } = useParams();
  const { data: b, isLoading, error } = useQuery({
    queryKey: ["public-branch", id],
    queryFn: () => api.get<PublicBranch>(`/public/branches/${id}/`, undefined, false),
    enabled: !!id,
  });
  if (isLoading) return <div className="container space-y-6 py-10"><Skeleton className="h-56 rounded-3xl" /><Skeleton className="h-64 rounded-2xl" /></div>;
  if (error || !b) return <div className="container py-16"><div className="rounded-2xl border bg-card"><EmptyState title="Study center not found" description="It may have been unpublished." /></div></div>;
  const address = [b.address_line1, b.address_line2, b.city, b.state, b.postal_code].filter(Boolean).join(", ");
  const state = openState(b.operating_hours, b.timezone);
  const today = nowIn(b.timezone).weekday;
  const roomCount = b.floors?.reduce((n, f) => n + f.rooms.length, 0) ?? 0;
  const seatCount = b.floors?.reduce((n, f) => n + f.rooms.reduce((m, r) => m + r.seat_count, 0), 0) ?? 0;

  return (
    <div className="pb-16">
      <div className="container pt-6">
        <Link to="/centers" className="text-sm text-muted-foreground hover:text-foreground">← All study centers</Link>
      </div>
      <div className="container mt-4">
        <CoverArt name={b.name} className="rounded-3xl px-6 py-10 text-white shadow-xl shadow-primary/10 sm:px-10 sm:py-14">
          <div className="relative flex flex-col gap-5 sm:flex-row sm:items-end">
            <span className="flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl bg-white text-xl font-bold text-primary shadow-lg">{initials(b.name)}</span>
            <div className="min-w-0 flex-1 space-y-2">
              <h1 className="text-balance text-3xl font-semibold tracking-tight sm:text-4xl">{b.name}</h1>
              <p className="flex items-start gap-1.5 text-white/85"><MapPin className="mt-0.5 h-4 w-4 shrink-0" />{address || "Address not specified"}</p>
            </div>
            {state ? (
              <span className={cn("inline-flex w-fit items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-medium backdrop-blur", state.open ? "bg-emerald-500/90" : "bg-black/30")}>
                <Clock className="h-4 w-4" />{state.label}
              </span>
            ) : null}
          </div>
        </CoverArt>
      </div>

      <div className="container mt-8 grid gap-8 lg:grid-cols-[1fr_340px]">
        <div className="min-w-0 space-y-10">
          {b.description || b.facilities.length ? (
            <section className="space-y-4">
              {b.description ? <p className="max-w-3xl text-lg leading-relaxed text-muted-foreground">{b.description}</p> : null}
              {b.facilities.length ? (
                <div className="flex flex-wrap gap-2">
                  {b.facilities.map((f) => <span key={f.id} className="inline-flex items-center gap-1.5 rounded-full border bg-card px-3 py-1 text-sm"><CheckCircle2 className="h-3.5 w-3.5 text-primary" />{f.name}</span>)}
                </div>
              ) : null}
            </section>
          ) : null}
          {b.organization_site_url ? (
            <p className="rounded-2xl border border-primary/20 bg-primary/5 px-4 py-3 text-sm">
              {b.organization_name} has its own booking site: <a className="font-medium text-primary hover:underline" href={`${b.organization_site_url}/centers/${b.id}`}>book this center there</a>.
            </p>
          ) : null}

          <section className="space-y-5">
            <div className="flex items-end justify-between">
              <h2 className="text-2xl font-bold tracking-headline">Study spaces</h2>
              {roomCount ? <span className="text-sm text-muted-foreground">{roomCount} room{roomCount === 1 ? "" : "s"} · {seatCount} seats</span> : null}
            </div>
            {!b.floors?.length || !roomCount ? <div className="rounded-2xl border bg-card"><EmptyState title="No rooms published yet" /></div> : null}
            {b.floors?.filter((f) => f.rooms.length).map((f) => (
              <div key={f.id} className="space-y-3">
                <h3 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">{f.name}</h3>
                <div data-reveal-stagger className="grid gap-4 sm:grid-cols-2">{f.rooms.map((r) => <RoomCard key={r.id} r={r} branchId={b.id} />)}</div>
              </div>
            ))}
          </section>
          <BranchPlans branchId={b.id} timezone={b.timezone} />
          <BranchEvents branchId={b.id} />
        </div>

        <aside className="space-y-4 lg:sticky lg:top-24 lg:h-fit">
          <div className="rounded-2xl border bg-card p-5 shadow-sm">
            <h2 className="mb-3 flex items-center gap-2 font-semibold"><Clock className="h-4 w-4 text-primary" /> Opening hours</h2>
            {b.operating_hours?.length ? (
              <ul className="space-y-1 text-sm">
                {b.operating_hours.map((h) => (
                  <li key={h.weekday} className={cn("flex justify-between rounded-lg px-2 py-1", h.weekday === today && "bg-primary/10 font-medium text-primary")}>
                    <span>{DAYS[h.weekday]}</span>
                    <span className={h.weekday === today ? "" : "text-muted-foreground"}>{h.is_closed ? "Closed" : `${h.opens_at?.slice(0, 5)} – ${h.closes_at?.slice(0, 5)}`}</span>
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-muted-foreground">Hours not published.</p>}
            <p className="mt-3 text-xs text-muted-foreground">Times in {b.timezone}</p>
          </div>
          {b.phone || b.email ? (
            <div className="space-y-2 rounded-2xl border bg-card p-5 text-sm shadow-sm">
              <h2 className="font-semibold">Contact</h2>
              {b.phone ? <a href={`tel:${b.phone}`} className="flex items-center gap-2 text-muted-foreground hover:text-foreground"><Phone className="h-4 w-4" />{b.phone}</a> : null}
              {b.email ? <a href={`mailto:${b.email}`} className="flex items-center gap-2 text-muted-foreground hover:text-foreground"><Mail className="h-4 w-4" />{b.email}</a> : null}
            </div>
          ) : null}
        </aside>
      </div>
    </div>
  );
}

function BranchEvents({ branchId }: { branchId: string }) {
  const q = useUpcomingEvents(branchId, 6);
  if (!q.data?.results.length) return null;
  return (
    <section className="space-y-4">
      <h2 className="flex items-center gap-2 text-2xl font-bold tracking-headline"><CalendarDays className="h-5 w-5 text-primary" /> Upcoming events</h2>
      <div data-reveal-stagger className="grid gap-4 sm:grid-cols-2">{q.data.results.map((e) => <EventCard key={e.id} e={e} />)}</div>
    </section>
  );
}

// ── about / not found ────────────────────────────────────────────────────
export function AboutPage() {
  const brand = useBranding();
  const orgSite = useSite((s) => s.site?.mode === "organization");
  return (
    <>
      <PageHero eyebrow="About" title={orgSite ? `About ${brand.name}` : "Built for focused study"}
        text={orgSite
          ? brand.tagline || "Quiet, comfortable study spaces you can book online, by the hour or by the month."
          : "Smart Study Center is a booking and management platform for libraries, reading rooms and study centers."} />
      <section data-reveal-stagger className="container grid gap-6 py-16 md:grid-cols-3">
        {[
          { icon: Grid3x3, title: "For students", text: "Find a center, choose a seat on the floor plan and book it online, from an hour to a month." },
          { icon: Building2, title: "For centers", text: "Manage branches, floor plans, seats, memberships and events in one place, with live occupancy." },
          { icon: QrCode, title: "At the door", text: "Every booking comes with a QR pass for quick, contact-free check-in." },
        ].map((c) => (
          <div key={c.title} className="lift rounded-2xl border bg-card p-6 shadow-sm">
            <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-primary/10 text-primary"><c.icon className="h-5 w-5" /></span>
            <h2 className="mt-4 text-lg font-semibold">{c.title}</h2>
            <p className="mt-1 text-sm text-muted-foreground">{c.text}</p>
          </div>
        ))}
      </section>
    </>
  );
}

export function NotFoundPage() {
  return (
    <div className="container flex flex-col items-center py-24 text-center">
      <span className="text-gradient-animate animate-float text-8xl font-extrabold tracking-display">404</span>
      <h1 className="mt-2 text-3xl font-semibold">Page not found</h1>
      <p className="mt-2 text-muted-foreground">The page you're looking for doesn't exist.</p>
      <Button className="mt-6 rounded-full px-6" asChild><Link to="/">Go home</Link></Button>
    </div>
  );
}
