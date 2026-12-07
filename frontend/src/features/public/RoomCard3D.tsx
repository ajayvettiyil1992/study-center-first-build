import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Box } from "lucide-react";
import * as React from "react";
import { Link, useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { LayoutDocument } from "@/editor/types";
import { api } from "@/services/api";
import { useAuth } from "@/stores/auth";
import { LazyRoom3D } from "@/three/LazyRoom3D";
import type { SeatStatus } from "@/three/scene";
import type { PublicRoom } from "@/types/api";
import type { RoomAvailability } from "@/types/domain";
import { cn } from "@/utils/cn";
import { FROM_ACCOUNT, useInAccount } from "./venue-base";

const STATUS_TO_3D: Record<string, SeatStatus> = {
  available: "available", occupied: "occupied", held: "held", unavailable: "unavailable", mine: "mine", event: "occupied",
};

/** True once the element has come near the viewport, so a page of cards doesn't open every WebGL view at once. */
function useNearViewport<T extends Element>(): [React.RefObject<T>, boolean] {
  const ref = React.useRef<T>(null);
  const [near, setNear] = React.useState(false);
  React.useEffect(() => {
    const el = ref.current;
    if (!el || near) return;
    if (typeof IntersectionObserver === "undefined") return setNear(true);
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        setNear(true);
        io.disconnect();
      }
    }, { rootMargin: "200px" });
    io.observe(el);
    return () => io.disconnect();
  }, [near]);
  return [ref, near];
}

/** A room as a card with its own 3D render, seats coloured for the next hour; click a seat or the button to book. */
export function RoomCard3D({ r, branchId, floor }: { r: PublicRoom; branchId: string; floor?: string }) {
  const inAccount = useInAccount();
  const navigate = useNavigate();
  const [ref, near] = useNearViewport<HTMLDivElement>();
  const parking = r.category === "parking";
  const to = `/centers/${branchId}/rooms/${r.id}`;
  const state = inAccount ? FROM_ACCOUNT : undefined;

  const [period] = React.useState(() => {
    const start = new Date();
    return { start: start.toISOString(), end: new Date(start.getTime() + 3_600_000).toISOString() };
  });
  // signed in, the token goes along: a space open to a list of people answers only them
  const viewer = useAuth((s) => s.user?.id ?? "anonymous");
  const layout = useQuery({
    queryKey: ["public-room-layout", r.id, viewer],
    queryFn: () => api.get<{ document: LayoutDocument }>(`/public/room-layouts/${r.id}/`),
    enabled: near && r.has_seat_map,
    retry: false,
    staleTime: 5 * 60_000,
  });
  const availability = useQuery({
    queryKey: ["availability", r.id, "card", period.start],
    queryFn: () => api.get<RoomAvailability>(`/availability/rooms/${r.id}/`, period),
    enabled: near && r.has_seat_map,
    retry: false,
    refetchInterval: 60_000,
  });
  const seatStatus = React.useMemo(
    () => Object.fromEntries((availability.data?.seats ?? []).map((s) => [s.layout_key, STATUS_TO_3D[s.status] ?? "unavailable"])) as Record<string, SeatStatus>,
    [availability.data],
  );
  const free = availability.data?.counts.available;
  const doc = layout.data?.document;

  return (
    <article className="lift flex flex-col overflow-hidden rounded-3xl border bg-card shadow-tier1" data-testid="room-card-3d">
      <div ref={ref} className="relative h-64 overflow-hidden border-b bg-gradient-to-b from-[#f5f4f0] to-[#e8e6e0]">
        {!r.has_seat_map ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-sm text-muted-foreground">
            <Box className="h-6 w-6" />
            {parking ? "Parking plan" : "Seat map"} not published yet
          </div>
        ) : doc ? (
          <LazyRoom3D
            doc={doc}
            seatStatus={seatStatus}
            initialView="perspective"
            controls={false}
            className="min-h-0 rounded-none"
            onSeatClick={() => navigate(to, { state })}
          />
        ) : layout.isError ? (
          <div className="flex h-full items-center justify-center text-sm text-muted-foreground">Couldn't load the 3D view.</div>
        ) : (
          <Skeleton className="h-full w-full rounded-none" />
        )}
        {r.has_seat_map && free !== undefined ? (
          <span className={cn("absolute left-3 top-3 rounded-full px-2.5 py-1 text-xs font-semibold shadow-tier1", free > 0 ? "bg-emerald-100 text-emerald-700" : "bg-rose-100 text-rose-700")}>
            {free} free next hour
          </span>
        ) : null}
      </div>
      <div className="flex flex-1 flex-col p-5">
        <h3 className="font-semibold leading-tight">{r.name}</h3>
        <p className="text-sm text-muted-foreground">
          {floor ? `${floor} · ` : ""}{parking ? "Area" : "Room"} {r.number} · {r.seat_count} {parking ? "bays" : "seats"} · {Number(r.length)} × {Number(r.width)} {r.unit}
        </p>
        <div className="mt-auto pt-4">
          {r.has_seat_map ? (
            <Button className="w-full rounded-xl" asChild><Link to={to} state={state}>{parking ? "Book a bay" : "Book a seat"} <ArrowRight /></Link></Button>
          ) : (
            <p className="rounded-xl bg-muted/60 px-3 py-2 text-xs text-muted-foreground">Contact the center to book.</p>
          )}
        </div>
      </div>
    </article>
  );
}
