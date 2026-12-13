import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { Banknote, CalendarPlus, Eye, Loader2, Plus, XCircle } from "lucide-react";
import * as React from "react";
import type { BookingUnit } from "@/types/domain";
import { BOOKING_UNITS, UNIT_LABEL, UNIT_MAX, UNIT_QTY, unitNoun } from "@/utils/units";
import { toast } from "sonner";
import { CustomerPicker } from "@/components/customer-picker";
import { DataTable, SearchInput, useTableState } from "@/components/data-table";
import { Field } from "@/components/forms";
import { Avatar, FilterPills, InfoRow, PageHeader, StatusBadge, Toolbar } from "@/components/page";
import { SeatLegend, SeatMap, type MapSeatState } from "@/components/seat-map";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Sheet } from "@/components/ui/dialog";
import { Input, Select } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { QuoteSummary, periodFor } from "@/features/booking/RoomBookingPage";
import { layoutApi } from "@/features/designer/api";
import { useList, useOptions } from "@/hooks/useResource";
import { api, ApiError } from "@/services/api";
import { useRoomLive } from "@/services/realtime";
import { can, useAuth } from "@/stores/auth";
import type { Branch, Paginated, Room } from "@/types/api";
import type { Booking, Customer, Payment, Quote, RoomAvailability } from "@/types/domain";
import { VoucherPicker } from "@/features/checkout/VoucherPicker";
import { formatDateTime, formatMoney, formatRange, titleCase, todayIn } from "@/utils/format";

export const PAY_METHODS = [
  { value: "cash", label: "Cash" },
  { value: "upi", label: "UPI (at desk)" },
  { value: "card", label: "Card (at desk)" },
  { value: "bank_transfer", label: "Bank transfer" },
  { value: "other", label: "Other" },
];

