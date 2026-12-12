import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Armchair, BellRing, Building2, CalendarCheck, CalendarDays, CheckCheck, Clock, CreditCard, Download, MapPin, Pause, Play, PlusCircle, QrCode, RefreshCw, Ticket, UserSquare2, Wallet, XCircle } from "lucide-react";
import * as React from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { EmptyState } from "@/components/data-table";
import { DateChip, SectionTitle, StatCard, StatusBadge } from "@/components/page";
import { PassQR } from "@/components/pass-qr";
import { CountUp } from "@/components/motion";
import { Tabs } from "@/components/tabs";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useCheckout } from "@/features/checkout/useCheckout";
import { AccountHeading } from "@/layouts/AccountLayout";
import { api, ApiError, downloadFile } from "@/services/api";
import { useAuth } from "@/stores/auth";
import { useSite } from "@/stores/site";
import type { Paginated } from "@/types/api";
import type { AppNotification, Booking, EventRegistration, Membership, Pass, Payment } from "@/types/domain";
import { cn } from "@/utils/cn";
import { formatDate, formatDateTime, formatMoney, formatRange, formatTime, titleCase } from "@/utils/format";
import { BookingRow, useCountdown } from "./MyBookings";

function useAct() {
  const qc = useQueryClient();
  const [busy, setBusy] = React.useState(false);
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      toast.success(ok);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.summary : "Something went wrong");
    } finally {
      setBusy(false);
      for (const k of ["my-memberships", "my-registrations", "my-payments", "my-passes", "my-bookings", "my-notifications"]) qc.invalidateQueries({ queryKey: [k] });
    }
  };
  return { busy, run };
}

function daysLeft(iso: string) {
  return Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000));
}

/** Progress ring (0–100). */
function Ring({ value, label }: { value: number; label: string }) {
  const r = 18;
  const c = 2 * Math.PI * r;
  const [on, setOn] = React.useState(false);
  React.useEffect(() => { const t = setTimeout(() => setOn(true), 150); return () => clearTimeout(t); }, []);
  return (
    <svg viewBox="0 0 44 44" className="h-12 w-12 -rotate-90" role="img" aria-label={label}>
      <circle cx="22" cy="22" r={r} fill="none" className="stroke-muted" strokeWidth="5" />
      <circle cx="22" cy="22" r={r} fill="none" className="stroke-primary transition-[stroke-dashoffset] duration-1000 ease-out" strokeWidth="5" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={on ? c * (1 - Math.min(100, Math.max(0, value)) / 100) : c} />
      <text x="22" y="22" transform="rotate(90 22 22)" textAnchor="middle" dominantBaseline="central" className="fill-foreground text-[10px] font-semibold">{Math.round(value)}%</text>
    </svg>
  );
}

