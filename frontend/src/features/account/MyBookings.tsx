import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CalendarPlus, CreditCard, FileText, LifeBuoy, Loader2, RefreshCw, Timer, XCircle } from "lucide-react";
import * as React from "react";
import { unitNoun } from "@/utils/units";
import { Link, useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { EmptyState } from "@/components/data-table";
import { DateChip, StatusBadge } from "@/components/page";
import { Tabs } from "@/components/tabs";
import { AccountHeading } from "@/layouts/AccountLayout";
import { PassQR } from "@/components/pass-qr";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useCheckout } from "@/features/checkout/useCheckout";
import { api, ApiError, downloadFile } from "@/services/api";
import type { Paginated } from "@/types/api";
import type { Booking, Pass, Payment } from "@/types/domain";
import { formatDateTime, formatMoney, formatRange, titleCase } from "@/utils/format";

export function useCountdown(until: string | null | undefined): string | null {
  const [now, setNow] = React.useState(Date.now());
  React.useEffect(() => {
    if (!until) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [until]);
  if (!until) return null;
  const ms = new Date(until).getTime() - now;
  if (ms <= 0) return "expired";
  const m = Math.floor(ms / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function AccountBackLink() {
  return <Link to="/account/bookings" className="inline-flex items-center gap-1 text-sm font-medium text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" /> My bookings</Link>;
}

export function MyBookingsPage() {
  const [when, setWhen] = React.useState<"upcoming" | "past">("upcoming");
  const q = useQuery({ queryKey: ["my-bookings", when], queryFn: () => api.get<Paginated<Booking>>("/my/bookings/", { when, ordering: when === "upcoming" ? "starts_at" : "-starts_at", page_size: 50 }) });
  return (
    <div>
      <AccountHeading title="My bookings" description="Every seat you've reserved, with passes, extensions and invoices." action={<Button asChild><Link to="/account/book"><CalendarPlus /> New booking</Link></Button>} />
      <Tabs value={when} onChange={setWhen} items={[{ value: "upcoming", label: "Upcoming" }, { value: "past", label: "Past" }]} />
      {q.isLoading ? <Skeleton className="h-40 rounded-3xl" /> : !q.data?.results.length ? (
        <Card><EmptyState title={when === "upcoming" ? "No upcoming bookings" : "No past bookings"} action={<Button asChild><Link to="/account/book">Find a seat</Link></Button>} /></Card>
      ) : (
        <div className="stagger-in space-y-3">{q.data.results.map((b) => <BookingRow key={b.id} b={b} />)}</div>
      )}
    </div>
  );
}

/** Upcoming-booking row: date chip, title, status, time · branch, "View details". */
export function BookingRow({ b }: { b: Booking }) {
  const seats = Array.from(new Set(b.items.map((i) => i.seat_number)));
  const room = b.items[0]?.room_name;
  return (
    <div className="lift flex flex-wrap items-center gap-4 rounded-3xl border bg-card p-4 shadow-tier1 sm:flex-nowrap sm:px-5">
      <DateChip iso={b.starts_at} timeZone={b.branch_timezone} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate font-semibold">{room ? `${room} · ` : ""}{b.vehicle_number ? "Bay" : "Seat"} {seats.join(", ")}{b.vehicle_number ? ` · ${b.vehicle_number}` : ""}</span>
          <StatusBadge status={b.status} />
        </div>
        <p className="mt-0.5 truncate text-sm text-muted-foreground">{formatRange(b.starts_at, b.ends_at, b.branch_timezone)} · {b.branch_name}</p>
      </div>
      <div className="flex items-center gap-3">
        <span className="hidden text-sm font-semibold sm:inline">{formatMoney(b.total, b.currency)}</span>
        <Button variant="outline" size="sm" asChild><Link to={`/account/bookings/${b.id}`}>View details</Link></Button>
      </div>
    </div>
  );
}

export function BookingDetailPage() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["my-booking", id], queryFn: () => api.get<Booking>(`/my/bookings/${id}/`) });
  const payments = useQuery({ queryKey: ["my-payments", "booking", id], queryFn: () => api.get<Paginated<Payment>>("/my/payments/", { payable_id: id }) });
  const passes = useQuery({ queryKey: ["my-passes"], queryFn: () => api.get<Pass[]>("/attendance/my-passes/"), enabled: q.data?.status === "confirmed" });
  const { pay, dialog } = useCheckout();
  const [cancelOpen, setCancelOpen] = React.useState(false);
  const [extendOpen, setExtendOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const countdown = useCountdown(q.data?.status === "pending_payment" ? q.data.hold_expires_at : null);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["my-booking", id] });
    qc.invalidateQueries({ queryKey: ["my-payments"] });
    qc.invalidateQueries({ queryKey: ["my-bookings"] });
    qc.invalidateQueries({ queryKey: ["my-passes"] });
  };

  if (q.isLoading) return <Skeleton className="h-80 rounded-3xl" />;
  const b = q.data;
  if (!b) return <Card><EmptyState title="Booking not found" /></Card>;
  const tz = b.branch_timezone;
  const pass = passes.data?.find((p) => p.kind === "booking" && p.id === b.id);

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      toast.success(ok);
      refresh();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.summary : "Something went wrong");
    } finally {
      setBusy(false);
    }
  };
  const payNow = async () => {
    const p = await pay("booking", b.id);
    if (p?.status === "captured") toast.success("Paid. Your booking is confirmed.");
    else if (p?.status === "refunded") toast.error("The seats were released before payment completed. You have been refunded.");
    refresh();
  };
  const child = async (path: "extend" | "renew", body: object) => {
    setBusy(true);
    try {
      const nb = await api.post<Booking>(`/my/bookings/${b.id}/${path}/`, body);
      if (nb.status === "pending_payment") await pay("booking", nb.id);
      toast.success(path === "extend" ? "Extension booked" : "Renewal booked");
      refresh();
      navigate(`/account/bookings/${nb.id}`);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.summary : "Something went wrong");
    } finally {
      setBusy(false);
      setExtendOpen(false);
    }
  };

  return (
    <div className="space-y-6">
      <AccountBackLink />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="paper-label">Booking detail</p>
          <h1 className="mt-1 font-mono text-3xl font-medium tracking-[-0.02em]">{b.reference}</h1>
          <p className="text-sm text-muted-foreground">{b.branch_name} · booked {formatDateTime(b.created_at, tz)}</p>
          {b.parent_reference ? <p className="text-sm text-muted-foreground">{titleCase(b.relation)} of <Link className="text-primary hover:underline" to={`/account/bookings/${b.parent}`}>{b.parent_reference}</Link></p> : null}
        </div>
        <div className="flex gap-2"><StatusBadge status={b.status} /><StatusBadge status={b.payment_status} /></div>
      </div>

      {b.status === "pending_payment" ? (
        <Card className="border-amber-200 bg-amber-50">
          <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
            <div className="flex items-center gap-2 text-sm"><Timer className="h-4 w-4 text-amber-600" />
              {countdown === "expired" ? "The hold has expired. Please book again." : <>Your {b.vehicle_number ? "bays are" : "seats are"} held for <b className="tabular-nums">{countdown}</b>. Pay to confirm.</>}
            </div>
            {countdown !== "expired" ? <Button onClick={payNow} data-testid="pay-now"><CreditCard /> Pay {formatMoney(b.total, b.currency)}</Button> : null}
          </CardContent>
        </Card>
      ) : null}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_300px]">
        <Card>
          <CardHeader><CardTitle className="text-lg">{b.vehicle_number ? "Bays and times" : "Seats and times"}</CardTitle><CardDescription>{b.vehicle_number ? `For vehicle ${b.vehicle_number} · times in ${tz}` : `Times in ${tz}`}</CardDescription></CardHeader>
          <CardContent className="space-y-2">
            {b.items.map((i) => (
              <div key={i.id} className="flex items-center justify-between gap-3 rounded-2xl bg-muted/50 px-4 py-3 text-sm">
                <div>
                  <div className="font-medium">{b.vehicle_number ? "Bay" : "Seat"} {i.seat_number} · {i.room_name} ({i.room_number})</div>
                  <div className="text-muted-foreground">{formatRange(i.starts_at, i.ends_at, tz)} · {i.category}</div>
                  {i.covered_by?.label ? <div className="text-xs text-emerald-700">Covered by {i.covered_by.label}</div> : null}
                </div>
                <div className="text-right">{formatMoney(Number(i.amount) - Number(i.discount) + Number(i.tax), b.currency)}</div>
              </div>
            ))}
            <div className="space-y-1 px-1 pt-3 text-sm">
              <div className="flex justify-between"><span>Subtotal</span><span>{formatMoney(b.subtotal, b.currency)}</span></div>
              {Number(b.discount_total) ? <div className="flex justify-between text-emerald-700"><span>Discount {b.promo ? `(${b.promo})` : ""}</span><span>− {formatMoney(b.discount_total, b.currency)}</span></div> : null}
              {Number(b.tax_total) ? <div className="flex justify-between"><span>Tax</span><span>{formatMoney(b.tax_total, b.currency)}</span></div> : null}
              <div className="flex justify-between border-t pt-2 text-base font-semibold"><span>Total</span><span>{formatMoney(b.total, b.currency)}</span></div>
            </div>
          </CardContent>
        </Card>
        <div className="space-y-4">
          {b.status === "confirmed" ? (
            <Card className="bg-primary/5">
              <CardHeader className="items-center pb-2 text-center"><CardTitle className="text-lg">Entry pass</CardTitle><CardDescription>Show this QR code at reception.</CardDescription></CardHeader>
              <CardContent className="flex flex-col items-center gap-2">
                {pass ? <div className="relative overflow-hidden rounded-3xl bg-white p-3 shadow-tier1"><PassQR token={pass.token} label={`Check-in pass for booking ${b.reference}`} /></div> : <Skeleton className="h-[220px] w-[220px]" />}
                <p className="font-mono text-sm font-medium">{b.reference}</p>
                {pass?.problem ? <p className="text-center text-xs text-muted-foreground">{pass.problem}</p> : null}
              </CardContent>
            </Card>
          ) : null}
          <Card>
            <CardContent className="space-y-2 p-4">
              {b.actions.can_extend ? <Button className="w-full" variant="outline" disabled={busy} onClick={() => setExtendOpen(true)}><CalendarPlus /> Extend</Button> : null}
              {b.actions.can_renew ? <Button className="w-full" variant="outline" disabled={busy} onClick={() => child("renew", {})}><RefreshCw /> Renew for another {b.quantity} {unitNoun(b.duration_unit, b.quantity)}</Button> : null}
              {b.actions.can_cancel ? <Button className="w-full" variant="outline" disabled={busy} onClick={() => setCancelOpen(true)}><XCircle /> Cancel booking</Button> : null}
              {payments.data?.results.filter((p) => p.invoice).map((p) => (
                <Button key={p.id} className="w-full" variant="ghost" onClick={() => downloadFile(`/invoices/${p.invoice!.id}/pdf/`, `${p.invoice!.number}.pdf`, { download: 1 }).catch(() => toast.error("Could not download the invoice"))}>
                  <FileText /> Invoice {p.invoice!.number}
                </Button>
              ))}
              <Button className="w-full" variant="ghost" asChild><Link to={`/account/support?booking=${b.id}`}><LifeBuoy /> Report a problem</Link></Button>
            </CardContent>
          </Card>
        </div>
      </div>
      <ConfirmDialog
        open={cancelOpen}
        onOpenChange={setCancelOpen}
        title="Cancel this booking?"
        description={b.status === "pending_payment" ? "The held seats will be released." : `You will be refunded ${b.actions.refund_percent_if_cancelled}% of what you paid, under the center's cancellation policy.`}
        pending={busy}
        onConfirm={() => act(() => api.post(`/my/bookings/${b.id}/cancel/`, { reason: "Cancelled by customer" }), "Booking cancelled").then(() => setCancelOpen(false))}
      />
      <ExtendDialog open={extendOpen} onOpenChange={setExtendOpen} unit={b.duration_unit === "custom" ? "hour" : b.duration_unit} busy={busy} onConfirm={(n) => child("extend", { quantity: n })} />
      {dialog}
    </div>
  );
}

function ExtendDialog({ open, onOpenChange, unit, busy, onConfirm }: { open: boolean; onOpenChange: (o: boolean) => void; unit: string; busy: boolean; onConfirm: (n: number) => void }) {
  const [n, setN] = React.useState(1);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm">
        <DialogHeader><DialogTitle>Extend booking</DialogTitle></DialogHeader>
        <label className="text-sm">Add {unitNoun(unit, 2)} directly after the current end, on the same seats:
          <Input type="number" min={1} max={unit === "hour" ? 12 : 12} value={n} onChange={(e) => setN(Math.max(1, Number(e.target.value) || 1))} className="mt-1" />
        </label>
        <DialogFooter><Button onClick={() => onConfirm(n)} disabled={busy}>{busy ? <Loader2 className="animate-spin" /> : null} Extend by {n} {unitNoun(unit, n)}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
