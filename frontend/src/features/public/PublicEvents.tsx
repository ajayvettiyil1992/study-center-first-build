import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CalendarDays, Loader2, MapPin, Ticket, Users } from "lucide-react";
import * as React from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { EmptyState, SearchInput } from "@/components/data-table";
import { StatusBadge } from "@/components/page";
import { SeatLegend, SeatMap } from "@/components/seat-map";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import type { LayoutDocument } from "@/editor/types";
import { useCheckout } from "@/features/checkout/useCheckout";
import { api, ApiError } from "@/services/api";
import { useAuth } from "@/stores/auth";
import type { Paginated } from "@/types/api";
import type { EventRegistration, StudyEvent } from "@/types/domain";
import { formatMoney, formatRange } from "@/utils/format";
import { DateTile, PageHero } from "./site-ui";

export function EventsPage() {
  const [search, setSearch] = React.useState("");
  const q = useQuery({ queryKey: ["public-events", search], queryFn: () => api.get<Paginated<StudyEvent>>("/public/events/", { search, page_size: 50 }, false) });
  return (
    <>
      <PageHero eyebrow="Events" title="Learn, practise and study together" text="Workshops, mock exams and group study sessions. Register and pick your seat in a few clicks.">
        <div className="w-full max-w-md"><SearchInput value={search} onChange={setSearch} placeholder="Search events…" /></div>
      </PageHero>
      <div className="container py-10">
        {q.isLoading ? <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-56 rounded-2xl" />)}</div> : !q.data?.results.length ? (
          <div className="rounded-2xl border bg-card"><EmptyState title="No upcoming events" description="Check back soon." /></div>
        ) : (
          <div data-reveal-stagger className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {q.data.results.map((e) => <EventCard key={e.id} e={e} />)}
          </div>
        )}
      </div>
    </>
  );
}

export function EventCard({ e }: { e: StudyEvent }) {
  const left = Math.max(0, e.capacity_effective - e.registered);
  const pct = e.capacity_effective ? Math.min(100, Math.round((e.registered / e.capacity_effective) * 100)) : 0;
  return (
    <Link to={`/events/${e.id}`} className="group block h-full min-w-0 rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <article className="flex h-full flex-col gap-4 rounded-2xl border bg-card p-5 shadow-tier1 transition-[transform,box-shadow] duration-200 group-hover:-translate-y-0.5 group-hover:shadow-tier2">
        <div className="flex items-start gap-4">
          <DateTile iso={e.starts_at} />
          <div className="min-w-0 space-y-1">
            {e.category_name ? <span className="inline-block rounded-full px-2 py-0.5 text-[11px] font-medium text-white" style={{ background: e.category_color ?? "#6366f1" }}>{e.category_name}</span> : null}
            <h3 className="font-semibold leading-snug group-hover:text-primary">{e.title}</h3>
          </div>
        </div>
        <div className="space-y-1.5 text-sm text-muted-foreground">
          <div className="flex items-center gap-1.5"><CalendarDays className="h-3.5 w-3.5 shrink-0" />{formatRange(e.starts_at, e.ends_at)}</div>
          <div className="flex min-w-0 items-center gap-1.5"><MapPin className="h-3.5 w-3.5 shrink-0" /><span className="min-w-0 truncate">{e.branch_name} · room {e.room_label}</span></div>
        </div>
        <div className="mt-auto space-y-2">
          <div className="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true"><div className="h-full rounded-full bg-primary" style={{ width: `${pct}%` }} /></div>
          <div className="flex items-center justify-between text-sm">
            <span className="font-semibold">{Number(e.total_price) ? formatMoney(e.total_price, e.currency) : "Free"}</span>
            <span className={left ? "text-muted-foreground" : "font-medium text-destructive"}>{left ? `${left} places left` : "Full"}</span>
          </div>
        </div>
      </article>
    </Link>
  );
}

