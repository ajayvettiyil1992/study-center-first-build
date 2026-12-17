/**
 * Interactive 2D seat map drawn from a layout document (SVG: crisp, accessible, cheap on any device).
 * Seats are keyboard-focusable buttons; status colours come from the seat tokens in index.css.
 */
import * as React from "react";
import { cabinGeometry } from "@/editor/cabin";
import { BentSvg, FloorSvg, viewBoxOf } from "@/editor/svgFloor";
import { isBay, isBookable, type LayoutDocument, type LayoutObject } from "@/editor/types";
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
  lane: "#9aa1ab", pillar: "#64748b",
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
  const [focus, setFocus] = React.useState<string | null>(null);
  const parking = doc.objects.some(isBay);
  return (
    <svg
      viewBox={viewBoxOf(doc)}
      className={cn("h-full w-full select-none", className)}
      role="group"
      aria-label={parking ? "Parking plan" : "Seat map"}
      preserveAspectRatio="xMidYMid meet"
      data-testid="seat-map"
    >
      <FloorSvg doc={doc} fill={parking ? "#E5E7EB" : "#fff"} />
      {doc.objects.filter((o) => !isBookable(o)).map((o) => {
        if (o.properties?.bend) return <BentSvg key={o.id} o={o} color={FILL[o.type] ?? "#94a3b8"} dash={o.type === "partition" ? "12 8" : undefined} />;
        const cx = o.x + o.width / 2;
        const cy = o.y + o.height / 2;
        const transform = o.rotation ? `rotate(${o.rotation} ${cx} ${cy})` : undefined;
        if (o.type === "label") {
          return <text key={o.id} x={cx} y={cy} textAnchor="middle" dominantBaseline="middle" fontSize={o.properties?.fontSize ?? 24} fill="#475569" transform={transform}>{o.label}</text>;
        }
        if (o.type === "round_table") return <ellipse key={o.id} cx={cx} cy={cy} rx={o.width / 2} ry={o.height / 2} fill={FILL.round_table} transform={transform} />;
        if (o.type === "lane") {
          const along = o.width >= o.height;
          return (
            <g key={o.id} transform={transform}>
              <rect x={o.x} y={o.y} width={o.width} height={o.height} fill={FILL.lane} />
              <line x1={along ? o.x : cx} y1={along ? cy : o.y} x2={along ? o.x + o.width : cx} y2={along ? cy : o.y + o.height}
                stroke="#F8FAFC" strokeWidth={Math.min(o.width, o.height) * 0.025} strokeDasharray={`${Math.max(o.width, o.height) * 0.04} ${Math.max(o.width, o.height) * 0.03}`} />
            </g>
          );
        }
        return <rect key={o.id} x={o.x} y={o.y} width={o.width} height={o.height} fill={FILL[o.type] ?? "#e2e8f0"} transform={transform} />;
      })}
      {doc.objects.filter(isBookable).map((o) => {
        const cx = o.x + o.width / 2;
        const cy = o.y + o.height / 2;
        const transform = o.rotation ? `rotate(${o.rotation} ${cx} ${cy})` : undefined;
        const state = stateOf(o.id);
        const selectable = !!onToggle && (isSelectable ? isSelectable(o.id) : state === "available" || state === "selected");
        const bay = isBay(o);
        const label = labelOf?.(o.id) ?? `${bay ? "Bay" : "Seat"} ${o.seatNumber} · ${state}`;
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
            {bay ? (
              <BayTile o={o} state={state} focused={focus === o.id} />
            ) : (
            <SeatTile o={o} state={state} focused={focus === o.id} />
            )}
          </g>
        );
      })}
    </svg>
  );
}

/**
 * A study seat: a desk edge at the front (local top) so its direction shows, and the seat's state
 * below it. A cabin seat adds its panels and door, with the tile inside.
 */
