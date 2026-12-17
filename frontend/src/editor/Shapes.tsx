import type * as React from "react";
import { Arc, Circle, Group, Line, Rect, Text } from "react-konva";
import { cabinGeometry } from "./cabin";
import { bentLocal } from "./outline";
import type { LayoutObject } from "./types";

/** A bent wall, partition or lane: a thick stroke along its curved centre line, with a light hit box. */
function Bent({ obj, color, accent, dash, zoom, children }: { obj: LayoutObject; color: string; accent?: string; dash?: number[]; zoom: number; children?: React.ReactNode }) {
  const pts = bentLocal(obj).flatMap((p) => [p.x, p.y]);
  const thick = Math.min(obj.width, obj.height);
  return (
    <Group>
      <Rect width={obj.width} height={obj.height} fill="transparent" stroke={accent} strokeWidth={accent ? hairline(zoom) : 0} dash={[4 / zoom, 4 / zoom]} />
      {accent ? <Line points={pts} stroke={accent} strokeWidth={thick + hairline(zoom, 4)} lineCap="butt" lineJoin="round" listening={false} /> : null}
      <Line points={pts} stroke={color} strokeWidth={thick} lineCap="butt" lineJoin="round" dash={dash} hitStrokeWidth={thick} />
      {children}
    </Group>
  );
}

export const SEAT_FALLBACK = "#64748b";

interface ShapeProps {
  obj: LayoutObject;
  color?: string;
  selected: boolean;
  problem: boolean;
  /** Screen px per cm, used to keep strokes and text readable at any zoom. */
  zoom: number;
}

function hairline(zoom: number, px = 1) {
  return px / zoom;
}

