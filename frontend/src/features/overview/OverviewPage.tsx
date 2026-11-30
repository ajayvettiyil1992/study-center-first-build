import { useQuery } from "@tanstack/react-query";
import {
  Armchair, ArrowRight, BarChart3, Building, Building2, CalendarCheck, CalendarDays, CreditCard, DoorOpen, Layers, PenTool, Plus,
  ScanLine, Ticket, UserSquare2, Wallet, Wrench,
} from "lucide-react";
import { Link } from "react-router-dom";
import { Avatar, SectionTitle, StatCard, StatusBadge } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { CountUp } from "@/components/motion";
import { Skeleton } from "@/components/ui/skeleton";
import { useList } from "@/hooks/useResource";
import { api } from "@/services/api";
import { can, useAuth } from "@/stores/auth";
import type { Overview } from "@/types/api";
import type { Booking } from "@/types/domain";
import { formatMoney, formatRange } from "@/utils/format";

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

function OccupancyCard({ data, loading }: { data?: Overview; loading: boolean }) {
  const used = data?.occupied_seats ?? 0;
  const total = data?.bookable_seats ?? 0;
  const pct = total ? Math.round((100 * used) / total) : 0;
  return (
    <div className="relative h-full overflow-hidden rounded-3xl bg-gradient-to-br from-primary via-blue-700 to-indigo-800 bg-[length:200%_200%] p-5 text-white shadow-tier2 animate-gradient-x">
      <div aria-hidden="true" className="pointer-events-none absolute -right-8 -top-8 h-32 w-32 animate-blob rounded-full bg-white/15 blur-2xl" />
      <div className="flex items-start justify-between">
        <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-white/70">Live occupancy</p>
        <Armchair className="h-5 w-5 text-white/80" />
      </div>
      <div className="relative">
      {loading ? <Skeleton className="mt-3 h-8 w-24 bg-white/20" /> : (
        <>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-4xl font-bold tracking-headline tabular-nums"><CountUp value={pct} />%</span>
            <span className="text-sm text-white/75">{used} of {total} seats</span>
          </div>
          <div className="mt-4 h-2 overflow-hidden rounded-full bg-white/20"><div className="h-full animate-grow rounded-full bg-white" style={{ width: `${pct}%`, ["--grow-to" as string]: `${pct}%` }} /></div>
        </>
      )}
      </div>
    </div>
  );
}