export function OfflinePaymentDialog({ open, onOpenChange, kind, id, amount, currency, onDone }: {
  open: boolean; onOpenChange: (o: boolean) => void; kind: string; id: string; amount: string; currency: string; onDone: () => void;
}) {
  const [method, setMethod] = React.useState("cash");
  const [note, setNote] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      await api.post<Payment>("/payments/offline/", { kind, id, method, note });
      toast.success("Payment recorded");
      onDone();
      onOpenChange(false);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.summary : "Could not record the payment");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm">
        <DialogHeader><DialogTitle>Record payment at the desk</DialogTitle><DialogDescription>Amount due: {formatMoney(amount, currency)}. The amount comes from the server; only the method is recorded here.</DialogDescription></DialogHeader>
        <Field label="Method"><Select value={method} onChange={(e) => setMethod(e.target.value)}>{PAY_METHODS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}</Select></Field>
        <Field label="Reference / note" hint="e.g. UPI transaction id"><Input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <DialogFooter><Button onClick={submit} disabled={busy}>{busy ? <Loader2 className="animate-spin" /> : <Banknote />} Record {formatMoney(amount, currency)}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function BookingDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient();
  const user = useAuth((s) => s.user);
  const q = useQuery({ queryKey: ["bookings", "detail", id], queryFn: () => api.get<Booking>(`/bookings/${id}/`) });
  const payments = useQuery({ queryKey: ["payments", "for", id], queryFn: () => api.get<Paginated<Payment>>("/payments/", { payable_id: id }) });
  const [payOpen, setPayOpen] = React.useState(false);
  const [cancelOpen, setCancelOpen] = React.useState(false);
  const [refund, setRefund] = React.useState(100);
  const [reason, setReason] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["bookings"] });
    qc.invalidateQueries({ queryKey: ["payments"] });
    qc.invalidateQueries({ queryKey: ["overview"] });
  };
  const b = q.data;
  React.useEffect(() => { if (b) setRefund(b.actions.refund_percent_if_cancelled || 0); }, [b]);
  if (!b) return <Skeleton className="h-60" />;
  const tz = b.branch_timezone;
  const manage = can(user, "bookings.manage", { branchId: b.branch });
  const verify = can(user, "payments.verify", { branchId: b.branch });

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      toast.success(ok);
      refresh();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.summary : "Failed");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-5 text-sm">
      <div className="flex items-center gap-4 rounded-3xl border bg-muted/40 p-4">
        <Avatar name={b.customer.full_name} className="h-14 w-14 text-lg" />
        <div className="min-w-0">
          <div className="truncate text-lg font-medium">{b.customer.full_name}</div>
          <div className="truncate text-muted-foreground">{[b.customer.phone, b.customer.email].filter(Boolean).join(" · ")}</div>
          <div className="mt-1 flex flex-wrap gap-1.5"><StatusBadge status={b.payment_status} /><span className="text-xs text-muted-foreground">{b.branch_name}</span></div>
        </div>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="rounded-3xl border p-4">
          <div className="text-muted-foreground">Assigned space</div>
          <div className="mt-1 font-semibold">{b.vehicle_number ? "Bay" : "Seat"} {Array.from(new Set(b.items.map((i) => i.seat_number))).join(", ")}</div>
          <div className="text-muted-foreground">{Array.from(new Set(b.items.map((i) => `${i.room_name ?? ""} (${i.room_number})`))).join(", ")}</div>
          {b.vehicle_number ? <div className="mt-1 inline-flex rounded-md border bg-muted px-2 py-0.5 font-mono text-xs font-semibold tracking-wide">{b.vehicle_number}</div> : null}
        </div>
        <div className="rounded-3xl border p-4">
          <div className="text-muted-foreground">Pricing & total</div>
          <div className="mt-1 text-lg font-medium">{formatMoney(b.total, b.currency)}</div>
          <div className={b.payment_status === "paid" ? "text-emerald-700" : "text-muted-foreground"}>{titleCase(b.payment_status)}{b.promo ? ` · promo ${b.promo}` : ""}</div>
        </div>
      </div>
      <div className="rounded-3xl border px-4 py-2">
        <InfoRow label={`When (${tz})`}>{formatRange(b.starts_at, b.ends_at, tz)}</InfoRow>
        <InfoRow label="Type">{UNIT_LABEL[b.duration_unit as BookingUnit] ?? titleCase(b.duration_unit)} × {b.quantity}</InfoRow>
        <InfoRow label="Repeat">{b.recurrence?.count ? `Weekly × ${b.recurrence.count}` : "None (single booking)"}</InfoRow>
      </div>
      {b.items.length > 1 ? (
        <div className="overflow-hidden rounded-3xl border">
          {b.items.map((i) => <div key={i.id} className="flex justify-between border-b px-4 py-2.5 last:border-0"><span>{b.vehicle_number ? "Bay" : "Seat"} {i.seat_number} · {formatRange(i.starts_at, i.ends_at, tz)}</span><span className="font-medium">{formatMoney(Number(i.amount) - Number(i.discount) + Number(i.tax), b.currency)}</span></div>)}
        </div>
      ) : null}
      {payments.data?.results.length ? (
        <div>
          <h3 className="mb-2 font-semibold">Payments</h3>
          <div className="space-y-2">{payments.data.results.map((p) => <div key={p.id} className="flex items-center justify-between rounded-2xl bg-muted/50 px-4 py-2.5"><span>{p.reference} · {titleCase(p.method)} · {formatDateTime(p.captured_at ?? p.created_at, tz)}</span><StatusBadge status={p.status} /></div>)}</div>
        </div>
      ) : null}
      {b.history?.length ? (
        <div>
          <h3 className="mb-3 font-semibold">Activity timeline</h3>
          <ol className="relative ml-2 space-y-4 border-l pl-5">
            {[...b.history].reverse().map((h, n) => (
              <li key={n} className="relative">
                <span className={`absolute -left-[27px] top-1 h-3 w-3 rounded-full ring-4 ring-card ${n === 0 ? "bg-primary" : h.to === "confirmed" ? "bg-emerald-500" : "bg-slate-300"}`} />
                <div className="font-medium">{h.from ? `${titleCase(h.from)} → ${titleCase(h.to)}` : `Booking ${titleCase(h.to)}`}</div>
                <div className="text-xs text-muted-foreground">{formatDateTime(h.at, tz)}{h.actor ? ` · ${h.actor}` : ""}{h.note ? ` · ${h.note}` : ""}</div>
              </li>
            ))}
          </ol>
        </div>
      ) : null}
      <div className="sticky bottom-0 -mx-6 -mb-5 flex flex-wrap justify-end gap-2 border-t bg-card px-6 py-4">
        {manage && (b.status === "confirmed" || b.status === "pending_payment") ? <Button variant="outline" className="border-red-200 text-red-700 hover:bg-red-50 hover:text-red-700" onClick={() => setCancelOpen(true)}><XCircle /> Cancel{b.status === "confirmed" ? " & refund" : ""}</Button> : null}
        {b.actions.can_extend && manage ? <Button variant="outline" disabled={busy} onClick={() => act(() => api.post(`/bookings/${b.id}/extend/`, { quantity: 1 }), `Extended by one ${b.duration_unit === "custom" ? "hour" : unitNoun(b.duration_unit)} (new booking awaiting payment)`)}><CalendarPlus /> Extend +1</Button> : null}
        {b.actions.can_pay && verify ? <Button onClick={() => setPayOpen(true)}><Banknote /> Record payment</Button> : <Button variant="ghost" onClick={onClose}>Close</Button>}
      </div>
      <OfflinePaymentDialog open={payOpen} onOpenChange={setPayOpen} kind="booking" id={b.id} amount={b.total} currency={b.currency} onDone={() => { refresh(); q.refetch(); }} />
      <Dialog open={cancelOpen} onOpenChange={setCancelOpen}>
        <DialogContent size="sm">
          <DialogHeader><DialogTitle>Cancel {b.reference}</DialogTitle><DialogDescription>Seat time from now on is released. Paid amounts are refunded by the percentage below (policy suggests {b.actions.refund_percent_if_cancelled}%).</DialogDescription></DialogHeader>
          {b.status === "confirmed" ? <Field label="Refund %"><Input type="number" min={0} max={100} value={refund} onChange={(e) => setRefund(Math.min(100, Math.max(0, Number(e.target.value))))} /></Field> : null}
          <Field label="Reason"><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          <DialogFooter><Button variant="destructive" disabled={busy} onClick={() => act(() => api.post(`/bookings/${b.id}/cancel/`, { reason, refund_percent: refund }), "Booking cancelled").then(() => { setCancelOpen(false); q.refetch(); })}>Cancel booking</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function NewBookingDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const branches = useOptions<Branch>("branches");
  const [branchId, setBranchId] = React.useState("");
  const rooms = useOptions<Room>("rooms", { branch: branchId || undefined, status: "active" }, !!branchId);
  const [roomId, setRoomId] = React.useState("");
  const [customer, setCustomer] = React.useState<Customer | null>(null);
  const branch = branches.data?.find((b) => b.id === branchId);
  const tz = branch?.timezone ?? "Asia/Kolkata";
  const [unit, setUnit] = React.useState<BookingUnit>("hour");
  const [date, setDate] = React.useState(todayIn(tz));
  const [time, setTime] = React.useState("10:00");
  const [quantity, setQuantity] = React.useState(2);
  const [selected, setSelected] = React.useState<string[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [vehicle, setVehicle] = React.useState("");
  const [voucher, setVoucher] = React.useState("");
  const [created, setCreated] = React.useState<Booking | null>(null);
  const room = rooms.data?.find((r) => r.id === roomId);
  const layout = useQuery({ queryKey: ["layout", roomId, "staff"], queryFn: () => layoutApi.get(roomId), enabled: !!roomId });
  const n = layout.data?.published?.version_number;
  const version = useQuery({ queryKey: ["layout", roomId, "version", n], queryFn: () => layoutApi.version(roomId, n!), enabled: !!n });
  const period = periodFor(unit, date, time, quantity, tz);
  const availability = useQuery({
    queryKey: ["availability", roomId, period.start, period.end],
    queryFn: () => api.get<RoomAvailability>(`/availability/rooms/${roomId}/`, { start: period.start, end: period.end }),
    enabled: !!roomId, placeholderData: keepPreviousData,
  });
  useRoomLive(roomId || undefined, () => qc.invalidateQueries({ queryKey: ["availability", roomId] }));
  const byKey = new Map((availability.data?.seats ?? []).map((s) => [s.layout_key, s]));
  const stale = availability.isPlaceholderData || !availability.data; // previous room/time still on screen
  const body = customer && selected.length ? { customer: customer.id, seats: selected, start: period.start, duration_unit: unit, quantity, ...(voucher ? { promo_code: voucher } : {}) } : null;
  const quote = useQuery({ queryKey: ["quote", "staff", body], queryFn: () => api.post<Quote>("/quotes/", body), enabled: !!body, retry: false, placeholderData: keepPreviousData });
  React.useEffect(() => setVoucher(""), [customer?.id]);

  React.useEffect(() => setSelected([]), [roomId, unit, date, time, quantity]);
  const stateOf = (oid: string): MapSeatState => {
    const s = byKey.get(oid);
    if (!s) return "unavailable";
    if (selected.includes(s.id)) return "selected";
    return s.status === "mine" ? "occupied" : s.status === "event" ? "occupied" : s.status;
  };
  const parking = room?.category === "parking";
  const plate = vehicle.trim().replace(/\s+/g, " ").toUpperCase();
  const submit = async () => {
    if (!body) return;
    setBusy(true);
    try {
      const b = await api.post<Booking>("/bookings/", parking ? { ...body, vehicle_number: plate } : body);
      qc.invalidateQueries({ queryKey: ["bookings"] });
      setCreated(b);
      toast.success(b.status === "confirmed" ? "Booked" : "Booked: seats held until payment is recorded");
    } catch (e) {
      toast.error(e instanceof ApiError ? e.summary : "Booking failed");
    } finally {
      setBusy(false);
    }
  };
  const close = () => {
    onOpenChange(false);
    setCreated(null);
    setSelected([]);
    setCustomer(null);
  };
  return (
    <Dialog open={open} onOpenChange={(o) => (o ? onOpenChange(o) : close())}>
      <DialogContent size="xl" className="max-w-[min(1100px,calc(100vw-2rem))]">
        <DialogHeader><DialogTitle>New booking for a customer</DialogTitle></DialogHeader>
        {created ? (
          <div className="space-y-3 text-sm">
            <p>Booking <b>{created.reference}</b> created for {created.customer.full_name}: {formatMoney(created.total, created.currency)}.</p>
            {created.status === "pending_payment" ? <OfflinePaymentInline booking={created} onDone={close} /> : <Button onClick={close}>Done</Button>}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-[300px_1fr]">
            <div className="space-y-3">
              <Field label="Customer"><CustomerPicker value={customer} onChange={setCustomer} /></Field>
              <Field label="Branch"><Select value={branchId} onChange={(e) => { setBranchId(e.target.value); setRoomId(""); }}><option value="">Select…</option>{branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>
              <Field label="Room"><Select value={roomId} onChange={(e) => setRoomId(e.target.value)} disabled={!branchId}><option value="">Select…</option>{rooms.data?.filter((r) => r.layout_version).map((r) => <option key={r.id} value={r.id}>{r.number} · {r.name}</option>)}</Select></Field>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Type"><Select value={unit} onChange={(e) => setUnit(e.target.value as typeof unit)}>{BOOKING_UNITS.map((u) => <option key={u} value={u}>{UNIT_LABEL[u]}</option>)}</Select></Field>
                <Field label={UNIT_QTY[unit]}><Input type="number" min={1} max={UNIT_MAX[unit]} value={quantity} onChange={(e) => setQuantity(Math.max(1, Number(e.target.value) || 1))} /></Field>
                <Field label="Date"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
                {unit === "hour" ? <Field label="Start"><Input type="time" step={1800} value={time} onChange={(e) => setTime(e.target.value)} /></Field> : null}
              </div>
              <p className="text-xs text-muted-foreground">{formatRange(period.start, period.end, tz)} ({tz})</p>
              {parking ? <Field label="Vehicle number"><Input className="uppercase" placeholder="KL 07 AB 1234" maxLength={20} value={vehicle} onChange={(e) => setVehicle(e.target.value)} /></Field> : null}
              {quote.data && body ? <VoucherPicker compact vouchers={quote.data.vouchers} applied={voucher} currency={quote.data.currency} onApply={setVoucher} onRemove={() => setVoucher("")} /> : null}
              {quote.data && body ? <QuoteSummary quote={quote.data} /> : quote.error ? <p className="text-sm text-destructive">{quote.error instanceof ApiError ? quote.error.summary : "Could not price"}</p> : null}
              <Button className="w-full" disabled={!body || busy || !quote.data || (parking && !plate)} onClick={submit}>{busy ? <Loader2 className="animate-spin" /> : null} Create booking</Button>
            </div>
            <div className="space-y-2">
              {!room ? <div className="flex h-[50vh] items-center justify-center rounded-2xl border border-dashed text-sm text-muted-foreground">Choose a designed room or parking area to see its seats or bays.</div> : version.data ? (
                <>
                  <div className={`h-[55vh] rounded-2xl border bg-slate-50 p-2 transition-opacity ${stale ? "pointer-events-none opacity-50" : ""}`} data-testid="seat-map-frame" data-stale={stale ? "true" : "false"} aria-busy={stale}>
                    <SeatMap doc={version.data.document} stateOf={stateOf} onToggle={(oid) => { const s = byKey.get(oid); if (s && !stale) setSelected((c) => (c.includes(s.id) ? c.filter((x) => x !== s.id) : [...c, s.id])); }} />
                  </div>
                  <SeatLegend states={["available", "selected", "held", "occupied", "unavailable"]} />
                </>
              ) : <Skeleton className="h-[55vh]" />}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function OfflinePaymentInline({ booking, onDone }: { booking: Booking; onDone: () => void }) {
  const qc = useQueryClient();
  const [open, setOpen] = React.useState(true);
  return (
    <>
      <div className="flex gap-2"><Button onClick={() => setOpen(true)}><Banknote /> Record payment</Button><Button variant="outline" onClick={onDone}>Customer will pay online</Button></div>
      <OfflinePaymentDialog open={open} onOpenChange={setOpen} kind="booking" id={booking.id} amount={booking.total} currency={booking.currency} onDone={() => { qc.invalidateQueries({ queryKey: ["bookings"] }); onDone(); }} />
    </>
  );
}

export function BookingsPage() {
  const user = useAuth((s) => s.user);
  const t = useTableState({ ordering: "-starts_at" });
  const branches = useOptions<Branch>("branches");
  const list = useList<Booking>("bookings", t.query);
  const [viewing, setViewing] = React.useState<string | null>(null);
  const [creating, setCreating] = React.useState(false);
  const viewingRow = list.data?.results.find((b) => b.id === viewing);
  const viewingRef = viewingRow?.reference;
  const viewingStatus = viewingRow?.status;
  return (
    <>
      <PageHeader title="Bookings" description="Every reservation across your branches: online, at the desk and recurring." crumbs={[{ label: "Admin", to: "/admin" }, { label: "Bookings" }]}
        actions={can(user, "bookings.manage") ? <Button onClick={() => setCreating(true)}><Plus /> New booking</Button> : null} />
      <Toolbar>
        <SearchInput value={t.search} onChange={t.setSearch} placeholder="Reference, customer, seat…" />
        <Select className="sm:w-48" value={t.filters.branch ?? ""} onChange={(e) => t.setFilter("branch", e.target.value)} aria-label="Branch"><option value="">All branches</option>{branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>
        <Input type="date" className="sm:w-40" value={t.filters.date_from ?? ""} onChange={(e) => t.setFilter("date_from", e.target.value)} aria-label="From date" />
        <Input type="date" className="sm:w-40" value={t.filters.date_to ?? ""} onChange={(e) => t.setFilter("date_to", e.target.value)} aria-label="To date" />
        <FilterPills className="w-full pt-1" value={t.filters.status ?? ""} onChange={(v) => t.setFilter("status", v)}
          items={[{ value: "", label: "All", count: !t.filters.status ? list.data?.count : undefined }, { value: "confirmed", label: "Confirmed" }, { value: "pending_payment", label: "Awaiting payment" }, { value: "completed", label: "Completed" }, { value: "cancelled", label: "Cancelled" }, { value: "expired", label: "Expired" }]} />
      </Toolbar>
      <DataTable
        onRowClick={(b) => setViewing(b.id)} selectedId={viewing}
        data={list.data} isLoading={list.isLoading} error={list.error} page={t.page} pageSize={t.pageSize} onPageChange={t.setPage}
        ordering={t.ordering} onOrderingChange={t.setOrdering}
        empty={{ title: "No bookings", description: "Bookings made online or at the desk appear here." }}
        columns={[
          { key: "ref", header: "Reference", cell: (b) => <button className="font-mono text-[13px] text-primary hover:underline" onClick={() => setViewing(b.id)}>{b.reference}</button> },
          { key: "customer", header: "Customer", cell: (b) => <div className="flex items-center gap-3"><Avatar name={b.customer.full_name} className="h-9 w-9 text-xs" /><div className="min-w-0"><div className="truncate font-semibold">{b.customer.full_name}</div><div className="truncate text-xs text-muted-foreground">{b.customer.phone || b.customer.email}</div></div></div> },
          { key: "when", header: "When", sortKey: "starts_at", cell: (b) => <span className="whitespace-nowrap">{formatRange(b.starts_at, b.ends_at, b.branch_timezone)}</span> },
          { key: "seats", header: "Room & seats", cell: (b) => <span className="inline-flex rounded-full bg-primary/10 px-2.5 py-1 text-xs font-semibold text-primary">{b.items[0]?.room_number ? `${b.items[0].room_number} · ` : ""}{Array.from(new Set(b.items.map((i) => i.seat_number))).join(", ")}{b.vehicle_number ? ` · ${b.vehicle_number}` : ""}</span> },
          { key: "type", header: "Type", cell: (b) => UNIT_LABEL[b.duration_unit as BookingUnit] ?? titleCase(b.duration_unit) },
          { key: "total", header: "Total", sortKey: "total", cell: (b) => <span className="font-semibold tabular-nums">{formatMoney(b.total, b.currency)}</span> },
          { key: "status", header: "Status", cell: (b) => <div className="flex flex-col gap-1"><StatusBadge status={b.status} /><StatusBadge status={b.payment_status} /></div> },
        ]}
        rowActions={(b) => <Button variant="ghost" size="icon" onClick={() => setViewing(b.id)} aria-label={`View ${b.reference}`}><Eye /></Button>}
      />
      <Sheet open={!!viewing} onOpenChange={(o) => !o && setViewing(null)} eyebrow="Booking detail" title={viewingRef ?? "Booking"}
        badge={viewingStatus ? <StatusBadge status={viewingStatus} /> : null}>
        {viewing ? <BookingDetail id={viewing} onClose={() => setViewing(null)} /> : null}
      </Sheet>
      <NewBookingDialog open={creating} onOpenChange={setCreating} />
    </>
  );
}