/** Draws an object in its local box (0..width, 0..height). */
export function ObjectShape({ obj, color, selected, problem, zoom }: ShapeProps) {
  const { width: w, height: h } = obj;
  const accent = problem ? "#dc2626" : selected ? "#2563eb" : undefined;
  const strokeW = hairline(zoom, selected || problem ? 2 : 1);

  switch (obj.type) {
    case "seat": {
      const fill = color ?? SEAT_FALLBACK;
      const cabin = cabinGeometry(obj);
      const ix = cabin?.inner.x ?? 0, iy = cabin?.inner.y ?? 0;
      const iw = cabin?.inner.width ?? w, ih = cabin?.inner.height ?? h;
      const deskH = Math.min(ih * 0.42, cabin ? 60 : Infinity);
      const chairW = Math.min(iw * 0.72, cabin ? 55 : Infinity);
      const chairH = Math.min(ih * 0.5, cabin ? 50 : Infinity);
      const fontSize = Math.max(6, Math.min(iw, ih, cabin ? 80 : Infinity) * 0.26);
      return (
        <Group>
          {/* hit area */}
          <Rect width={w} height={h} fill={cabin ? "#f8fafc" : "transparent"} />
          {cabin ? (
            <>
              {cabin.panels.map((p, i) => (
                <Rect key={i} x={p.x} y={p.y} width={p.width} height={p.height} fill="#475569" listening={false} />
              ))}
              {cabin.door.leaf ? (
                <>
                  <Line points={[cabin.door.leaf.hinge.x, cabin.door.leaf.hinge.y, cabin.door.leaf.open.x, cabin.door.leaf.open.y]} stroke="#b45309" strokeWidth={hairline(zoom, 2)} listening={false} />
                  <Line points={cabin.door.leaf.arc.flatMap((p) => [p.x, p.y])} stroke="#b45309" strokeWidth={hairline(zoom)} dash={[4 / zoom, 3 / zoom]} listening={false} />
                </>
              ) : null}
              {accent ? <Rect width={w} height={h} stroke={accent} strokeWidth={strokeW} listening={false} /> : null}
            </>
          ) : null}
          <Group x={ix} y={iy}>
            {/* desk at the front (local top) */}
            <Rect width={iw} height={deskH} cornerRadius={Math.min(iw, ih) * 0.06} fill="#f1f5f9" stroke={cabin ? "#94a3b8" : accent ?? "#94a3b8"} strokeWidth={strokeW} />
            {/* chair behind the desk */}
            <Rect
              x={(iw - chairW) / 2}
              y={deskH + Math.min(ih * 0.06, 8)}
              width={chairW}
              height={chairH}
              cornerRadius={Math.min(chairW, chairH) * 0.2}
              fill={fill}
              stroke={cabin ? "rgba(15,23,42,0.35)" : accent ?? "rgba(15,23,42,0.35)"}
              strokeWidth={strokeW}
            />
            {obj.properties?.hasPowerSocket ? <Circle x={iw - Math.min(iw, ih) * 0.12} y={deskH * 0.5} radius={Math.min(iw, ih, 60) * 0.06} fill="#f59e0b" /> : null}
            {obj.properties?.tier === "premium" ? <Rect x={iw * 0.06} y={deskH * 0.25} width={Math.min(iw * 0.08, 6)} height={deskH * 0.5} fill="#a855f7" /> : null}
            <Text
              text={obj.seatNumber ?? ""}
              width={iw}
              y={deskH / 2 - fontSize / 2}
              align="center"
              fontSize={fontSize}
              fontStyle="bold"
              fill={problem ? "#dc2626" : "#0f172a"}
              listening={false}
            />
          </Group>
        </Group>
      );
    }
    case "parking_bay": {
      // A bay's front (local top) is its open mouth onto the lane; painted lines run down both sides and
      // across the back, with a wheel stop just inside the back line.
      const paint = accent ?? "#f8fafc";
      const line = Math.max(hairline(zoom, 2), Math.min(w, h) * 0.035);
      const fontSize = Math.max(8, Math.min(w * 0.34, h * 0.16));
      const bike = obj.properties?.vehicle === "two_wheeler";
      return (
        <Group>
          <Rect width={w} height={h} fill="#cfd4dc" />
          <Rect x={w * 0.14} y={h * 0.18} width={w * 0.72} height={h * 0.64} cornerRadius={Math.min(w, h) * 0.08} fill={color ?? SEAT_FALLBACK} opacity={0.28} listening={false} />
          <Line points={[line / 2, 0, line / 2, h - line / 2, w - line / 2, h - line / 2, w - line / 2, 0]} stroke={paint} strokeWidth={line} lineJoin="miter" listening={false} />
          {bike ? null : <Rect x={w * 0.25} y={h * 0.86} width={w * 0.5} height={h * 0.035} cornerRadius={h * 0.015} fill="#facc15" listening={false} />}
          {accent ? <Rect width={w} height={h} stroke={accent} strokeWidth={strokeW} listening={false} /> : null}
          {/* a bay turned to face down the plan keeps its number upright */}
          <Text text={obj.seatNumber ?? ""} width={w} x={w / 2} offsetX={w / 2} y={h / 2} offsetY={fontSize / 2} rotation={((obj.rotation % 360) + 360) % 360 > 90 && ((obj.rotation % 360) + 360) % 360 < 270 ? 180 : 0}
            align="center" fontSize={fontSize} fontStyle="bold" fill={problem ? "#dc2626" : "#1e293b"} listening={false} />
        </Group>
      );
    }
    case "lane": {
      if (obj.properties?.bend) {
        const pts = bentLocal(obj).flatMap((p) => [p.x, p.y]);
        return (
          <Bent obj={obj} color="#4b5563" accent={accent} zoom={zoom}>
            <Line points={pts} stroke="#fde68a" strokeWidth={Math.min(w, h) * 0.025} dash={[Math.max(w, h) * 0.04, Math.max(w, h) * 0.03]} listening={false} />
          </Bent>
        );
      }
      // Asphalt, with a dashed centre line along its long side and an arrow for the way traffic runs
      const along = w >= h;
      const dash = [Math.max(w, h) * 0.04, Math.max(w, h) * 0.03];
      const a = Math.min(w, h) * 0.18;
      const cx = w / 2, cy = h / 2;
      return (
        <Group>
          <Rect width={w} height={h} fill="#4b5563" stroke={accent} strokeWidth={accent ? strokeW : 0} />
          <Line points={along ? [0, cy, w, cy] : [cx, 0, cx, h]} stroke="#fde68a" strokeWidth={Math.min(w, h) * 0.025} dash={dash} listening={false} />
          <Line
            points={along ? [cx - a, cy - a * 1.2, cx + a * 0.4, cy - a * 1.2, cx, cy - a * 1.7, cx + a * 0.4, cy - a * 1.2, cx, cy - a * 0.7] : [cx + a * 1.2, cy - a, cx + a * 1.2, cy + a * 0.4, cx + a * 0.7, cy, cx + a * 1.2, cy + a * 0.4, cx + a * 1.7, cy]}
            stroke="#e5e7eb" strokeWidth={Math.min(w, h) * 0.03} lineCap="round" lineJoin="round" listening={false}
          />
        </Group>
      );
    }
    case "pillar":
      return (
        <Group>
          <Rect width={w} height={h} fill="#9ca3af" stroke={accent ?? "#4b5563"} strokeWidth={strokeW} />
          <Line points={[0, 0, w, h]} stroke="#4b5563" strokeWidth={hairline(zoom)} listening={false} />
          <Line points={[w, 0, 0, h]} stroke="#4b5563" strokeWidth={hairline(zoom)} listening={false} />
        </Group>
      );
    case "desk":
      return <Rect width={w} height={h} cornerRadius={4} fill="#e7d3b5" stroke={accent ?? "#a8865c"} strokeWidth={strokeW} />;
    case "chair":
      return (
        <Group>
          <Rect width={w} height={h} cornerRadius={Math.min(w, h) * 0.25} fill="#cbd5e1" stroke={accent ?? "#64748b"} strokeWidth={strokeW} />
          <Rect y={h * 0.78} width={w} height={h * 0.22} cornerRadius={Math.min(w, h) * 0.1} fill="#94a3b8" />
        </Group>
      );
    case "table":
      return <Rect width={w} height={h} cornerRadius={6} fill="#ead9bf" stroke={accent ?? "#a8865c"} strokeWidth={strokeW} />;
    case "round_table":
      return (
        <Group>
          <Rect width={w} height={h} fill="transparent" />
          <Circle x={w / 2} y={h / 2} radius={Math.min(w, h) / 2} scaleX={w >= h ? w / h : 1} scaleY={h > w ? h / w : 1} fill="#ead9bf" stroke={accent ?? "#a8865c"} strokeWidth={strokeW} />
        </Group>
      );
    case "cabinet":
      return (
        <Group>
          <Rect width={w} height={h} fill="#d6d3d1" stroke={accent ?? "#78716c"} strokeWidth={strokeW} />
          <Line points={[w / 2, 0, w / 2, h]} stroke="#78716c" strokeWidth={hairline(zoom)} />
        </Group>
      );
    case "wall":
      if (obj.properties?.bend) return <Bent obj={obj} color={obj.properties?.color ?? "#334155"} accent={accent} zoom={zoom} />;
      return <Rect width={w} height={h} fill={obj.properties?.color ?? "#334155"} stroke={accent} strokeWidth={accent ? strokeW : 0} />;
    case "partition":
      if (obj.properties?.bend) return <Bent obj={obj} color="#94a3b8" accent={accent} dash={[6 / zoom, 4 / zoom]} zoom={zoom} />;
      return <Rect width={w} height={h} fill="#94a3b8" stroke={accent ?? "#64748b"} strokeWidth={strokeW} dash={[6 / zoom, 4 / zoom]} />;
    case "window":
      return (
        <Group>
          <Rect width={w} height={h} fill="#e0f2fe" stroke={accent ?? "#0284c7"} strokeWidth={strokeW} />
          <Line points={[0, h / 2, w, h / 2]} stroke="#0284c7" strokeWidth={hairline(zoom)} />
        </Group>
      );
    case "door": {
      const swing = obj.properties?.swing ?? "right";
      return (
        <Group>
          <Rect width={w} height={h} fill="#fef3c7" stroke={accent ?? "#b45309"} strokeWidth={strokeW} />
          {swing !== "none" ? (
            <Arc
              x={swing === "right" ? 0 : w}
              y={h}
              innerRadius={0}
              outerRadius={w}
              angle={90}
              rotation={swing === "right" ? 0 : 90}
              stroke="#b45309"
              strokeWidth={hairline(zoom)}
              dash={[4 / zoom, 3 / zoom]}
              listening={false}
            />
          ) : null}
        </Group>
      );
    }
    case "label": {
      const fontSize = obj.properties?.fontSize ?? 24;
      return (
        <Group>
          <Rect width={w} height={h} fill={selected ? "rgba(37,99,235,0.06)" : "transparent"} stroke={accent} strokeWidth={accent ? strokeW : 0} dash={[4 / zoom, 3 / zoom]} />
          <Text text={obj.label ?? ""} width={w} height={h} align="center" verticalAlign="middle" fontSize={fontSize} fill="#334155" listening={false} />
        </Group>
      );
    }
  }
}
