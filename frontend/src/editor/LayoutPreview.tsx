import { cabinGeometry } from "./cabin";
import { BentSvg, FloorSvg, viewBoxOf } from "./svgFloor";
import { isBookable, type LayoutDocument, type LayoutObject } from "./types";

const FILL: Partial<Record<LayoutObject["type"], string>> = {
  desk: "#e7d3b5",
  chair: "#cbd5e1",
  table: "#ead9bf",
  round_table: "#ead9bf",
  cabinet: "#d6d3d1",
  wall: "#334155",
  partition: "#94a3b8",
  window: "#bae6fd",
  door: "#fde68a",
  lane: "#9aa1ab",
  pillar: "#64748b",
};

/** Static SVG thumbnail of a layout document (cheap; used in lists, cards and history). */
export function LayoutPreview({
  doc,
  categoryColors = {},
  className,
  showNumbers = false,
  title,
}: {
  doc: LayoutDocument;
  categoryColors?: Record<string, string>;
  className?: string;
  showNumbers?: boolean;
  title?: string;
}) {
  return (
    <svg viewBox={viewBoxOf(doc)} className={className} role="img" aria-label={title ?? "Layout preview"} preserveAspectRatio="xMidYMid meet">
      <FloorSvg doc={doc} fill="#fff" />
      {doc.objects.map((o) => {
        if (o.properties?.bend) return <BentSvg key={o.id} o={o} color={FILL[o.type] ?? "#94a3b8"} />;
        const cx = o.x + o.width / 2;
        const cy = o.y + o.height / 2;
        const transform = o.rotation ? `rotate(${o.rotation} ${cx} ${cy})` : undefined;
        if (o.type === "label") {
          return (
            <text key={o.id} x={cx} y={cy} textAnchor="middle" dominantBaseline="middle" fontSize={o.properties?.fontSize ?? 24} fill="#475569" transform={transform}>
              {o.label}
            </text>
          );
        }
        if (o.type === "round_table") {
          return <ellipse key={o.id} cx={cx} cy={cy} rx={o.width / 2} ry={o.height / 2} fill={FILL.round_table} transform={transform} />;
        }
        const fill = isBookable(o) ? categoryColors[o.properties?.category ?? "standard"] ?? "#64748b" : FILL[o.type] ?? "#e2e8f0";
        const cabin = cabinGeometry(o);
        const b = cabin ? { x: o.x + cabin.inner.x, y: o.y + cabin.inner.y, width: cabin.inner.width, height: cabin.inner.height } : o;
        return (
          <g key={o.id} transform={transform}>
            {cabin?.panels.map((p, i) => <rect key={i} x={o.x + p.x} y={o.y + p.y} width={p.width} height={p.height} fill="#475569" />)}
            <rect x={b.x} y={b.y} width={b.width} height={b.height} rx={isBookable(o) ? Math.min(b.width, b.height) * 0.15 : 0} fill={fill} />
            {isBookable(o) && showNumbers ? (
              <text x={cx} y={cy} textAnchor="middle" dominantBaseline="middle" fontSize={Math.min(b.width, b.height) * 0.32} fill="#fff" fontWeight={600}>
                {o.seatNumber}
              </text>
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}