export function OverviewPage() {
  const user = useAuth((s) => s.user);
  const { data, isLoading } = useQuery({ queryKey: ["overview"], queryFn: () => api.get<Overview>("/admin/overview/"), refetchInterval: 60_000 });
  const canBookings = can(user, "bookings.view");
  const recent = useList<Booking>("bookings", { page_size: 6, ordering: "-created_at" }, canBookings);
  const show = (k: keyof Overview) => isLoading || (data && data[k] !== null && data[k] !== undefined);

  const quick = [
    { to: "/admin/check-in", label: "Scan a pass", icon: ScanLine, perm: "bookings.checkin" },
    { to: "/admin/bookings", label: "New booking", icon: Plus, perm: "bookings.manage" },
    { to: "/admin/designer", label: "Design a room", icon: PenTool, perm: "layouts.manage" },
    { to: "/admin/reports", label: "Reports", icon: BarChart3, perm: "reports.view" },
  ].filter((q) => can(user, q.perm));

  const infra = [
    { label: "Organizations", value: data?.organizations, icon: Building2, to: "/admin/organizations" },
    { label: "Branches", value: data?.branches, icon: Building, to: "/admin/branches" },
    { label: "Floors", value: data?.floors, icon: Layers, to: "/admin/floors" },
    { label: "Rooms", value: data?.rooms, icon: DoorOpen, to: "/admin/rooms" },
    { label: "Seats", value: data?.seats, icon: Armchair, to: "/admin/seats" },
    { label: "Under maintenance", value: data?.seats_under_maintenance, icon: Wrench, to: "/admin/seats" },
  ];

  return (
    <div className="space-y-8">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-sm font-medium text-muted-foreground">{new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long" })}</p>
          <h1 className="mt-1 text-3xl font-bold tracking-headline sm:text-[2rem]">{greeting()}, {user?.full_name.split(" ")[0] ?? ""}</h1>
          <p className="mt-1.5 text-[15px] text-muted-foreground">Here's what's happening across the branches you manage.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {can(user, "reports.view") ? <Button variant="outline" asChild><Link to="/admin/reports"><BarChart3 /> Reports</Link></Button> : null}
          {can(user, "bookings.checkin") ? <Button asChild><Link to="/admin/check-in"><ScanLine /> Check-in</Link></Button> : null}
        </div>
      </div>

      <div className="stagger-in grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {show("occupied_seats") ? <OccupancyCard data={data} loading={isLoading} /> : null}
        {show("todays_bookings") ? <StatCard label="Bookings today" icon={CalendarCheck} loading={isLoading} value={data?.todays_bookings ?? 0} sub={`${data?.monthly_bookings ?? 0} this month`} to="/admin/bookings" /> : null}
        {show("revenue") ? <StatCard label="Revenue this month" icon={Wallet} loading={isLoading} value={<CountUp value={Number(data?.revenue ?? 0)} format={(n) => formatMoney(n)} />} sub={data?.pending_payments ? `${data.pending_payments} payments in progress` : "Captured payments"} to="/admin/payments" /> : null}
        {show("active_memberships") ? <StatCard label="Active memberships" icon={UserSquare2} loading={isLoading} value={data?.active_memberships ?? 0} sub={`${data?.upcoming_events ?? 0} upcoming events`} to="/admin/memberships" /> : null}
      </div>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <section>
          <SectionTitle title="Latest bookings" action={canBookings ? <Link to="/admin/bookings" className="inline-flex items-center gap-1">View all <ArrowRight className="h-4 w-4" /></Link> : null} />
          <Card className="overflow-hidden">
            {!canBookings ? <p className="p-6 text-sm text-muted-foreground">You don't have access to bookings.</p>
              : recent.isLoading ? <div className="space-y-3 p-5">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-12" />)}</div>
              : !recent.data?.results.length ? <p className="p-6 text-sm text-muted-foreground">No bookings yet.</p>
              : (
                <ul className="stagger-in divide-y">
                  {recent.data.results.map((b) => (
                    <li key={b.id} className="flex items-center gap-4 px-5 py-3.5 transition-colors hover:bg-muted/40">
                      <Avatar name={b.customer.full_name} />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2"><span className="truncate font-semibold">{b.customer.full_name}</span><span className="text-xs font-medium text-primary">{b.reference}</span></div>
                        <div className="truncate text-sm text-muted-foreground">{b.branch_name} · Seat {Array.from(new Set(b.items.map((i) => i.seat_number))).join(", ")} · {formatRange(b.starts_at, b.ends_at, b.branch_timezone)}</div>
                      </div>
                      <div className="hidden text-right sm:block">
                        <div className="text-sm font-semibold tabular-nums">{formatMoney(b.total, b.currency)}</div>
                        <StatusBadge status={b.status} />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
          </Card>
        </section>

        <div className="space-y-6">
          {quick.length ? (
            <section>
              <SectionTitle title="Quick actions" />
              <div className="stagger-in grid grid-cols-2 gap-3">
                {quick.map((q) => (
                  <Link key={q.to + q.label} to={q.to} className="lift group flex flex-col items-start gap-3 rounded-3xl border bg-card p-4 shadow-tier1">
                    <span className="rounded-2xl bg-primary/10 p-2.5 text-primary transition-all duration-300 group-hover:scale-110 group-hover:bg-primary group-hover:text-white"><q.icon className="h-5 w-5" /></span>
                    <span className="text-sm font-semibold">{q.label}</span>
                  </Link>
                ))}
              </div>
            </section>
          ) : null}
          <section>
            <SectionTitle title="Your spaces" />
            <Card className="divide-y">
              {infra.map((i) => (
                <Link key={i.label} to={i.to} className="flex items-center gap-3 px-5 py-3 text-sm transition-colors hover:bg-muted/40">
                  <i.icon className="h-4 w-4 text-muted-foreground" />
                  <span className="flex-1">{i.label}</span>
                  {isLoading ? <Skeleton className="h-4 w-8" /> : <span className="font-semibold tabular-nums"><CountUp value={i.value ?? 0} /></span>}
                </Link>
              ))}
            </Card>
          </section>
          {show("upcoming_events") ? (
            <Link to="/admin/events" className="lift flex items-center gap-4 rounded-3xl border bg-card p-5 shadow-tier1">
              <span className="rounded-2xl bg-violet-100 p-3 text-violet-700"><Ticket className="h-5 w-5" /></span>
              <span className="flex-1"><span className="block text-2xl font-bold tabular-nums"><CountUp value={data?.upcoming_events ?? 0} /></span><span className="text-sm text-muted-foreground">Upcoming events</span></span>
              <CalendarDays className="h-5 w-5 text-muted-foreground" />
            </Link>
          ) : null}
          {data?.pending_payments ? (
            <Link to="/admin/payments" className="flex items-center gap-4 rounded-3xl border border-amber-200 bg-amber-50 p-5 text-amber-900">
              <CreditCard className="h-5 w-5" />
              <span className="flex-1 text-sm font-medium">{data.pending_payments} payment{data.pending_payments > 1 ? "s" : ""} in progress</span>
              <ArrowRight className="h-4 w-4" />
            </Link>
          ) : null}
        </div>
      </div>
    </div>
  );
}
