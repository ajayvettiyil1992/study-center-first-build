import { useQuery } from "@tanstack/react-query";
import { Armchair, ArrowRight, Box, Car, Building2, CalendarCheck, CalendarDays, CheckCircle2, Clock, DoorOpen, Grid3x3, Mail, MapPin, Phone, QrCode, Search, SquareParking, Ticket, Users } from "lucide-react";
import * as React from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { EmptyState } from "@/components/data-table";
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
import { useBusiness } from "./business";
import { HeroCarousel } from "./HeroCarousel";
import { HeroHall } from "./HeroHall";
import { Hairline } from "@/components/hairline/Hairline";
import { HairlineBackdrop } from "@/components/hairline/HairlineBackdrop";
import { STEP_ART, usePlayOnce } from "./StepArt";
import { BranchCard, CoverArt, initials, PageHero, SectionHeading } from "./site-ui";
import { FROM_ACCOUNT, useInAccount, useVenueBase } from "./venue-base";
import { AccountHeading } from "@/layouts/AccountLayout";
import { supportsWebGL } from "@/three/LazyRoom3D";
import { RoomCard3D } from "./RoomCard3D";

const SPACES_VIEW_KEY = "venue-spaces-view";

/** Rooms show as 3D cards by default where the device can draw them; a visitor's own choice is remembered. */
function useSpacesView(): ["list" | "3d", (v: "list" | "3d") => void] {
  const [view, setView] = React.useState<"list" | "3d">(() => {
    try {
      const saved = localStorage.getItem(SPACES_VIEW_KEY);
      if (saved === "list" || saved === "3d") return saved;
    } catch { /* storage blocked: fall through */ }
    return supportsWebGL() ? "3d" : "list";
  });
  const choose = (v: "list" | "3d") => {
    setView(v);
    try { localStorage.setItem(SPACES_VIEW_KEY, v); } catch { /* ignore */ }
  };
  return [view, choose];
}

/** Signed-in visitors send their token: a venue open to a list of people shows only to them. */
const useViewer = () => useAuth((s) => s.user?.id ?? "anonymous");

function usePublicBranches(search = "") {
  const viewer = useViewer();
  return useQuery({
    queryKey: ["public-branches", search, viewer],
    queryFn: () => api.get<Paginated<PublicBranch>>("/public/branches/", { search, page_size: 50 }),
  });
}

function useUpcomingEvents(branch?: string, size = 6) {
  return useQuery({
    queryKey: ["public-events", "upcoming", branch ?? "all", size],
    queryFn: () => api.get<Paginated<StudyEvent>>("/public/events/", { branch, page_size: size }, false),
  });
}

// ── home ─────────────────────────────────────────────────────────────────
/** What can be booked. Each entry is a real part of the product. */
const OFFER = [
  { icon: Grid3x3, title: "The exact spot", text: "A desk, a parking bay, an office or a banquet table, each on the venue's own floor plan." },
  { icon: CalendarCheck, title: "An hour to a month", text: "Book a single hour, a day pass, a week or a month, or repeat the same spot every week." },
  { icon: Users, title: "Memberships", text: "Flexible hours or a reserved spot of your own, with a pause when you travel." },
  { icon: Ticket, title: "Events", text: "Workshops, screenings and parties, with a seat chosen when you register." },
  { icon: Box, title: "A look before you go", text: "Walk around a room in 3D to see the light, the neighbours and the way to the door." },
  { icon: QrCode, title: "Check-in by QR", text: "Your pass is in your account. Show it at the entrance and take your spot." },
];

/** The booking flow, in order. */
const STEPS = [
  { title: "Find a center", text: "Search by city or name and compare opening hours and facilities." },
  { title: "Pick a time and a spot", text: "The floor plan shows which spots are free for the hours you want." },
  { title: "Pay online or on arrival", text: "Every payment comes with an invoice in your account." },
  { title: "Show your pass", text: "Scan the QR code at reception and sit down." },
];

