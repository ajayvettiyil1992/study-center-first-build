/**
 * Reports (M10). Charts follow the data-viz method: one axis per chart, thin marks, recessive grid,
 * hover tooltips, a legend whenever there are two series, and a table view for every chart.
 * Palette: validated categorical slots 1–2 (blue #2a78d6, orange #eb6834) on the light surface.
 */
import { useQuery } from "@tanstack/react-query";
import { Download } from "lucide-react";
import * as React from "react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { toast } from "sonner";
import { EmptyState } from "@/components/data-table";
import { PageHeader, StatusBadge } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useOptions } from "@/hooks/useResource";
import { api, downloadFile } from "@/services/api";
import type { Branch } from "@/types/api";
import { formatDateTime, formatMoney, titleCase } from "@/utils/format";

const SERIES_1 = "#2a78d6";
const SERIES_2 = "#eb6834";
const GRID = "#e5e7eb";
const AXIS = { fontSize: 11, fill: "#52514e" };

type Filters = { from: string; to: string; branch: string };

/** Local calendar date (not UTC): near midnight the two differ and "today" would be cut off. */
function isoDay(offset: number) {
  return new Date(Date.now() + offset * 86_400_000).toLocaleDateString("en-CA");
}

const shortLabel = (label: string) => (label.length > 22 ? `${label.slice(0, 21)}…` : label);

function useReport<T>(name: string, f: Filters) {
  return useQuery({
    queryKey: ["reports", name, f],
    queryFn: () => api.get<T>(`/reports/${name}/`, { from: f.from, to: f.to, branch: f.branch || undefined }),
  });
}

const shortDate = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short" });

function Tile({ label, value, sub }: { label: string; value: React.ReactNode; sub?: string }) {
  return (
    <Card>
      <CardContent className="p-4">
        <div className="text-xs font-medium text-muted-foreground">{label}</div>
        <div className="mt-1 text-2xl font-medium tabular-nums">{value}</div>
        {sub ? <div className="text-xs text-muted-foreground">{sub}</div> : null}
      </CardContent>
    </Card>
  );
}

function ChartCard({ title, onCsv, children, table }: { title: string; onCsv: () => void; children: React.ReactNode; table: React.ReactNode }) {
  const [asTable, setAsTable] = React.useState(false);
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-sm">{title}</CardTitle>
        <div className="flex gap-1">
          <Button variant="ghost" size="sm" className="h-7" onClick={() => setAsTable((v) => !v)}>{asTable ? "Chart" : "Table"}</Button>
          <Button variant="ghost" size="sm" className="h-7" onClick={onCsv}><Download /> CSV</Button>
        </div>
      </CardHeader>
      <CardContent>{asTable ? <div className="max-h-72 overflow-auto">{table}</div> : <div className="h-64">{children}</div>}</CardContent>
    </Card>
  );
}

function SimpleTable({ rows, columns }: { rows: Record<string, unknown>[]; columns: { key: string; label: string; format?: (v: unknown) => string }[] }) {
  if (!rows.length) return <p className="text-sm text-muted-foreground">No data for this period.</p>;
  return (
    <table className="w-full text-sm">
      <thead className="text-left text-xs text-muted-foreground"><tr>{columns.map((c) => <th key={c.key} className="py-1 pr-3 font-medium">{c.label}</th>)}</tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i} className="border-t">{columns.map((c) => <td key={c.key} className="py-1 pr-3 tabular-nums">{c.format ? c.format(r[c.key]) : String(r[c.key] ?? "")}</td>)}</tr>)}</tbody>
    </table>
  );
}

const tooltipStyle = { fontSize: 12, borderRadius: 6, border: "1px solid #e5e7eb" };