export function EventDetailPage() {
  const { id = "" } = useParams();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const status = useAuth((s) => s.status);
  const ev = useQuery({ queryKey: ["public-event", id], queryFn: () => api.get<StudyEvent>(`/public/events/${id}/`, undefined, false) });
  const seating = useQuery({
    queryKey: ["public-event-seating", id],
    queryFn: () => api.get<{ document: LayoutDocument | null; taken: string[]; seat_selection: string; source_label: string }>(`/public/events/${id}/seating/`, undefined, false),
    enabled: !!ev.data && ev.data.seat_selection !== "none",
  });
  const mine = useQuery({
    queryKey: ["my-registrations", "event", id],
    queryFn: () => api.get<Paginated<EventRegistration>>("/my/event-registrations/", { event: id }),
    enabled: status === "authenticated",
  });
  const [seat, setSeat] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const { pay, dialog } = useCheckout();

  if (ev.isLoading) return <div className="container py-10"><Skeleton className="h-80" /></div>;
  const e = ev.data;
  if (!e) return <div className="container py-10"><Card><EmptyState title="Event not found" /></Card></div>;
  const active = mine.data?.results.find((r) => r.status === "confirmed" || r.status === "pending_payment");
  const left = Math.max(0, e.capacity_effective - e.registered);
  const now = new Date();
  const open = e.status === "published" && (!e.registration_opens_at || new Date(e.registration_opens_at) <= now) && new Date(e.registration_closes_at ?? e.starts_at) > now;
  const taken = new Set(seating.data?.taken ?? []);

  const register = async () => {
    if (status !== "authenticated") {
      navigate("/login", { state: { from: location.pathname } });
      return;
    }
    setBusy(true);
    try {
      const r = await api.post<EventRegistration>("/my/event-registrations/", { event: e.id, ...(seat ? { seat } : {}) });
      if (r.status === "pending_payment") {
        const p = await pay("event_registration", r.id);
        if (p?.status === "captured") toast.success("You're registered!");
        else toast.info("Your place is held for a few minutes. Finish paying from My events.");
      } else toast.success(`You're registered${r.seat_number ? ` · seat ${r.seat_number}` : ""}`);
      navigate("/account/events");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.summary : "Registration failed");
      qc.invalidateQueries({ queryKey: ["public-event-seating", id] });
      qc.invalidateQueries({ queryKey: ["public-event", id] });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="container space-y-6 py-10">
      <Link to="/events" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" /> All events</Link>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_320px]">
        <div className="space-y-4">
          <div>
            {e.category_name ? <span className="rounded px-1.5 py-0.5 text-xs font-medium text-white" style={{ background: e.category_color ?? "#6366f1" }}>{e.category_name}</span> : null}
            <h1 className="mt-2 text-3xl font-semibold">{e.title}</h1>
            <p className="mt-1 flex items-center gap-1 text-muted-foreground"><CalendarDays className="h-4 w-4" />{formatRange(e.starts_at, e.ends_at)}</p>
            <p className="flex items-center gap-1 text-muted-foreground"><MapPin className="h-4 w-4" />{e.branch_name} · room {e.room_label}</p>
          </div>
          {e.description ? <p className="whitespace-pre-line">{e.description}</p> : null}
          {e.seat_selection === "choose" && seating.data?.document ? (
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-base">Choose your seat</CardTitle><CardDescription>{seat ? `Selected: ${seating.data.document.objects.find((o) => o.id === seat)?.seatNumber}` : "Tap a free seat, or leave it to us."}</CardDescription></CardHeader>
              <CardContent className="space-y-2">
                <div className="h-[45vh] min-h-[280px] rounded-2xl border bg-slate-50 p-2">
                  <SeatMap doc={seating.data.document} stateOf={(oid) => (oid === seat ? "selected" : taken.has(oid) ? "taken" : "available")} onToggle={open && !active ? (oid) => setSeat((s) => (s === oid ? null : oid)) : undefined} />
                </div>
                <SeatLegend states={["available", "selected", "occupied"]} />
              </CardContent>
            </Card>
          ) : null}
        </div>
        <Card className="h-fit">
          <CardContent className="space-y-3 p-5">
            <div className="flex items-center justify-between"><span className="text-2xl font-medium">{Number(e.total_price) ? formatMoney(e.total_price, e.currency) : "Free"}</span><StatusBadge status={e.status} /></div>
            <div className="flex items-center gap-1 text-sm text-muted-foreground"><Users className="h-4 w-4" />{e.registered} registered · {left} places left</div>
            {e.seat_selection === "auto" ? <Badge variant="secondary">Seat assigned automatically</Badge> : null}
            {active ? (
              <div className="rounded-md bg-emerald-50 p-3 text-sm text-emerald-800">You're registered ({active.reference}){active.seat_number ? `, seat ${active.seat_number}` : ""}. <Link className="underline" to="/account/events">Manage</Link></div>
            ) : (
              <Button className="w-full" size="lg" disabled={!open || !left || busy} onClick={register} data-testid="register-button">
                {busy ? <Loader2 className="animate-spin" /> : <Ticket />} {!open ? "Registration closed" : !left ? "Full" : status === "authenticated" ? "Register" : "Sign in to register"}
              </Button>
            )}
          </CardContent>
        </Card>
      </div>
      {dialog}
    </div>
  );
}