function HeroSearch() {
  const navigate = useNavigate();
  const [q, setQ] = React.useState("");
  return (
    <form
      onSubmit={(e) => { e.preventDefault(); navigate(q.trim() ? `/centers?q=${encodeURIComponent(q.trim())}` : "/centers"); }}
      className="flex w-full max-w-lg items-center gap-2 rounded-2xl border bg-card p-2 shadow-tier1"
      role="search"
    >
      <Search className="ml-2 h-5 w-5 shrink-0 text-muted-foreground" />
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="City or venue name" aria-label="Search venues"
        className="h-10 min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-muted-foreground" />
      <Button type="submit" className="h-10 rounded-xl px-5">Search</Button>
    </form>
  );
}

export function HomePage() {
  const branches = usePublicBranches();
  const events = useUpcomingEvents(undefined, 3);
  const brand = useBranding();
  const orgSite = useSite((s) => s.site?.mode === "organization");
  const status = useAuth((s) => s.status);
  const list = branches.data?.results ?? [];
  const stepsRef = usePlayOnce<HTMLOListElement>();
  const biz = useBusiness();

  return (
    <>
      {/* Hero: the floor plan is the page's one bold element */}
      <section className="relative isolate overflow-hidden border-b">
        <HairlineBackdrop figure="comb" className="-bottom-60 -left-40 w-[44rem]" />
        <div className="container pointer-events-none relative grid grid-cols-1 items-center gap-10 py-12 sm:py-16 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)] lg:gap-14 lg:py-20 [&>*]:pointer-events-auto">
          <div className="max-w-xl animate-fade-up">
            <h1 className="text-balance text-[2.75rem] font-medium leading-[1.02] tracking-[-0.045em] sm:text-6xl xl:text-[4.25rem]">
              {brand.hero_title || biz.headline}
            </h1>
            <p className="mt-6 max-w-md text-lg leading-relaxed text-muted-foreground">
              {brand.hero_subtitle || (orgSite ? biz.subtitle.org : biz.subtitle.platform)}
            </p>
            <div className="mt-8"><HeroSearch /></div>
            {status !== "authenticated" ? (
              <p className="mt-5 text-sm text-muted-foreground">
                New here? <Link to="/register" className="font-medium text-foreground underline decoration-foreground/30 underline-offset-4 hover:decoration-foreground">Create an account</Link> to keep your passes in one place.
              </p>
            ) : null}
          </div>
          <div className="animate-fade-up [animation-delay:150ms]">{orgSite ? <HeroHall /> : <HeroCarousel />}</div>
        </div>
      </section>

      {/* The booking flow: a real sequence, so it is numbered */}
      <section className="container py-20">
        <SectionHeading title="How booking works" />
        <ol ref={stepsRef} className="grid grid-cols-1 gap-y-12 sm:grid-cols-2 sm:gap-x-6 lg:grid-cols-4">
          {STEPS.map((s, i) => {
            const Art = STEP_ART[i];
            return (
              <li key={s.title} style={{ "--d": `${i * 150}ms` } as React.CSSProperties}>
                <div className="mb-6 overflow-hidden rounded-2xl border border-black/[0.05] bg-card px-4 py-3 shadow-tier1"><Art /></div>
                <div className="relative border-t border-foreground/15 pr-6 pt-6">
                  <span aria-hidden="true" className={cn("absolute left-0 top-0 h-2 w-2 -translate-y-1/2 rounded-full", i === 0 ? "bg-primary" : "bg-foreground/40")} />
                  <span className="font-mono text-sm text-muted-foreground">{i + 1}</span>
                  <h3 className="mt-2 text-lg font-medium tracking-[-0.01em]">{s.title}</h3>
                  <p className="mt-1.5 max-w-[30ch] text-[15px] leading-relaxed text-muted-foreground">{s.text}</p>
                </div>
              </li>
            );
          })}
        </ol>
      </section>

      {/* What can be booked: a ruled list, not a wall of cards */}
      <section className="border-y bg-card/50">
        <div className="container grid grid-cols-1 gap-10 py-20 lg:grid-cols-12">
          <div className="lg:col-span-4">
            <h2 className="text-balance text-3xl font-medium tracking-[-0.035em] sm:text-[2.6rem] sm:leading-[1.1]">Seats, passes and events in one account</h2>
            <p className="mt-4 max-w-sm text-muted-foreground">For people who want a spot they can count on, and for venues that want every one of them used.</p>
          </div>
          <dl className="grid grid-cols-1 gap-x-10 sm:grid-cols-2 lg:col-span-8">
            {OFFER.map((f) => (
              <div key={f.title} className="border-t py-6">
                <dt className="flex items-center gap-2.5 font-medium"><f.icon className="h-[18px] w-[18px] text-muted-foreground" />{f.title}</dt>
                <dd className="mt-2 max-w-[42ch] text-[15px] leading-relaxed text-muted-foreground">{f.text}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      {/* Centers */}
      <section className="container py-20">
        <SectionHeading title={orgSite ? "Our venues" : "Venues on the platform"}
          action={<Button variant="outline" className="rounded-full" asChild><Link to="/centers">View all centers</Link></Button>} />
        <BranchGrid data={list.slice(0, 6)} loading={branches.isLoading} />
      </section>

      {/* Events */}
      {events.data?.results.length ? (
        <section className="relative isolate overflow-hidden">
          <HairlineBackdrop figure="tiers" className="-right-48 top-8 w-[42rem]" />
          <div className="container pointer-events-none relative pb-20 [&>*]:pointer-events-auto">
            <SectionHeading title="Workshops, screenings and parties"
              action={<Button variant="outline" className="rounded-full" asChild><Link to="/events">View all events</Link></Button>} />
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">{events.data.results.map((e) => <EventCard key={e.id} e={e} />)}</div>
          </div>
        </section>
      ) : null}

      {/* For venue owners: list as an individual or register an organisation (platform site only) */}
      {!orgSite ? (
        <section className="container pb-20">
          <div className="grid grid-cols-1 gap-6 rounded-3xl border bg-card p-8 shadow-tier1 sm:p-10 lg:grid-cols-12 lg:items-center" data-testid="host-cta">
            <div className="lg:col-span-8">
              <h2 className="text-balance text-2xl font-medium tracking-[-0.03em] sm:text-3xl">Run a study centre or hall?</h2>
              <p className="mt-3 max-w-2xl text-muted-foreground">
                List your spaces as a private individual on this marketplace, or register your organisation to get your own subdomain, booking site and payment account. Organisation requests are reviewed by our team.
              </p>
            </div>
            <div className="flex flex-wrap gap-3 lg:col-span-4 lg:justify-end">
              <Button size="lg" className="rounded-full" asChild><Link to="/account/organisation"><Building2 /> Register your organisation</Link></Button>
              {status !== "authenticated" ? <Button size="lg" variant="outline" className="rounded-full" asChild><Link to="/register">Create an account</Link></Button> : null}
            </div>
          </div>
        </section>
      ) : null}

      {/* Closing line, set large on the paper */}
      <section className="relative isolate overflow-hidden">
        <HairlineBackdrop figure="blinds" className="-bottom-56 -left-28 w-[38rem]" />
        <div className="container pointer-events-none relative pb-28">
        <div className="grid grid-cols-1 items-center gap-10 border-t border-foreground/15 pt-14 lg:grid-cols-12 [&>*]:pointer-events-auto">
          <div className="lg:col-span-5">
            <h2 className="max-w-xl text-balance text-4xl font-medium leading-[1.05] tracking-[-0.04em] sm:text-[3.5rem]">{biz.closing.title}</h2>
            <Button size="lg" className="mt-8 rounded-full px-7" asChild><Link to="/centers">Browse venues</Link></Button>
          </div>
          {/* A second line drawing for the kind of business (business.ts): desks, a honeycomb, a lecture hall or a party hall */}
          <Hairline source={biz.closing.figure} showReadout={false} className="hairline-paper mx-auto w-full max-w-xl lg:col-span-7" />
        </div>
        </div>
      </section>

      {/* Mobile action bar */}
      <div className="fixed inset-x-0 bottom-0 z-30 border-t bg-card/95 p-3 shadow-tier3 backdrop-blur md:hidden">
        <Button className="h-12 w-full text-base" asChild><Link to="/centers">Browse venues</Link></Button>
      </div>
    </>
  );
}

function BranchGrid({ data, loading }: { data?: PublicBranch[]; loading: boolean }) {
  if (loading) return <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-72 rounded-2xl" />)}</div>;
  if (!data?.length) return <div className="rounded-2xl border bg-card"><EmptyState title="No venues listed yet" description="Venues appear here once they are published." /></div>;
  return <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">{data.map((b) => <BranchCard key={b.id} b={b} />)}</div>;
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
  const inAccount = useInAccount();
  const searchBox = (
    <div className="flex w-full max-w-xl items-center gap-2 rounded-2xl border bg-card p-2 shadow-tier1">
      <Search className="ml-2 h-5 w-5 shrink-0 text-muted-foreground" />
      <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name or city" aria-label="Search venues"
        className="h-10 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground" />
    </div>
  );
  return (
    <>
      {inAccount ? (
        <div className="space-y-4">
          <AccountHeading title="New booking" description="Pick a venue, then your seat, desk or spot on its floor plan." />
          {searchBox}
        </div>
      ) : (
        <PageHero eyebrow="Venues" title="Find a place and the exact spot in it" text="Search by name or city, then pick a seat, a desk or a bay on the live floor plan.">
          {searchBox}
        </PageHero>
      )}
      <div className={inAccount ? "py-6" : "container py-10"}>
        <div className="mb-6 flex flex-wrap items-center gap-2">
          {cities.length > 1 ? (
            <>
              <button onClick={() => setCity("")} className={cn("h-9 rounded-full border bg-card px-4 text-sm text-muted-foreground transition-colors hover:border-slate-300", !city && "border-[1.5px] border-primary bg-primary/10 font-semibold text-primary")}>All cities</button>
              {cities.map((c) => (
                <button key={c} onClick={() => setCity(c === city ? "" : c)} className={cn("h-9 rounded-full border bg-card px-4 text-sm text-muted-foreground transition-colors hover:border-slate-300", city === c && "border-[1.5px] border-primary bg-primary/10 font-semibold text-primary")}>{c}</button>
              ))}
            </>
          ) : null}
          <span className="ml-auto text-sm text-muted-foreground">{branches.isLoading ? "Loading…" : `${shown.length} venue${shown.length === 1 ? "" : "s"}`}</span>
        </div>
        <BranchGrid data={shown} loading={branches.isLoading} />
      </div>
    </>
  );
}

// ── branch detail ────────────────────────────────────────────────────────
const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const ROOM_ICON: Record<string, typeof DoorOpen> = { group_study: Users, conference: Users, exam_hall: Ticket, classroom: Building2, parking: SquareParking };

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

function RoomCard({ r, branchId, floor }: { r: PublicRoom; branchId: string; floor?: string }) {
  const inAccount = useInAccount();
  const Icon = ROOM_ICON[r.category] ?? DoorOpen;
  const parking = r.category === "parking";
  return (
    <article className="flex flex-col rounded-2xl border bg-card p-5 shadow-sm transition-shadow hover:shadow-md">
      <div className="flex items-start gap-3">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary"><Icon className="h-5 w-5" /></span>
        <div className="min-w-0">
          <h3 className="font-semibold leading-tight">{r.name}</h3>
          <p className="text-sm text-muted-foreground">{floor ? `${floor} · ` : ""}{parking ? "Area" : "Room"} {r.number} · {parking ? "Parking" : titleCase(r.category)}</p>
        </div>
      </div>
      <div className="mt-4 flex flex-wrap gap-2 text-xs">
        <span className="rounded-full bg-muted px-2.5 py-1">{r.seat_count} {parking ? "bays" : "seats"}</span>
        <span className="rounded-full bg-muted px-2.5 py-1">{Number(r.length)} × {Number(r.width)} {r.unit}</span>
        {r.facilities.slice(0, 2).map((f) => <span key={f.id} className="rounded-full bg-muted px-2.5 py-1">{f.name}</span>)}
      </div>
      <div className="mt-5">
        {r.has_seat_map ? (
          <Button className="w-full rounded-xl" asChild><Link to={`/centers/${branchId}/rooms/${r.id}`} state={inAccount ? FROM_ACCOUNT : undefined}>{parking ? "Book a bay" : "Book a seat"} <ArrowRight /></Link></Button>
        ) : (
          <p className="rounded-xl bg-muted/60 px-3 py-2 text-xs text-muted-foreground">{parking ? "Parking plan" : "Seat map"} not published yet. Contact the center to book.</p>
        )}
      </div>
    </article>
  );
}

export function BranchDetailPage() {
  const { id } = useParams();
  const base = useVenueBase();
  const inAccount = useInAccount();
  // inside the account area the page sits in the account layout's column, which already has the page's edges
  const wrap = inAccount ? "" : "container";
  const viewer = useViewer();
  const [view, setView] = useSpacesView();
  const [kind, setKind] = React.useState<"all" | "seats" | "parking">("all");
  const { data: b, isLoading, error } = useQuery({
    queryKey: ["public-branch", id, viewer],
    queryFn: () => api.get<PublicBranch>(`/public/branches/${id}/`),
    enabled: !!id,
  });
  if (isLoading) return <div className={cn(wrap, "space-y-6 py-10")}><Skeleton className="h-56 rounded-3xl" /><Skeleton className="h-64 rounded-2xl" /></div>;
  if (error || !b) return <div className={cn(wrap, "py-16")}><div className="rounded-2xl border bg-card"><EmptyState title="Venue not found" description="It may have been unpublished." /></div></div>;
  const address = [b.address_line1, b.address_line2, b.city, b.state, b.postal_code].filter(Boolean).join(", ");
  const state = openState(b.operating_hours, b.timezone);
  const today = nowIn(b.timezone).weekday;
  const roomCount = b.floors?.reduce((n, f) => n + f.rooms.length, 0) ?? 0;
  const floorsWithRooms = b.floors?.filter((f) => f.rooms.length).length ?? 0;
  const rooms = b.floors?.flatMap((f) => f.rooms) ?? [];
  const seatCount = rooms.filter((r) => r.category !== "parking").reduce((m, r) => m + r.seat_count, 0);
  const bayCount = rooms.filter((r) => r.category === "parking").reduce((m, r) => m + r.seat_count, 0);
  const parkingRooms = rooms.filter((r) => r.category === "parking").length;
  const seatRooms = rooms.length - parkingRooms;
  // The filter is offered only when the venue has both kinds; otherwise everything shows.
  const mixed = parkingRooms > 0 && seatRooms > 0;
  const shown = (r: { category: string }) => !mixed || kind === "all" || (kind === "parking") === (r.category === "parking");

  return (
    <div className="pb-16">
      <div className={cn(wrap, !inAccount && "pt-6")}>
        <Link to={base} className="text-sm text-muted-foreground hover:text-foreground">← All venues</Link>
      </div>
      <div className={cn(wrap, "mt-4")}>
        <CoverArt name={b.name} className="rounded-3xl px-6 py-10 text-white shadow-tier2 sm:px-10 sm:py-14">
          <div className="relative flex flex-col gap-5 sm:flex-row sm:items-end">
            <span className="flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl bg-white text-xl font-medium text-primary shadow-lg">{initials(b.name)}</span>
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

      <div className={cn(wrap, "mt-8 grid grid-cols-1 gap-8", inAccount ? "xl:grid-cols-[1fr_300px]" : "lg:grid-cols-[1fr_340px]")}>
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
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 className="text-2xl font-medium tracking-[-0.02em]">Spaces</h2>
                {roomCount ? <span className="text-sm text-muted-foreground">{[`${roomCount} space${roomCount === 1 ? "" : "s"}`, seatCount ? `${seatCount} seats` : "", bayCount ? `${bayCount} parking bays` : ""].filter(Boolean).join(" · ")}</span> : null}
              </div>
              {roomCount ? (
                <div className="flex gap-1 rounded-full border bg-card p-1 shadow-tier1" role="group" aria-label="Show spaces as">
                  <Button size="sm" variant={view === "3d" ? "ghost" : "default"} className="h-8 rounded-full px-3" onClick={() => setView("list")} aria-pressed={view !== "3d"}><Grid3x3 /> List</Button>
                  <Button size="sm" variant={view === "3d" ? "default" : "ghost"} className="h-8 rounded-full px-3" onClick={() => setView("3d")} aria-pressed={view === "3d"}><Box /> 3D view</Button>
                </div>
              ) : null}
            </div>
            {mixed ? (
              <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Show">
                {([["all", "All", rooms.length], ["seats", "Seats", seatRooms], ["parking", "Parking", parkingRooms]] as const).map(([k, label, n]) => (
                  <button key={k} type="button" role="radio" aria-checked={kind === k} onClick={() => setKind(k)}
                    className={cn("inline-flex h-9 items-center gap-2 rounded-full border px-4 text-sm font-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-primary",
                      kind === k ? "border-foreground bg-foreground text-background" : "bg-card text-muted-foreground hover:border-foreground/30 hover:text-foreground")}>
                    {k === "seats" ? <Armchair className="h-4 w-4" /> : k === "parking" ? <Car className="h-4 w-4" /> : null}
                    {label}
                    <span className={cn("tabular-nums text-xs", kind === k ? "text-background/70" : "text-muted-foreground/80")}>{n}</span>
                  </button>
                ))}
              </div>
            ) : null}
            {!b.floors?.length || !roomCount ? <div className="rounded-2xl border bg-card"><EmptyState title="No rooms published yet" /></div> : null}
            {/* One grid for every space; the floor is named on each card when there is more than one. */}
            {roomCount ? (
              <div data-reveal-stagger className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                {b.floors?.flatMap((f) => f.rooms.filter(shown).map((r) => {
                  const floor = floorsWithRooms > 1 ? f.name : undefined;
                  return view === "3d"
                    ? <RoomCard3D key={r.id} r={r} branchId={b.id} floor={floor} />
                    : <RoomCard key={r.id} r={r} branchId={b.id} floor={floor} />;
                }))}
              </div>
            ) : null}
          </section>
          <BranchPlans branchId={b.id} timezone={b.timezone} />
          <BranchEvents branchId={b.id} />
        </div>

        <aside className={cn("space-y-4", inAccount ? "xl:sticky xl:top-24 xl:h-fit" : "lg:sticky lg:top-24 lg:h-fit")}>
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
      <h2 className="flex items-center gap-2 text-2xl font-medium tracking-[-0.02em]"><CalendarDays className="h-5 w-5 text-primary" /> Upcoming events</h2>
      <div data-reveal-stagger className="grid grid-cols-1 gap-4 sm:grid-cols-2">{q.data.results.map((e) => <EventCard key={e.id} e={e} />)}</div>
    </section>
  );
}

// ── about / not found ────────────────────────────────────────────────────
export function AboutPage() {
  const brand = useBranding();
  const orgSite = useSite((s) => s.site?.mode === "organization");
  return (
    <>
      <PageHero eyebrow="About" title={orgSite ? `About ${brand.name}` : "Every seat and spot, bookable"}
        text={orgSite
          ? brand.tagline || "Seats, desks, parking and halls you can book online, by the hour or by the month."
          : "Seats and Spots is a booking and management platform for anything with a floor plan: study halls, coworking desks, parking, offices and party halls."} />
      <section data-reveal-stagger className="container grid grid-cols-1 gap-6 py-16 md:grid-cols-3">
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
      <span className="num-display text-[9rem] text-primary">404</span>
      <h1 className="mt-2 text-3xl font-semibold">Page not found</h1>
      <p className="mt-2 text-muted-foreground">The page you're looking for doesn't exist.</p>
      <Button className="mt-6 rounded-full px-6" asChild><Link to="/">Go home</Link></Button>
    </div>
  );
}