function SeatTile({ o, state, focused }: { o: LayoutObject; state: MapSeatState; focused: boolean }) {
  const cabin = cabinGeometry(o);
  const b = cabin ? { x: o.x + cabin.inner.x, y: o.y + cabin.inner.y, width: cabin.inner.width, height: cabin.inner.height } : o;
  const r = Math.min(b.width, b.height) * 0.15;
  const at = (p: { x: number; y: number }) => `${o.x + p.x} ${o.y + p.y}`;
  return (
    <g className="seat-tile">
      {cabin ? (
        <>
          <rect x={o.x} y={o.y} width={o.width} height={o.height} fill="#F8FAFC" />
          {cabin.panels.map((p, i) => <rect key={i} x={o.x + p.x} y={o.y + p.y} width={p.width} height={p.height} fill="#475569" />)}
          {cabin.door.leaf ? (
            <>
              <path d={`M${at(cabin.door.leaf.hinge)} L${at(cabin.door.leaf.open)}`} stroke="#B45309" strokeWidth={2} fill="none" />
              <path d={`M${cabin.door.leaf.arc.map(at).join(" L")}`} stroke="#B45309" strokeWidth={1} strokeDasharray="4 3" fill="none" />
            </>
          ) : null}
        </>
      ) : null}
      {/* Desk edge (front = local top) so orientation is visible */}
      <rect x={b.x + b.width * 0.08} y={b.y} width={b.width * 0.84} height={b.height * 0.18} rx={r / 2} fill="#CBD5E1" />
      {state === "selected" || focused ? (
        <rect x={b.x - b.width * 0.06} y={b.y + b.height * 0.2} width={b.width * 1.12} height={b.height * 0.86} rx={r * 1.4}
          fill="none" stroke={focused ? "#0F172A" : "rgba(29, 78, 216, 0.25)"} strokeWidth={Math.max(3, b.width * 0.08)} />
      ) : null}
      <rect
        x={b.x}
        y={b.y + b.height * 0.25}
        width={b.width}
        height={b.height * 0.75}
        rx={r}
        fill={TILE[state].fill}
        stroke={TILE[state].stroke}
        strokeWidth={Math.max(2, b.width * 0.035)}
        strokeDasharray={TILE[state].dash}
      />
      <text x={b.x + b.width / 2} y={b.y + b.height * 0.63} textAnchor="middle" dominantBaseline="middle" fontSize={Math.min(b.width, b.height) * 0.28} fill={TILE[state].text} fontWeight={700} pointerEvents="none">
        {o.seatNumber}
      </text>
    </g>
  );
}

/**
 * A parking bay: painted lines down both sides and across the back, open at the front (its local top)
 * onto the lane, and the bay's state filling the space between them.
 */
function BayTile({ o, state, focused }: { o: LayoutObject; state: MapSeatState; focused: boolean }) {
  const t = TILE[state];
  const line = Math.max(3, Math.min(o.width, o.height) * 0.035);
  const inset = line * 1.6;
  const r = Math.min(o.width, o.height) * 0.08;
  const bike = o.properties?.vehicle === "two_wheeler";
  const turn = ((o.rotation % 360) + 360) % 360;
  const upsideDown = turn > 90 && turn < 270;
  return (
    <g className="seat-tile">
      <rect x={o.x} y={o.y} width={o.width} height={o.height} fill="transparent" />
      <rect x={o.x + inset} y={o.y + inset} width={o.width - inset * 2} height={o.height - inset * 2} rx={r}
        fill={t.fill} stroke={focused ? "#0F172A" : t.stroke} strokeWidth={focused ? line * 1.4 : line * 0.7} strokeDasharray={t.dash} />
      <path d={`M${o.x + line / 2} ${o.y} V${o.y + o.height - line / 2} H${o.x + o.width - line / 2} V${o.y}`} fill="none" stroke="#FFFFFF" strokeWidth={line} />
      {bike ? null : <rect x={o.x + o.width * 0.28} y={o.y + o.height * 0.84} width={o.width * 0.44} height={o.height * 0.03} rx={o.height * 0.012} fill="#EAB308" />}
      <text x={o.x + o.width / 2} y={o.y + o.height * 0.45} textAnchor="middle"
        // a bay turned to face down the page keeps its number upright
        transform={upsideDown ? `rotate(180 ${o.x + o.width / 2} ${o.y + o.height * 0.45})` : undefined} dominantBaseline="middle" fontSize={Math.min(o.width * 0.3, o.height * 0.14)}
        fill={t.text} fontWeight={700} pointerEvents="none">
        {o.seatNumber}
      </text>
    </g>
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
