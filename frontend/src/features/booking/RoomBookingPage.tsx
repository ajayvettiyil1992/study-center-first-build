import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Box, CalendarClock, Car, Grid2x2, Loader2, Sparkles, Tag, Ticket, Zap } from "lucide-react";
import * as React from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { EmptyState } from "@/components/data-table";
import { Field } from "@/components/forms";
import { SeatLegend, SeatMap, type MapSeatState } from "@/components/seat-map";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { isBay, type LayoutDocument } from "@/editor/types";
import { useCheckout } from "@/features/checkout/useCheckout";
import { VoucherPicker } from "@/features/checkout/VoucherPicker";
import { api, ApiError } from "@/services/api";
import { useRoomLive } from "@/services/realtime";
import { useAuth } from "@/stores/auth";
import { LazyRoom3D, supportsWebGL } from "@/three/LazyRoom3D";
import type { SeatStatus } from "@/three/scene";
import type { PublicBranch } from "@/types/api";
import type { Booking, BookingUnit, Quote, RoomAvailability } from "@/types/domain";
import { cn } from "@/utils/cn";
import { formatMoney, formatRange, todayIn, zonedIso } from "@/utils/format";
import { MONTHS_IN, UNIT_LABEL, UNIT_MAX, UNIT_QTY, unitNoun } from "@/utils/units";

type Unit = BookingUnit;

/** What the room's floor takes, with the lowest price per unit (GET availability/rooms/{id}/booking-options/). */
interface BookingOptions {
  floor: { id: string; name: string };
  offered_units: Unit[];
  options: { unit: Unit; label: string; from_price: string; currency: string }[];
}