interface Revenue { totals: { gross: string; refunds: string; net: string; payments: number }; by_type: { type: string; amount: string; count: number }[]; rows: { date: string; gross: string; refunds: string; net: string }[] }
interface Occupancy { totals: { seats: number; seat_hours_used: number; seat_hours_available: number; occupancy_percent: number }; by_room: { room: string; label: string; branch: string; utilisation_percent: number; seat_hours_used: number }[]; popular_seats: { seat: string; seat_number: string; room: string; hours: number }[]; rows: { date: string; occupancy_percent: number }[] }
interface Bookings { totals: { bookings: number; cancellation_rate_percent: number; renewals: number; extensions: number; seats_booked: number; by_status: Record<string, number> }; rows: { date: string; bookings: number; confirmed: number; cancelled: number }[] }
interface Memberships { totals: { active: number; paused: number; new: number; renewals: number; ending_in_period: number; renewal_rate_percent: number }; rows: { plan: string; active: number; new_in_period: number }[] }
interface Events { totals: { events: number; registrations: number; attended: number; attendance_rate_percent: number }; rows: { event: string; title: string; starts_at: string; status: string; room: string; capacity: number; registered: number; attended: number; revenue: string }[] }
interface BranchSummary { rows: { branch: string; name: string; city: string; net_revenue: string; bookings: number; occupancy_percent: number; active_memberships: number; events: number }[] }

