/**
 * Interactive 2D seat map drawn from a layout document (SVG: crisp, accessible, cheap on any device).
 * Seats are keyboard-focusable buttons; status colours come from the seat tokens in index.css.
 */
import * as React from "react";
import type { LayoutDocument, LayoutObject } from "@/editor/types";
import { cn } from "@/utils/cn";

export type MapSeatState = "available" | "selected" | "held" | "occupied" | "unavailable" | "mine" | "event" | "taken";

/**
 * Seat tiles from the Stitch design system: available = emerald tint with an emerald border,
 * booked = muted slate, being booked = amber tint with a dashed border, selected = solid primary + glow.
 */
const TILE: Record<MapSeatState, { fill: string; stroke: string; text: string; dash?: string }> = {
  available: { fill: "#F0FDF4", stroke: "hsl(var(--seat-available))", text: "hsl(var(--seat-available))" },
  selected: { fill: "hsl(var(--seat-selected))", stroke: "hsl(var(--seat-selected))", text: "#FFFFFF" },
  held: { fill: "#FFFBEB", stroke: "hsl(var(--seat-held))", text: "#B45309", dash: "6 4" },
  occupied: { fill: "#FEF2F2", stroke: "#FCA5A5", text: "#B91C1C" },
  taken: { fill: "#FEF2F2", stroke: "#FCA5A5", text: "#B91C1C" },
  unavailable: { fill: "#F1F5F9", stroke: "#E2E8F0", text: "#94A3B8" },
  mine: { fill: "#F5F3FF", stroke: "hsl(var(--seat-reserved))", text: "hsl(var(--seat-reserved))" },
  event: { fill: "#F5F3FF", stroke: "#C4B5FD", text: "#6D28D9" },
};

export const LEGEND: { state: MapSeatState; label: string }[] = [
  { state: "available", label: "Available" },
  { state: "selected", label: "Your selection" },
  { state: "held", label: "Being booked" },
  { state: "occupied", label: "Booked" },
  { state: "mine", label: "Yours" },
  { state: "unavailable", label: "Unavailable" },
];

const FILL: Partial<Record<LayoutObject["type"], string>> = {
  desk: "#e7d3b5", chair: "#cbd5e1", table: "#ead9bf", round_table: "#ead9bf", cabinet: "#d6d3d1",
  wall: "#334155", partition: "#94a3b8", window: "#bae6fd", door: "#fde68a",
};

export function SeatMap({
  doc,
  stateOf,
  onToggle,
  isSelectable,
  labelOf,
  className,
}: {
  doc: LayoutDocument;
  /** State of a seat object (by layout object id). */
  stateOf: (objectId: string) => MapSeatState;
  onToggle?: (objectId: string) => void;
  isSelectable?: (objectId: string) => boolean;
  labelOf?: (objectId: string) => string;
  className?: string;
}) {
  const { width, height } = doc.room;
  const [focus, setFocus] = React.useState<string | null>(null);
  return (
    <svg
      viewBox={`-10 -10 ${width + 20} ${height + 20}`}
      className={cn("h-full w-full select-none", className)}
      role="group"
      aria-label="Seat map"
      preserveAspectRatio="xMidYMid meet"
      data-testid="seat-map"
    >
      <rect x={0} y={0} width={width} height={height} fill="#fff" stroke="#0f172a" strokeWidth={Math.max(2, width / 300)} />
      {doc.objects.filter((o) => o.type !== "seat").map((o) => {
        const cx = o.x + o.width / 2;
        const cy = o.y + o.height / 2;
        const transform = o.rotation ? `rotate(${o.rotation} ${cx} ${cy})` : undefined;
        if (o.type === "label") {
          return <text key={o.id} x={cx} y={cy} textAnchor="middle" dominantBaseline="middle" fontSize={o.properties?.fontSize ?? 24} fill="#475569" transform={transform}>{o.label}</text>;
        }
        if (o.type === "round_table") return <ellipse key={o.id} cx={cx} cy={cy} rx={o.width / 2} ry={o.height / 2} fill={FILL.round_table} transform={transform} />;
        return <rect key={o.id} x={o.x} y={o.y} width={o.width} height={o.height} fill={FILL[o.type] ?? "#e2e8f0"} transform={transform} />;
      })}
      {doc.objects.filter((o) => o.type === "seat").map((o) => {
        const cx = o.x + o.width / 2;
        const cy = o.y + o.height / 2;
        const transform = o.rotation ? `rotate(${o.rotation} ${cx} ${cy})` : undefined;
        const state = stateOf(o.id);
        const selectable = !!onToggle && (isSelectable ? isSelectable(o.id) : state === "available" || state === "selected");
        const label = labelOf?.(o.id) ?? `Seat ${o.seatNumber} · ${state}`;
        const r = Math.min(o.width, o.height) * 0.15;
        return (
          <g
            key={o.id}
            transform={transform}
            role={onToggle ? "button" : undefined}
            tabIndex={selectable ? 0 : -1}
            aria-label={label}
            aria-pressed={onToggle ? state === "selected" : undefined}
            aria-disabled={onToggle ? !selectable : undefined}
            data-seat={o.seatNumber}
            data-state={state}
            className={cn("outline-none", selectable ? "cursor-pointer" : "cursor-not-allowed")}
            onClick={() => selectable && onToggle?.(o.id)}
            onKeyDown={(e) => {
              if (selectable && (e.key === "Enter" || e.key === " ")) {
                e.preventDefault();
                onToggle?.(o.id);
              }
            }}
            onFocus={() => setFocus(o.id)}
            onBlur={() => setFocus(null)}
          >
            <title>{label}</title>
            <g className="seat-tile">
            {/* Desk edge (front = local top) so orientation is visible */}
            <rect x={o.x + o.width * 0.08} y={o.y} width={o.width * 0.84} height={o.height * 0.18} rx={r / 2} fill="#CBD5E1" />
            {state === "selected" || focus === o.id ? (
              <rect x={o.x - o.width * 0.06} y={o.y + o.height * 0.2} width={o.width * 1.12} height={o.height * 0.86} rx={r * 1.4}
                fill="none" stroke={focus === o.id ? "#0F172A" : "rgba(29, 78, 216, 0.25)"} strokeWidth={Math.max(3, o.width * 0.08)} />
            ) : null}
            <rect
              x={o.x}
              y={o.y + o.height * 0.25}
              width={o.width}
              height={o.height * 0.75}
              rx={r}
              fill={TILE[state].fill}
              stroke={TILE[state].stroke}
              strokeWidth={Math.max(2, o.width * 0.035)}
              strokeDasharray={TILE[state].dash}
            />
            <text x={cx} y={o.y + o.height * 0.63} textAnchor="middle" dominantBaseline="middle" fontSize={Math.min(o.width, o.height) * 0.28} fill={TILE[state].text} fontWeight={700} pointerEvents="none">
              {o.seatNumber}
            </text>
            </g>
          </g>
        );
      })}
    </svg>
  );
}

export function SeatLegend({ states = LEGEND.map((l) => l.state) }: { states?: MapSeatState[] }) {
  return (
    <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
      {LEGEND.filter((l) => states.includes(l.state)).map((l) => (
        <span key={l.state} className="flex items-center gap-1.5">
          <span className="h-3.5 w-3.5 rounded-[4px] border-2" style={{ background: TILE[l.state].fill, borderColor: TILE[l.state].stroke, borderStyle: TILE[l.state].dash ? "dashed" : "solid" }} />
          {l.label}
        </span>
      ))}
    </div>
  );
}