function addMonthsDate(date: string, months: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const idx = m - 1 + months;
  const year = y + Math.floor(idx / 12);
  const month = (idx % 12) + 1;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${String(month).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

function addDaysDate(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** The period the server will compute for this selection (it remains authoritative). */
export function periodFor(unit: Unit, date: string, time: string, quantity: number, tz: string): { start: string; end: string } {
  if (unit === "hour") {
    const start = zonedIso(date, time, tz);
    return { start, end: new Date(new Date(start).getTime() + quantity * 3_600_000).toISOString() };
  }
  const endDate = unit === "day" ? addDaysDate(date, quantity) : unit === "week" ? addDaysDate(date, 7 * quantity) : addMonthsDate(date, MONTHS_IN[unit] * quantity);
  return { start: zonedIso(date, "00:00", tz), end: zonedIso(endDate, "00:00", tz) };
}

function nextSlot(tz: string): { date: string; time: string } {
  const now = new Date(Date.now() + 30 * 60_000);
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(now).split(":").map(Number);
  let [h, m] = parts;
  m = m < 30 ? 30 : 0;
  if (m === 0) h += 1;
  if (h >= 24) return { date: todayIn(tz, 1), time: "09:00" };
  return { date: todayIn(tz, 0), time: `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}` };
}

const STATUS_TO_3D: Record<string, SeatStatus> = {
  available: "available", occupied: "occupied", held: "held", unavailable: "unavailable", mine: "mine", event: "occupied",
};

export function RoomBookingPage() {
  const { branchId = "", roomId = "" } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const qc = useQueryClient();
  const status = useAuth((s) => s.status);
  const fromAccount = (location.state as { via?: string } | null)?.via === "account" && status === "authenticated";
  // signed in, the token goes along: a space open to a list of people answers only them
  const viewer = useAuth((s) => s.user?.id ?? "anonymous");
  const branch = useQuery({ queryKey: ["public-branch", branchId, viewer], queryFn: () => api.get<PublicBranch>(`/public/branches/${branchId}/`) });
  const layout = useQuery({
    queryKey: ["public-room-layout", roomId, viewer],
    queryFn: () => api.get<{ room: { name: string; number: string; length: string; width: string; unit: string }; document: LayoutDocument; version_number: number }>(`/public/room-layouts/${roomId}/`),
    retry: false,
  });
  const options = useQuery({
    queryKey: ["booking-options", roomId, viewer],
    queryFn: () => api.get<BookingOptions>(`/availability/rooms/${roomId}/booking-options/`),
    retry: false,
  });
  const tz = branch.data?.timezone ?? "Asia/Kolkata";
  const [unit, setUnit] = React.useState<Unit>("hour");
  const offered = options.data?.options ?? [];
  // Start on a type the floor takes: hourly when it can, else the first one offered.
  React.useEffect(() => {
    if (!offered.length || offered.some((o) => o.unit === unit)) return;
    setUnit(offered[0].unit);
    setQuantity(offered[0].unit === "hour" ? 2 : 1);
  }, [offered, unit]);
  const initial = React.useMemo(() => nextSlot(tz), [tz]);
  const [date, setDate] = React.useState<string>("");
  const [time, setTime] = React.useState<string>("");
  const [quantity, setQuantity] = React.useState(2);
  const [repeatWeeks, setRepeatWeeks] = React.useState(1);
  const [promo, setPromo] = React.useState("");
  const [appliedPromo, setAppliedPromo] = React.useState("");
  const [selected, setSelected] = React.useState<string[]>([]); // seat ids
  const [vehicle, setVehicle] = React.useState("");
  const [vehicleError, setVehicleError] = React.useState("");
  // Open in 3D where there is room to turn it and the browser can draw it; phones keep the flat plan,
  // whose taps do not fight the page's scrolling
  const [view, setView] = React.useState<"2d" | "3d">(() =>
    typeof window !== "undefined" && window.matchMedia?.("(min-width: 1024px)").matches && supportsWebGL() ? "3d" : "2d");
  const [booking, setBooking] = React.useState(false);
  const { pay, dialog } = useCheckout();

  React.useEffect(() => {
    if (!date && branch.data) {
      setDate(initial.date);
      setTime(initial.time);
    }
  }, [branch.data, initial, date]);

  const period = date ? periodFor(unit, date, time || "09:00", quantity, tz) : null;
  const availability = useQuery({
    queryKey: ["availability", roomId, period?.start, period?.end],
    queryFn: () => api.get<RoomAvailability>(`/availability/rooms/${roomId}/`, { start: period!.start, end: period!.end }),
    enabled: !!period,
    placeholderData: keepPreviousData,
  });
  const live = useRoomLive(roomId, () => qc.invalidateQueries({ queryKey: ["availability", roomId] }));

  const seatsByKey = React.useMemo(() => new Map((availability.data?.seats ?? []).map((s) => [s.layout_key, s])), [availability.data]);
  const seatsById = React.useMemo(() => new Map((availability.data?.seats ?? []).map((s) => [s.id, s])), [availability.data]);

  // Drop selections that became unavailable (someone else booked them, or the time changed).
  React.useEffect(() => {
    setSelected((cur) => {
      const next = cur.filter((id) => seatsById.get(id)?.status === "available");
      if (next.length !== cur.length && cur.length) toast.info("A space you picked is no longer free at this time and was removed.");
      return next.length === cur.length ? cur : next;
    });
  }, [seatsById]);

  // `period.start` is the branch-local start as an absolute instant (midnight for day/week/month).
  const body = period && selected.length ? {
    seats: selected, start: period.start, duration_unit: unit, quantity,
    ...(unit === "hour" && repeatWeeks > 1 ? { recurrence: { frequency: "weekly", count: repeatWeeks } } : {}),
    ...(appliedPromo ? { promo_code: appliedPromo } : {}),
  } : null;

  const quote = useQuery({
    queryKey: ["quote", body],
    queryFn: () => api.post<Quote>("/quotes/", body),
    enabled: !!body && status === "authenticated",
    retry: false,
  });

  // While a new time window loads, the map still shows the previous window: don't let anyone pick from it.
  const stale = availability.isPlaceholderData || !availability.data;
  const toggle = (objectId: string) => {
    if (stale) return;
    const seat = seatsByKey.get(objectId);
    if (!seat) return;
    setSelected((cur) => (cur.includes(seat.id) ? cur.filter((x) => x !== seat.id) : [...cur, seat.id]));
  };
  const stateOf = (objectId: string): MapSeatState => {
    const seat = seatsByKey.get(objectId);
    if (!seat) return "unavailable";
    if (selected.includes(seat.id)) return "selected";
    return seat.status === "event" ? "occupied" : seat.status;
  };

  // A parking bay is booked for one vehicle: its number goes on the booking and the check-in pass
  const bayKeys = React.useMemo(() => new Set((layout.data?.document.objects ?? []).filter(isBay).map((o) => o.id)), [layout.data]);
  const parking = bayKeys.size > 0;
  const noun = parking ? "bay" : "seat";
  const nouns = selected.length > 1 ? `${noun}s` : noun;
  const needsVehicle = selected.some((id) => bayKeys.has(seatsById.get(id)?.layout_key ?? ""));

  const confirm = async () => {
    if (!body) return;
    if (status !== "authenticated") {
      navigate("/login", { state: { from: location.pathname } });
      return;
    }
    const plate = vehicle.trim().replace(/\s+/g, " ").toUpperCase();
    if (needsVehicle && !plate) {
      setVehicleError("Add the vehicle number for the bay");
      document.getElementById("b-vehicle")?.focus();
      return;
    }
    setBooking(true);
    try {
      const b = await api.post<Booking>("/my/bookings/", needsVehicle ? { ...body, vehicle_number: plate } : body);
      qc.invalidateQueries({ queryKey: ["availability", roomId] });
      if (b.status === "pending_payment") {
        const payment = await pay("booking", b.id);
        if (payment?.status === "captured") toast.success(`Payment received. Your ${noun} ${selected.length > 1 ? "are" : "is"} booked.`);
        else if (payment?.status === "refunded") toast.error(`The ${noun} was taken before your payment completed. You have been refunded in full.`);
        else toast.info(`Your ${nouns} ${selected.length > 1 ? "are" : "is"} held for a few minutes. Complete the payment from your booking.`);
      } else {
        toast.success("Booked! No payment needed.");
      }
      navigate(`/account/bookings/${b.id}`);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.summary : "Booking failed");
      qc.invalidateQueries({ queryKey: ["availability", roomId] });
    } finally {
      setBooking(false);
    }
  };

  if (branch.isLoading || layout.isLoading) return <div className="container py-10"><Skeleton className="h-[60vh]" /></div>;
  const room = branch.data?.floors?.flatMap((f) => f.rooms).find((r) => r.id === roomId);
  if (!branch.data || !room) return <div className="container py-10"><Card><EmptyState title="Room not found" description="It may no longer be open for bookings." /></Card></div>;

  const doc = layout.data?.document;
  const seatStatus3d = Object.fromEntries((availability.data?.seats ?? []).map((s) => [s.layout_key, selected.includes(s.id) ? "selected" : STATUS_TO_3D[s.status] ?? "unavailable"])) as Record<string, SeatStatus>;
  const selectedSeats = selected.map((id) => seatsById.get(id)).filter(Boolean);
  const counts = availability.data?.counts ?? {};
  const hours = branch.data.operating_hours ?? [];

  const bookLabel = status !== "authenticated" ? "Sign in to book" : quote.data && Number(quote.data.total) === 0 ? "Book now" : quote.data ? `Book & pay ${formatMoney(quote.data.total, quote.data.currency)}` : "Book";
  const bookDisabled = !body || booking || (status === "authenticated" && (!quote.data || !!quote.error));

  return (
    <div className="pb-28 lg:pb-12">
      {/* Header band */}
      <div className="border-b bg-card/60">
        <div className="container py-6">
          {/* Started from the account: the seat screen needs the full width, so the way back is spelled out instead */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Link to={fromAccount ? `/account/book/${branchId}` : `/centers/${branchId}`} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" /> {branch.data.name}</Link>
            {fromAccount ? <Link to="/account" className="text-sm font-medium text-primary hover:underline">Back to my account</Link> : null}
          </div>
          <div className="mt-2 flex flex-wrap items-end justify-between gap-3">
            <div>
              <h1 className="text-3xl font-medium tracking-headline sm:text-4xl">{room.name}</h1>
              <p className="mt-1 text-sm text-muted-foreground">{options.data ? `${options.data.floor.name} · ` : ""}{parking ? "Area" : "Room"} {room.number} · {room.seat_count} {noun}s · times shown in {tz}</p>
            </div>
            <span className={cn("inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-sm font-medium",
              live === "live" ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-border bg-muted text-muted-foreground")}>
              <span className={cn("h-2 w-2 rounded-full", live === "live" ? "animate-pulse bg-emerald-500 motion-safe-pulse" : "bg-muted-foreground")} />
              {live === "live" ? "Live availability" : live === "connecting" ? "Connecting…" : "Offline: refreshing manually"}
            </span>
          </div>
        </div>
      </div>

      <div className="container mt-6 grid grid-cols-1 gap-6 lg:grid-cols-[300px_minmax(0,1fr)] xl:grid-cols-[300px_minmax(0,1fr)_340px]">
        {/* 1. When */}
        <Card className="h-fit">
          <CardHeader><CardTitle className="flex items-center gap-2 text-base"><span className="flex h-8 w-8 items-center justify-center rounded-full bg-primary/10 text-primary"><CalendarClock className="h-4 w-4" /></span> When</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            {options.isLoading ? <Skeleton className="h-24 rounded-2xl" /> : options.data && !offered.length ? (
              <p className="rounded-2xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900" data-testid="no-booking-types">
                {options.data.floor.name} is not taking bookings yet: no booking type has a price.
              </p>
            ) : (
              <div className="grid grid-cols-2 gap-1 rounded-2xl bg-muted p-1" role="radiogroup" aria-label="Booking type" data-testid="booking-types">
                {offered.map((o) => (
                  <button key={o.unit} type="button" role="radio" aria-checked={unit === o.unit}
                    onClick={() => { setUnit(o.unit); setQuantity(o.unit === "hour" ? 2 : 1); }}
                    className={cn("flex flex-col items-center rounded-2xl px-3 py-2 text-xs font-medium leading-tight transition-colors", unit === o.unit ? "bg-card text-primary shadow-tier1" : "text-muted-foreground hover:text-foreground")}>
                    {UNIT_LABEL[o.unit]}
                    <span className="mt-0.5 text-[11px] font-normal opacity-80">from {formatMoney(o.from_price, o.currency)}/{unitNoun(o.unit)}</span>
                  </button>
                ))}
              </div>
            )}
            <Field label={unit === "hour" ? "Date" : "Start date"} htmlFor="b-date">
              <Input id="b-date" type="date" value={date} min={todayIn(tz)} onChange={(e) => setDate(e.target.value)} />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              {unit === "hour" ? (
                <Field label="Start time" htmlFor="b-time">
                  <Input id="b-time" type="time" step={1800} value={time} onChange={(e) => setTime(e.target.value)} />
                </Field>
              ) : null}
              <Field label={UNIT_QTY[unit]} htmlFor="b-qty">
                <Input id="b-qty" type="number" min={1} max={UNIT_MAX[unit]} value={quantity} onChange={(e) => setQuantity(Math.min(UNIT_MAX[unit], Math.max(1, Number(e.target.value) || 1)))} />
              </Field>
            </div>
            {unit === "hour" ? (
              <Field label="Repeat weekly" hint="Same time every week" htmlFor="b-repeat">
                <Select id="b-repeat" value={repeatWeeks} onChange={(e) => setRepeatWeeks(Number(e.target.value))}>
                  {[1, 2, 3, 4, 6, 8, 12].map((n) => <option key={n} value={n}>{n === 1 ? "No" : `${n} weeks`}</option>)}
                </Select>
              </Field>
            ) : null}
            {period ? (
              <p className="inline-flex w-full items-center gap-2 rounded-full bg-primary/10 px-3 py-2 text-xs font-semibold text-primary">
                <CalendarClock className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{formatRange(period.start, period.end, tz)}{repeatWeeks > 1 && unit === "hour" ? ` · ×${repeatWeeks} weeks` : ""}</span>
              </p>
            ) : null}
            {hours.length ? (
              <details className="rounded-xl border px-3 py-2 text-xs text-muted-foreground">
                <summary className="cursor-pointer font-medium text-foreground">Opening hours</summary>
                <ul className="mt-2 space-y-0.5">{hours.map((h) => <li key={h.weekday} className="flex justify-between"><span>{["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"][h.weekday]}</span><span>{h.is_closed ? "Closed" : `${h.opens_at?.slice(0, 5)}–${h.closes_at?.slice(0, 5)}`}</span></li>)}</ul>
              </details>
            ) : null}
          </CardContent>
        </Card>

        {/* 2. Floor plan */}
        <Card className="min-w-0">
          <CardContent className="space-y-4 p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex gap-1 rounded-full bg-muted p-1">
                <button type="button" onClick={() => setView("2d")} aria-pressed={view === "2d"} className={cn("inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold", view === "2d" ? "bg-card text-primary shadow-tier1" : "text-muted-foreground")}><Grid2x2 className="h-3.5 w-3.5" /> Floor plan</button>
                <button type="button" onClick={() => setView("3d")} aria-pressed={view === "3d"} disabled={!doc} className={cn("inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold disabled:opacity-50", view === "3d" ? "bg-card text-primary shadow-tier1" : "text-muted-foreground")}><Box className="h-3.5 w-3.5" /> 3D view</button>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs font-medium">
                {availability.isFetching ? <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" /> : null}
                <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-emerald-700">{counts.available ?? 0} available</span>
                <span className="rounded-full bg-red-50 px-2.5 py-1 text-red-700">{(counts.occupied ?? 0) + (counts.event ?? 0)} booked</span>
                <span className="rounded-full bg-amber-50 px-2.5 py-1 text-amber-700">{counts.held ?? 0} being booked</span>
              </div>
            </div>
            {!doc ? (
              <EmptyState title="No seat map published for this room yet" description="Please contact the center to book." />
            ) : view === "2d" ? (
              <div className={cn("bg-dots h-[56vh] min-h-[340px] rounded-2xl border bg-muted/40 p-3 transition-opacity", stale && "pointer-events-none opacity-50")} aria-busy={stale} data-testid="seat-map-frame" data-stale={stale ? "true" : "false"}>
                <SeatMap doc={doc} stateOf={stateOf} onToggle={toggle} labelOf={(id) => {
                  const s = seatsByKey.get(id);
                  return s ? `${parking ? "Bay" : "Seat"} ${s.seat_number}, ${s.category_name}${s.has_power_socket ? ", power socket" : ""}: ${selected.includes(s.id) ? "selected" : s.status}` : parking ? "Bay" : "Seat";
                }} />
              </div>
            ) : (
              <div className={cn("h-[56vh] min-h-[340px] transition-opacity", stale && "pointer-events-none opacity-50")} aria-busy={stale}>
                <LazyRoom3D doc={doc} seatStatus={seatStatus3d} onSeatClick={(id) => {
                  const s = seatsByKey.get(id);
                  if (s && (s.status === "available" || selected.includes(s.id))) toggle(id);
                }} />
              </div>
            )}
            <SeatLegend />
          </CardContent>
        </Card>

        {/* 3. Your booking (sticky) */}
        <div className="lg:col-span-2 xl:col-span-1">
          <Card className="shadow-tier2 xl:sticky xl:top-24">
            <CardHeader className="pb-3"><CardTitle className="flex items-center gap-2 text-base"><span className="flex h-8 w-8 items-center justify-center rounded-full bg-primary/10 text-primary"><Ticket className="h-4 w-4" /></span> Your booking</CardTitle></CardHeader>
            <CardContent className="space-y-4">
              {!selectedSeats.length ? (
                <div className="rounded-2xl border border-dashed p-4 text-center text-sm text-muted-foreground">Pick one or more green {noun}s {view === "3d" ? (parking ? "in the car park" : "in the room") : "on the plan"}.</div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {selectedSeats.map((s) => (
                    <span key={s!.id} className="inline-flex items-center gap-1.5 rounded-full border-[1.5px] border-primary bg-primary/10 py-1 pl-3 pr-1 text-xs font-semibold text-primary">
                      {s!.seat_number} · {s!.category_name}{s!.has_power_socket ? <Zap className="h-3 w-3" /> : null}
                      <button className="flex h-5 w-5 items-center justify-center rounded-full hover:bg-primary/15" onClick={() => setSelected((c) => c.filter((x) => x !== s!.id))} aria-label={`Remove ${noun} ${s!.seat_number}`}>×</button>
                    </span>
                  ))}
                </div>
              )}
              {needsVehicle ? (
                <Field label="Vehicle number" htmlFor="b-vehicle" error={vehicleError || undefined} hint={vehicleError ? undefined : "Shown on your pass at the gate"}>
                  <div className="relative">
                    <Car className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                    <Input id="b-vehicle" className="pl-9 uppercase" placeholder="KL 07 AB 1234" maxLength={20} autoComplete="off" value={vehicle}
                      aria-invalid={!!vehicleError} onChange={(e) => { setVehicle(e.target.value); setVehicleError(""); }} />
                  </div>
                </Field>
              ) : null}
              {status !== "authenticated" ? (
                <p className="text-sm text-muted-foreground">Sign in to see the price and book.</p>
              ) : quote.isFetching && !quote.data ? (
                <Skeleton className="h-24" />
              ) : quote.error ? (
                <p role="alert" className="rounded-xl border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">{quote.error instanceof ApiError ? quote.error.summary : "Could not price this booking."}</p>
              ) : quote.data && body ? (
                <QuoteSummary quote={quote.data} />
              ) : null}
              {quote.data ? (
                <VoucherPicker vouchers={quote.data.vouchers} applied={appliedPromo} currency={quote.data.currency}
                  onApply={(code) => { setPromo(code); setAppliedPromo(code); }} onRemove={() => { setPromo(""); setAppliedPromo(""); }} />
              ) : null}
              {selectedSeats.length && status === "authenticated" ? (
                <div className="flex gap-2">
                  <div className="relative flex-1">
                    <Tag className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                    <Input className="pl-9 uppercase" placeholder="Promo code" value={promo} onChange={(e) => setPromo(e.target.value)} aria-label="Promo code" />
                  </div>
                  <Button variant="outline" onClick={() => setAppliedPromo(promo.trim())} disabled={promo.trim() === appliedPromo}>Apply</Button>
                </div>
              ) : null}
              <Button className="hidden w-full lg:inline-flex" size="lg" disabled={bookDisabled} onClick={confirm} data-testid="book-button">
                {booking ? <Loader2 className="animate-spin" /> : <Sparkles />} {bookLabel}
              </Button>
              {quote.data ? <p className="text-center text-xs text-muted-foreground">{parking ? "Bays" : "Seats"} are held for {quote.data.hold_minutes} minutes while you pay.</p> : null}
            </CardContent>
          </Card>
        </div>
      </div>

      {/* Mobile reservation bar (Stitch "floating bar") */}
      <div className="fixed inset-x-0 bottom-0 z-30 border-t bg-card/95 p-3 shadow-tier3 backdrop-blur lg:hidden">
        <div className="container flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <div className="truncate text-xs text-muted-foreground">{selectedSeats.length ? `${selectedSeats.length} ${nouns}: ${selectedSeats.map((s) => s!.seat_number).join(", ")}` : `No ${noun} selected`}</div>
            <div className="text-lg font-medium">{quote.data ? formatMoney(quote.data.total, quote.data.currency) : "—"}</div>
          </div>
          <Button size="lg" disabled={bookDisabled} onClick={confirm} data-testid="book-button-mobile">
            {booking ? <Loader2 className="animate-spin" /> : null} {status !== "authenticated" ? "Sign in" : "Book"}
          </Button>
        </div>
      </div>
      {dialog}
    </div>
  );
}

export function QuoteSummary({ quote }: { quote: Quote }) {
  const covered = quote.lines.filter((l) => l.covered_by).length;
  return (
    <div className="space-y-1.5 rounded-2xl bg-muted/60 p-4 text-sm" data-testid="quote">
      {covered ? <p className="flex items-center gap-1 text-emerald-700"><Sparkles className="h-3.5 w-3.5" /> {covered} of {quote.lines.length} covered by your membership</p> : null}
      <Row label={`Subtotal (${quote.lines.length} line${quote.lines.length === 1 ? "" : "s"})`} value={formatMoney(quote.subtotal, quote.currency)} />
      {Number(quote.discount) > 0 ? <Row label={`Discount${quote.promo ? ` (${quote.promo.code})` : ""}`} value={`− ${formatMoney(quote.discount, quote.currency)}`} className="text-emerald-700" /> : null}
      {Number(quote.tax) > 0 ? <Row label="Tax" value={formatMoney(quote.tax, quote.currency)} /> : null}
      <Row label="Total" value={formatMoney(quote.total, quote.currency)} className="border-t pt-1 text-base font-semibold" />
    </div>
  );
}

function Row({ label, value, className }: { label: string; value: string; className?: string }) {
  return <div className={cn("flex justify-between", className)}><span>{label}</span><span>{value}</span></div>;
}