function PassDialog({ pass, onClose }: { pass: Pass | null; onClose: () => void }) {
  return (
    <Dialog open={!!pass} onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="sm" className="text-center">
        {pass ? (
          <>
            <DialogHeader className="items-center">
              <DialogTitle>{pass.title}</DialogTitle>
              <DialogDescription>{pass.branch.name} · {pass.seat}</DialogDescription>
            </DialogHeader>
            <div className="flex justify-center"><PassQR token={pass.token} size={260} /></div>
            <p className="font-mono text-sm font-medium">{pass.reference}</p>
            {pass.problem ? <p className="text-xs text-amber-700">{pass.problem}</p> : <p className="text-xs text-muted-foreground">Show this code at the reception scanner.</p>}
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

// ── dashboard ────────────────────────────────────────────────────────────
/** Points individual accounts at the organisation page; hidden once the user belongs to an organisation. */
function OrganisationNudge() {
  const type = useAuth((s) => s.user?.account_type);
  const site = useSite((s) => s.site?.mode === "organization");
  if (site || type !== "individual") return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-3xl border bg-card px-5 py-4 text-sm shadow-tier1" data-testid="org-nudge">
      <span className="flex items-center gap-2"><Building2 className="h-4 w-4 text-primary" /> You have an individual account. List your own spaces, or register or join an organisation.</span>
      <Button size="sm" variant="outline" asChild><Link to="/account/organisation">Organisation options</Link></Button>
    </div>
  );
}

export function AccountDashboardPage() {
  const passes = useQuery({ queryKey: ["my-passes"], queryFn: () => api.get<Pass[]>("/attendance/my-passes/") });
  const bookings = useQuery({ queryKey: ["my-bookings", "upcoming"], queryFn: () => api.get<Paginated<Booking>>("/my/bookings/", { when: "upcoming", page_size: 5, ordering: "starts_at" }) });
  const memberships = useQuery({ queryKey: ["my-memberships"], queryFn: () => api.get<Paginated<Membership>>("/my/memberships/", { page_size: 50 }) });
  const regs = useQuery({ queryKey: ["my-registrations"], queryFn: () => api.get<Paginated<EventRegistration>>("/my/event-registrations/", { page_size: 50 }) });
  const payments = useQuery({ queryKey: ["my-payments"], queryFn: () => api.get<Paginated<Payment>>("/my/payments/", { page_size: 100 }) });
  const [shown, setShown] = React.useState<Pass | null>(null);

  const upcoming = bookings.data?.results ?? [];
  const pending = upcoming.filter((b) => b.status === "pending_payment");
  const hero = passes.data?.[0];
  const activeMembership = memberships.data?.results.find((m) => m.status === "active" || m.status === "paused");
  const events = (regs.data?.results ?? []).filter((r) => r.status === "confirmed" && new Date(r.event_ends_at) > new Date()).slice(0, 2);
  const spent = (payments.data?.results ?? []).filter((p) => p.status === "captured").reduce((s, p) => s + Number(p.amount), 0);
  const msPct = activeMembership
    ? (100 * (Date.now() - new Date(activeMembership.starts_at).getTime())) / Math.max(1, new Date(activeMembership.ends_at).getTime() - new Date(activeMembership.starts_at).getTime())
    : 0;

  return (
    <div className="space-y-8">
      <AccountHeading
        title="Dashboard"
        description="Your passes, bookings and memberships in one place"
        action={<Button size="lg" asChild><Link to="/account/book"><PlusCircle /> Book a seat</Link></Button>}
      />

      {pending.length ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-3xl border border-amber-200 bg-amber-50 px-5 py-4 text-sm text-amber-900">
          <span className="flex items-center gap-2"><Clock className="h-4 w-4" /> {pending.length} booking{pending.length > 1 ? "s are" : " is"} waiting for payment. Seats are only held for a short time.</span>
          <Button size="sm" asChild><Link to={`/account/bookings/${pending[0].id}`}>Complete payment</Link></Button>
        </div>
      ) : null}

      <OrganisationNudge />

      {/* Today's pass */}
      {passes.isLoading ? <Skeleton className="h-56 rounded-3xl" /> : hero ? (
        <Card className="grid grid-cols-1 gap-6 p-6 sm:p-8 md:grid-cols-[1fr_auto] md:items-center">
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 text-sm font-medium text-emerald-700"><span className="flex h-1.5 w-1.5"><span className="h-1.5 w-1.5 rounded-full bg-current" /></span> Confirmed pass</span>
              <span className="text-sm text-muted-foreground">{hero.branch.name}</span>
            </div>
            <h2 className="text-2xl font-medium tracking-headline">{hero.seat} · {hero.title}</h2>
            <p className="text-lg font-semibold text-primary">{formatRange(hero.starts_at, hero.ends_at)}</p>
            <p className="inline-flex items-center gap-2 rounded-full bg-muted px-4 py-2 text-sm text-muted-foreground">
              <Clock className="h-4 w-4 text-primary" />
              {hero.window_start ? `Check-in opens ${formatTime(hero.window_start)}` : "Show this pass at reception to check in"}
            </p>
            {hero.problem ? <p className="text-sm text-amber-700">{hero.problem}</p> : null}
          </div>
          <button onClick={() => setShown(hero)} className="lift flex items-center gap-5 rounded-3xl border bg-primary/5 p-5 text-left hover:bg-primary/10" aria-label="Show QR code for check-in">
            <span className="relative overflow-hidden rounded-3xl bg-white p-3 shadow-tier1">
              <PassQR token={hero.token} size={96} />
            </span>
            <span className="space-y-1">
              <span className="block text-xs text-muted-foreground">Verification code</span>
              <span className="block font-mono text-lg font-medium">{hero.reference}</span>
              <span className="block text-sm text-muted-foreground">Tap to enlarge</span>
            </span>
          </button>
        </Card>
      ) : (
        <Card className="flex flex-col items-center gap-3 p-10 text-center">
          <span className="rounded-full bg-muted p-4 text-muted-foreground"><QrCode className="h-7 w-7" /></span>
          <h2 className="text-lg font-medium">No active pass right now</h2>
          <p className="max-w-md text-sm text-muted-foreground">Book a seat, buy a membership or register for an event and your QR check-in pass shows up here.</p>
          <Button asChild><Link to="/account/book">Browse venues</Link></Button>
        </Card>
      )}

      {/* Stats */}
      <div className="stagger-in grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Upcoming" icon={CalendarCheck} loading={bookings.isLoading} value={<><CountUp value={bookings.data?.count ?? 0} /> active</>}
          sub={upcoming[0] ? `Next: ${formatDateTime(upcoming[0].starts_at, upcoming[0].branch_timezone)}` : "Nothing booked yet"} to="/account/bookings" />
        <StatCard label="Membership" icon={UserSquare2} loading={memberships.isLoading} to="/account/memberships"
          value={<span className="text-xl">{activeMembership ? activeMembership.plan_detail.name : "None"}</span>}
          sub={activeMembership ? `${daysLeft(activeMembership.ends_at)} days remaining` : "Save with a monthly pass"}>
          {activeMembership ? <div className="-mt-12 flex justify-end"><Ring value={msPct} label="Membership period used" /></div> : null}
        </StatCard>
        <StatCard label="Events" icon={Ticket} loading={regs.isLoading} to="/account/events"
          value={(regs.data?.results ?? []).filter((r) => r.status === "confirmed").length} sub="Registered events" />
        <StatCard label="Total spent" icon={Wallet} loading={payments.isLoading} to="/account/payments" value={<CountUp value={spent} format={(n) => formatMoney(n)} />} sub="Paid online and on arrival" />
      </div>

      {/* Upcoming bookings */}
      <section>
        <SectionTitle title="Upcoming bookings" action={<Link to="/account/bookings">View all</Link>} />
        {bookings.isLoading ? <Skeleton className="h-24 rounded-3xl" /> : !upcoming.length ? (
          <Card><EmptyState title="No upcoming bookings" description="Pick a venue and reserve your exact spot." action={<Button asChild><Link to="/account/book">Find a seat</Link></Button>} /></Card>
        ) : (
          <div className="stagger-in space-y-3">{upcoming.map((b) => <BookingRow key={b.id} b={b} />)}</div>
        )}
      </section>

      {/* Events */}
      <section>
        <SectionTitle title="Registered events" action={<Link to="/events">Explore events</Link>} />
        {!events.length ? (
          <Card className="p-6 text-sm text-muted-foreground">You have no upcoming events. <Link to="/events" className="font-semibold text-primary hover:underline">See what's on</Link></Card>
        ) : (
          <div data-reveal-stagger className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {events.map((r) => (
              <Card key={r.id} className="lift flex flex-col p-6">
                <div className="flex items-center justify-between gap-2 text-sm text-muted-foreground"><span className="rounded-full bg-primary/10 px-3 py-1 font-medium text-primary">{r.branch_name}</span><span>Room {r.room_label}</span></div>
                <Link to={`/events/${r.event}`} className="mt-4 text-lg font-medium leading-snug tracking-headline hover:text-primary">{r.event_title}</Link>
                <div className="mt-auto flex items-center justify-between border-t pt-4 text-sm">
                  <span className="flex items-center gap-2"><CalendarDays className="h-4 w-4 text-primary" />{formatDateTime(r.event_starts_at)}</span>
                  <span className="rounded-full bg-emerald-50 px-3 py-1 font-semibold text-emerald-700">{r.seat_number ? `Seat ${r.seat_number}` : "Registered"}</span>
                </div>
              </Card>
            ))}
          </div>
        )}
      </section>

      {passes.data && passes.data.length > 1 ? (
        <section>
          <SectionTitle title="All check-in passes" />
          <div data-reveal-stagger className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {passes.data.map((p) => (
              <button key={`${p.kind}-${p.id}`} onClick={() => setShown(p)} className="lift flex items-center gap-4 rounded-3xl border bg-card p-4 text-left shadow-tier1">
                <span className="rounded-2xl bg-primary/10 p-3 text-primary"><QrCode className="h-5 w-5" /></span>
                <span className="min-w-0">
                  <span className="block truncate font-semibold">{p.title}</span>
                  <span className="block truncate text-sm text-muted-foreground">{titleCase(p.kind)} · {p.seat}</span>
                </span>
              </button>
            ))}
          </div>
        </section>
      ) : null}
      <PassDialog pass={shown} onClose={() => setShown(null)} />
    </div>
  );
}

// ── memberships ──────────────────────────────────────────────────────────
export function MyMembershipsPage() {
  const q = useQuery({ queryKey: ["my-memberships"], queryFn: () => api.get<Paginated<Membership>>("/my/memberships/", { page_size: 50 }) });
  const all = q.data?.results ?? [];
  const current = all.filter((m) => ["active", "paused", "pending_payment"].includes(m.status));
  const past = all.filter((m) => !["active", "paused", "pending_payment"].includes(m.status));
  return (
    <div>
      <AccountHeading title="Memberships" description="Your passes, usage and renewals." action={<Button variant="outline" asChild><Link to="/account/book">Browse plans</Link></Button>} />
      {q.isLoading ? <Skeleton className="h-56 rounded-3xl" /> : !all.length ? (
        <Card><EmptyState title="No memberships yet" description="Memberships are offered on each venue's page and save you money on regular bookings." action={<Button asChild><Link to="/account/book">Browse venues</Link></Button>} /></Card>
      ) : (
        <div className="space-y-8">
          {current.length ? <div className="stagger-in space-y-4">{current.map((m) => <MembershipCard key={m.id} m={m} />)}</div> : null}
          {past.length ? (
            <section>
              <SectionTitle title="Membership history" />
              <Card className="divide-y">
                {past.map((m) => (
                  <div key={m.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 text-sm">
                    <div><div className="font-semibold">{m.plan_detail.name}</div><div className="text-muted-foreground">{m.branch_name} · {formatDate(m.starts_at)} – {formatDate(m.ends_at)} · {m.reference}</div></div>
                    <div className="flex items-center gap-3"><span className="font-semibold">{formatMoney(m.total, m.currency)}</span><StatusBadge status={m.status} /></div>
                  </div>
                ))}
              </Card>
            </section>
          ) : null}
        </div>
      )}
    </div>
  );
}

function MembershipCard({ m }: { m: Membership }) {
  const { busy, run } = useAct();
  const { pay, dialog } = useCheckout();
  const countdown = useCountdown(m.status === "pending_payment" ? m.hold_expires_at : null);
  const plan = m.plan_detail;
  const total = Math.max(1, new Date(m.ends_at).getTime() - new Date(m.starts_at).getTime());
  const pct = Math.min(100, Math.max(0, (100 * (Date.now() - new Date(m.starts_at).getTime())) / total));
  const hoursPct = m.usage?.hours_quota ? Math.min(100, (100 * m.usage.hours_used) / m.usage.hours_quota) : null;
  return (
    <Card className="overflow-hidden">
      <div className="grid grid-cols-1 gap-6 p-6 sm:p-7 md:grid-cols-[1fr_auto]">
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={m.status} />
            <span className="text-sm text-muted-foreground">{m.branch_name} · {m.reference}</span>
          </div>
          <div>
            <h2 className="text-2xl font-medium tracking-headline">{plan.name}</h2>
            <p className="mt-1 text-sm text-muted-foreground">{formatDate(m.starts_at)} – {formatDate(m.ends_at)}{m.status === "active" ? ` · ${daysLeft(m.ends_at)} days remaining` : ""}</p>
          </div>
          <div className="flex flex-wrap gap-2 text-sm">
            <span className="inline-flex items-center gap-2 rounded-full bg-muted px-3 py-1.5"><Armchair className="h-4 w-4 text-primary" />{plan.seat_mode === "assigned" ? `Reserved seat ${m.seat_number} · room ${m.seat_room}` : "Any free seat, no extra charge"}</span>
            {m.usage?.daily_hours_limit ? <span className="inline-flex items-center gap-2 rounded-full bg-muted px-3 py-1.5"><Clock className="h-4 w-4 text-primary" />Up to {m.usage.daily_hours_limit} h a day</span> : null}
          </div>
          {m.status === "active" || m.status === "paused" ? (
            <div className="space-y-3">
              <Meter label="Period used" value={pct} />
              {hoursPct !== null ? <Meter label={`${m.usage!.hours_used} of ${m.usage!.hours_quota} hours used`} value={hoursPct} /> : null}
            </div>
          ) : null}
        </div>
        <div className="flex flex-col items-start gap-2 md:items-end">
          <span className="text-2xl font-medium tabular-nums">{formatMoney(m.total, m.currency)}</span>
          {m.status === "pending_payment" && countdown && countdown !== "expired" ? <span className="text-sm text-amber-700">Held for {countdown}</span> : null}
        </div>
      </div>
      <div className="flex flex-wrap gap-2 border-t bg-muted/30 px-6 py-4 sm:px-7">
        {m.status === "pending_payment" && countdown !== "expired" ? (
          <Button size="sm" disabled={busy} onClick={() => run(async () => { const p = await pay("membership", m.id); if (p?.status !== "captured") throw new ApiError(400, "x", "Payment not completed"); }, "Membership active")}>
            <CreditCard /> Pay {formatMoney(m.total, m.currency)}
          </Button>
        ) : null}
        {m.status === "pending_payment" ? <Button size="sm" variant="outline" disabled={busy} onClick={() => run(() => api.post(`/my/memberships/${m.id}/cancel/`, {}), "Cancelled")}><XCircle /> Cancel</Button> : null}
        {m.status === "active" && plan.max_pause_days > m.paused_days_used ? <Button size="sm" variant="outline" disabled={busy} onClick={() => run(() => api.post(`/my/memberships/${m.id}/pause/`, {}), "Paused")}><Pause /> Pause ({plan.max_pause_days - m.paused_days_used} days left)</Button> : null}
        {m.status === "paused" ? <Button size="sm" disabled={busy} onClick={() => run(() => api.post(`/my/memberships/${m.id}/resume/`, {}), "Resumed: paused days were added")}><Play /> Resume</Button> : null}
        {["active", "paused", "expired"].includes(m.status) ? (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => run(async () => {
            const next = await api.post<Membership>(`/my/memberships/${m.id}/renew/`, {});
            if (next.status === "pending_payment") await pay("membership", next.id);
          }, "Renewal created")}><RefreshCw /> Renew</Button>
        ) : null}
      </div>
      {dialog}
    </Card>
  );
}

function Meter({ label, value }: { label: string; value: number }) {
  return (
    <div>
      <div className="mb-1.5 flex justify-between text-xs font-medium text-muted-foreground"><span>{label}</span><span className="tabular-nums">{Math.round(value)}%</span></div>
      <div className="h-2 overflow-hidden rounded-full bg-muted"><div className="h-full animate-grow rounded-full bg-primary" style={{ width: `${value}%`, ["--grow-to" as string]: `${value}%` }} /></div>
    </div>
  );
}

// ── events ───────────────────────────────────────────────────────────────
export function MyEventsPage() {
  const q = useQuery({ queryKey: ["my-registrations"], queryFn: () => api.get<Paginated<EventRegistration>>("/my/event-registrations/", { page_size: 50 }) });
  const { busy, run } = useAct();
  const { pay, dialog } = useCheckout();
  const [cancel, setCancel] = React.useState<EventRegistration | null>(null);
  const [when, setWhen] = React.useState<"upcoming" | "past">("upcoming");
  const now = new Date();
  const rows = (q.data?.results ?? []).filter((r) => (when === "upcoming" ? new Date(r.event_ends_at) >= now : new Date(r.event_ends_at) < now));
  return (
    <div>
      <AccountHeading title="My events" description="Workshops, mock tests and sessions you registered for." action={<Button variant="outline" asChild><Link to="/events">Find events</Link></Button>} />
      <Tabs value={when} onChange={setWhen} items={[{ value: "upcoming", label: "Upcoming" }, { value: "past", label: "Past" }]} />
      {q.isLoading ? <Skeleton className="h-40 rounded-3xl" /> : !rows.length ? (
        <Card><EmptyState title={when === "upcoming" ? "No upcoming events" : "No past events"} action={<Button asChild><Link to="/events">See upcoming events</Link></Button>} /></Card>
      ) : (
        <div className="stagger-in space-y-3">
          {rows.map((r) => (
            <div key={r.id} className="lift flex flex-wrap items-center gap-4 rounded-3xl border bg-card p-4 shadow-tier1 sm:px-5">
              <DateChip iso={r.event_starts_at} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Link to={`/events/${r.event}`} className="truncate font-semibold hover:text-primary">{r.event_title}</Link>
                  <StatusBadge status={r.status} />
                </div>
                <p className="mt-0.5 flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground">
                  <span>{formatRange(r.event_starts_at, r.event_ends_at)}</span>
                  <span className="inline-flex items-center gap-1"><MapPin className="h-3.5 w-3.5" />{r.branch_name} · room {r.room_label}</span>
                  <span>{r.seat_number ? `Seat ${r.seat_number}` : "Open seating"}</span>
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {r.status === "pending_payment" ? <Button size="sm" disabled={busy} onClick={() => run(async () => { await pay("event_registration", r.id); }, "Done")}><CreditCard /> Pay {formatMoney(r.total, r.currency)}</Button> : null}
                {(r.status === "confirmed" || r.status === "pending_payment") && new Date(r.event_starts_at) > now ? <Button size="sm" variant="outline" onClick={() => setCancel(r)}><XCircle /> Cancel</Button> : null}
              </div>
            </div>
          ))}
        </div>
      )}
      <ConfirmDialog open={!!cancel} onOpenChange={(o) => !o && setCancel(null)} title="Cancel registration?" description="Refunds follow the center's cancellation policy." confirmLabel="Cancel registration" pending={busy}
        onConfirm={() => cancel && run(() => api.post(`/my/event-registrations/${cancel.id}/cancel/`), "Registration cancelled").then(() => setCancel(null))} />
      {dialog}
    </div>
  );
}

// ── payments ─────────────────────────────────────────────────────────────
export function MyPaymentsPage() {
  const q = useQuery({ queryKey: ["my-payments"], queryFn: () => api.get<Paginated<Payment>>("/my/payments/", { page_size: 100 }) });
  const rows = q.data?.results ?? [];
  const paid = rows.filter((p) => p.status === "captured" || p.status === "partially_refunded").reduce((s, p) => s + Number(p.amount), 0);
  const refunded = rows.flatMap((p) => p.refunds).filter((r) => r.status === "processed").reduce((s, r) => s + Number(r.amount), 0);
  const invoice = (p: Payment) => downloadFile(`/invoices/${p.invoice!.id}/pdf/`, `${p.invoice!.number}.pdf`, { download: 1 }).catch(() => toast.error("Could not download"));
  return (
    <div>
      <AccountHeading title="Payments & invoices" description="Receipts for everything you've paid for, with downloadable GST invoices." />
      <div className="stagger-in mb-6 grid grid-cols-1 gap-4 sm:grid-cols-3">
        <StatCard label="Total paid" icon={Wallet} value={<CountUp value={paid} format={(n) => formatMoney(n)} />} loading={q.isLoading} />
        <StatCard label="Refunded" icon={RefreshCw} value={<CountUp value={refunded} format={(n) => formatMoney(n)} />} loading={q.isLoading} />
        <StatCard label="Invoices" icon={Download} value={rows.filter((p) => p.invoice).length} loading={q.isLoading} />
      </div>
      {q.isLoading ? <Skeleton className="h-40 rounded-3xl" /> : !rows.length ? <Card><EmptyState title="No payments yet" /></Card> : (
        <Card className="overflow-hidden">
          <div className="hidden grid-cols-[1fr_9rem_8rem_9rem] gap-4 border-b px-5 py-3 text-[13px] font-semibold text-muted-foreground md:grid">
            <span>Description</span><span>Amount</span><span>Status</span><span className="text-right">Invoice</span>
          </div>
          <div className="stagger-in divide-y">
            {rows.map((p) => (
              <div key={p.id} className="grid grid-cols-1 gap-2 px-5 py-4 text-sm md:grid-cols-[1fr_9rem_8rem_9rem] md:items-center md:gap-4">
                <div className="min-w-0">
                  <div className="truncate font-semibold">{p.description}</div>
                  <div className="text-muted-foreground">{formatDateTime(p.captured_at ?? p.created_at)} · {p.reference} · {titleCase(p.method)}</div>
                  {p.refunds.map((r) => <div key={r.id} className="text-xs text-muted-foreground">Refund {formatMoney(r.amount, p.currency)} · {r.status}{r.reason ? ` · ${r.reason}` : ""}</div>)}
                  {p.failure_reason ? <div className="text-xs text-destructive">{p.failure_reason}</div> : null}
                </div>
                <span className="font-semibold tabular-nums">{formatMoney(p.amount, p.currency)}</span>
                <span><StatusBadge status={p.status} /></span>
                <span className="md:text-right">{p.invoice ? <Button size="sm" variant="outline" onClick={() => invoice(p)}><Download /> {p.invoice.number}</Button> : <span className="text-muted-foreground">—</span>}</span>
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}

// ── notifications ────────────────────────────────────────────────────────
export function NotificationsPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["my-notifications", "list"], queryFn: () => api.get<Paginated<AppNotification>>("/my/notifications/", { page_size: 50 }) });
  const [filter, setFilter] = React.useState<"all" | "unread">("all");
  const markAll = async () => {
    await api.post("/my/notifications/read-all/");
    qc.invalidateQueries({ queryKey: ["my-notifications"] });
  };
  const open = async (n: AppNotification) => {
    if (!n.read_at) {
      await api.post(`/my/notifications/${n.id}/read/`);
      qc.invalidateQueries({ queryKey: ["my-notifications"] });
    }
  };
  const rows = (q.data?.results ?? []).filter((n) => filter === "all" || !n.read_at);
  return (
    <div>
      <AccountHeading title="Notifications" description="Booking confirmations, reminders and updates." action={<Button variant="outline" size="sm" onClick={markAll}><CheckCheck /> Mark all as read</Button>} />
      <Tabs value={filter} onChange={setFilter} items={[{ value: "all", label: "All" }, { value: "unread", label: "Unread" }]} />
      {q.isLoading ? <Skeleton className="h-40 rounded-3xl" /> : !rows.length ? <Card><EmptyState title={filter === "unread" ? "You're all caught up" : "Nothing yet"} /></Card> : (
        <div className="stagger-in space-y-2">
          {rows.map((n) => (
            <Link key={n.id} to={n.link || "#"} onClick={() => open(n)}
              className={cn("lift flex gap-4 rounded-3xl border bg-card p-4 shadow-tier1 sm:px-5", !n.read_at && "border-primary/30 bg-primary/[0.03]")}>
              <span className={cn("mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full", n.read_at ? "bg-muted text-muted-foreground" : "bg-primary/10 text-primary")}><BellRing className="h-[18px] w-[18px]" /></span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold">{n.title}</span>
                  {!n.read_at ? <span className="h-2 w-2 rounded-full bg-primary" aria-label="Unread" /> : null}
                  <span className="ml-auto text-xs text-muted-foreground">{formatDateTime(n.created_at)}</span>
                </div>
                <p className="mt-1 whitespace-pre-line text-sm text-muted-foreground">{n.body}</p>
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