export function ReportsPage() {
  const branches = useOptions<Branch>("branches");
  const [f, setF] = React.useState<Filters>({ from: isoDay(-29), to: isoDay(0), branch: "" });
  const revenue = useReport<Revenue>("revenue", f);
  const occupancy = useReport<Occupancy>("occupancy", f);
  const bookings = useReport<Bookings>("bookings", f);
  const memberships = useReport<Memberships>("memberships", f);
  const events = useReport<Events>("events", f);
  const summary = useReport<BranchSummary>("branches", f);
  const csv = (name: string) => () => downloadFile(`/reports/${name}/`, `${name}-${f.from}-${f.to}.csv`, { from: f.from, to: f.to, branch: f.branch || undefined, format: "csv" }).catch(() => toast.error("Export failed"));
  const loading = revenue.isLoading || occupancy.isLoading || bookings.isLoading;
  const revRows = (revenue.data?.rows ?? []).map((r) => ({ ...r, net: Number(r.net) }));

  return (
    <>
      <PageHeader title="Reports" description="Figures are limited to the branches you can report on." crumbs={[{ label: "Admin", to: "/admin" }, { label: "Reports" }]} />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Select className="w-52" value={f.branch} onChange={(e) => setF({ ...f, branch: e.target.value })} aria-label="Branch"><option value="">All my branches</option>{branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>
        <Input type="date" className="w-40" value={f.from} max={f.to} onChange={(e) => setF({ ...f, from: e.target.value })} aria-label="From" />
        <span className="text-muted-foreground">to</span>
        <Input type="date" className="w-40" value={f.to} min={f.from} onChange={(e) => setF({ ...f, to: e.target.value })} aria-label="To" />
        {[7, 30, 90].map((d) => <Button key={d} size="sm" variant="ghost" onClick={() => setF({ ...f, from: isoDay(-(d - 1)), to: isoDay(0) })}>Last {d} days</Button>)}
      </div>
      {revenue.error ? <Card><EmptyState title="Reports are not available" description="You need report access for at least one branch." /></Card> : loading ? <Skeleton className="h-96" /> : (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Tile label="Net revenue" value={formatMoney(revenue.data?.totals.net)} sub={`${formatMoney(revenue.data?.totals.gross)} gross · ${formatMoney(revenue.data?.totals.refunds)} refunded`} />
            <Tile label="Occupancy" value={`${occupancy.data?.totals.occupancy_percent ?? 0}%`} sub={`${occupancy.data?.totals.seat_hours_used ?? 0} of ${occupancy.data?.totals.seat_hours_available ?? 0} seat-hours`} />
            <Tile label="Bookings" value={bookings.data?.totals.bookings ?? 0} sub={`${bookings.data?.totals.cancellation_rate_percent ?? 0}% cancelled · ${bookings.data?.totals.renewals ?? 0} renewals`} />
            <Tile label="Active memberships" value={memberships.data?.totals.active ?? 0} sub={`${memberships.data?.totals.new ?? 0} new · ${memberships.data?.totals.renewal_rate_percent ?? 0}% renewed`} />
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <ChartCard title="Net revenue per day" onCsv={csv("revenue")} table={<SimpleTable rows={revenue.data?.rows ?? []} columns={[{ key: "date", label: "Date" }, { key: "gross", label: "Gross" }, { key: "refunds", label: "Refunds" }, { key: "net", label: "Net" }]} />}>
              <ResponsiveContainer>
                <AreaChart data={revRows} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                  <CartesianGrid stroke={GRID} vertical={false} />
                  <XAxis dataKey="date" tickFormatter={shortDate} tick={AXIS} tickLine={false} axisLine={false} minTickGap={24} />
                  <YAxis tick={AXIS} tickLine={false} axisLine={false} width={56} tickFormatter={(v) => formatMoney(v).replace(/\.00$/, "")} />
                  <Tooltip contentStyle={tooltipStyle} labelFormatter={(d) => shortDate(String(d))} formatter={(v) => [formatMoney(Number(v)), "Net"]} cursor={{ stroke: "#94a3b8" }} />
                  <Area type="monotone" dataKey="net" stroke={SERIES_1} strokeWidth={2} fill={SERIES_1} fillOpacity={0.12} activeDot={{ r: 4 }} />
                </AreaChart>
              </ResponsiveContainer>
            </ChartCard>

            <ChartCard title="Bookings per day" onCsv={csv("bookings")} table={<SimpleTable rows={bookings.data?.rows ?? []} columns={[{ key: "date", label: "Date" }, { key: "bookings", label: "Total" }, { key: "confirmed", label: "Confirmed" }, { key: "cancelled", label: "Cancelled" }]} />}>
              <ResponsiveContainer>
                <BarChart data={bookings.data?.rows ?? []} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                  <CartesianGrid stroke={GRID} vertical={false} />
                  <XAxis dataKey="date" tickFormatter={shortDate} tick={AXIS} tickLine={false} axisLine={false} minTickGap={24} />
                  <YAxis allowDecimals={false} tick={AXIS} tickLine={false} axisLine={false} width={32} />
                  <Tooltip contentStyle={tooltipStyle} labelFormatter={(d) => shortDate(String(d))} cursor={{ fill: "#f1f5f9" }} />
                  <Legend iconType="square" wrapperStyle={{ fontSize: 12 }} />
                  <Bar dataKey="confirmed" name="Confirmed" stackId="b" fill={SERIES_1} stroke="#fcfcfb" strokeWidth={2} />
                  <Bar dataKey="cancelled" name="Cancelled" stackId="b" fill={SERIES_2} stroke="#fcfcfb" strokeWidth={2} radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </ChartCard>

            <ChartCard title="Occupancy per day (%)" onCsv={csv("occupancy")} table={<SimpleTable rows={occupancy.data?.rows ?? []} columns={[{ key: "date", label: "Date" }, { key: "seat_hours_used", label: "Seat-hours used" }, { key: "seat_hours_available", label: "Available" }, { key: "occupancy_percent", label: "%" }]} />}>
              <ResponsiveContainer>
                <LineChart data={occupancy.data?.rows ?? []} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                  <CartesianGrid stroke={GRID} vertical={false} />
                  <XAxis dataKey="date" tickFormatter={shortDate} tick={AXIS} tickLine={false} axisLine={false} minTickGap={24} />
                  <YAxis domain={[0, 100]} tick={AXIS} tickLine={false} axisLine={false} width={36} tickFormatter={(v) => `${v}%`} />
                  <Tooltip contentStyle={tooltipStyle} labelFormatter={(d) => shortDate(String(d))} formatter={(v) => [`${v}%`, "Occupancy"]} cursor={{ stroke: "#94a3b8" }} />
                  <Line type="monotone" dataKey="occupancy_percent" stroke={SERIES_1} strokeWidth={2} dot={false} activeDot={{ r: 4 }} />
                </LineChart>
              </ResponsiveContainer>
            </ChartCard>

            <ChartCard title="Room utilisation (%)" onCsv={csv("occupancy")} table={<SimpleTable rows={occupancy.data?.by_room ?? []} columns={[{ key: "label", label: "Room" }, { key: "branch", label: "Branch" }, { key: "seat_hours_used", label: "Seat-hours" }, { key: "utilisation_percent", label: "%" }]} />}>
              <ResponsiveContainer>
                <BarChart layout="vertical" data={(occupancy.data?.by_room ?? []).slice(0, 8).map((r) => ({ ...r, short: shortLabel(r.label) }))} margin={{ top: 0, right: 40, left: 0, bottom: 0 }}>
                  <CartesianGrid stroke={GRID} horizontal={false} />
                  <XAxis type="number" domain={[0, 100]} tick={AXIS} tickLine={false} axisLine={false} tickFormatter={(v) => `${v}%`} />
                  <YAxis type="category" dataKey="short" tick={AXIS} tickLine={false} axisLine={false} width={150} interval={0} />
                  <Tooltip contentStyle={tooltipStyle} labelFormatter={(_, p) => (p?.[0]?.payload as { label?: string })?.label ?? ""} formatter={(v) => [`${v}%`, "Utilisation"]} cursor={{ fill: "#f1f5f9" }} />
                  <Bar dataKey="utilisation_percent" fill={SERIES_1} radius={[0, 4, 4, 0]} barSize={14} label={{ position: "right", fontSize: 11, fill: "#52514e", formatter: (v: number) => `${v}%` }} />
                </BarChart>
              </ResponsiveContainer>
            </ChartCard>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-sm">Most-booked seats</CardTitle></CardHeader>
              <CardContent><SimpleTable rows={occupancy.data?.popular_seats ?? []} columns={[{ key: "seat_number", label: "Seat" }, { key: "room", label: "Room" }, { key: "hours", label: "Hours" }]} /></CardContent>
            </Card>
            <Card>
              <CardHeader className="flex-row items-center justify-between space-y-0 pb-2"><CardTitle className="text-sm">Memberships by plan</CardTitle><Button variant="ghost" size="sm" className="h-7" onClick={csv("memberships")}><Download /> CSV</Button></CardHeader>
              <CardContent><SimpleTable rows={memberships.data?.rows ?? []} columns={[{ key: "plan", label: "Plan" }, { key: "active", label: "Active" }, { key: "new_in_period", label: "New" }]} /></CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-sm">Revenue by source</CardTitle></CardHeader>
              <CardContent><SimpleTable rows={revenue.data?.by_type ?? []} columns={[{ key: "type", label: "Source", format: (v) => titleCase(String(v)) }, { key: "count", label: "Payments" }, { key: "amount", label: "Amount", format: (v) => formatMoney(String(v)) }]} /></CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader className="flex-row items-center justify-between space-y-0 pb-2"><CardTitle className="text-sm">Events · {events.data?.totals.attendance_rate_percent ?? 0}% attendance</CardTitle><Button variant="ghost" size="sm" className="h-7" onClick={csv("events")}><Download /> CSV</Button></CardHeader>
            <CardContent>
              {events.data?.rows.length ? (
                <table className="w-full text-sm">
                  <thead className="text-left text-xs text-muted-foreground"><tr><th className="py-1">Event</th><th>When</th><th>Room</th><th>Status</th><th className="text-right">Registered</th><th className="text-right">Attended</th><th className="text-right">Revenue</th></tr></thead>
                  <tbody>{events.data.rows.map((e) => <tr key={e.event} className="border-t"><td className="py-1">{e.title}</td><td>{formatDateTime(e.starts_at)}</td><td>{e.room}</td><td><StatusBadge status={e.status} /></td><td className="text-right tabular-nums">{e.registered} / {e.capacity}</td><td className="text-right tabular-nums">{e.attended}</td><td className="text-right tabular-nums">{formatMoney(e.revenue)}</td></tr>)}</tbody>
                </table>
              ) : <p className="text-sm text-muted-foreground">No events in this period.</p>}
            </CardContent>
          </Card>

          {!f.branch && (summary.data?.rows.length ?? 0) > 1 ? (
            <Card>
              <CardHeader className="flex-row items-center justify-between space-y-0 pb-2"><CardTitle className="text-sm">All branches</CardTitle><Button variant="ghost" size="sm" className="h-7" onClick={csv("branches")}><Download /> CSV</Button></CardHeader>
              <CardContent>
                <SimpleTable rows={summary.data?.rows ?? []} columns={[{ key: "name", label: "Branch" }, { key: "city", label: "City" }, { key: "net_revenue", label: "Net revenue", format: (v) => formatMoney(String(v)) }, { key: "bookings", label: "Bookings" }, { key: "occupancy_percent", label: "Occupancy %" }, { key: "active_memberships", label: "Members" }, { key: "events", label: "Events" }]} />
              </CardContent>
            </Card>
          ) : null}
        </div>
      )}
    </>
  );
}
