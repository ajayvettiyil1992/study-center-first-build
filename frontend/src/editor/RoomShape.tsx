import type { KonvaEventObject } from "konva/lib/Node";
import * as React from "react";
import { Circle, Group, Image as KonvaImage, Line, Rect, Shape } from "react-konva";
import { fetchBlob } from "@/services/api";
import { arcPoints, BENDABLE, centreLine, edgeFrame, flatten, splitEdge, type Pt } from "./outline";
import type { LayoutBackground, LayoutObject, OutlineCorner } from "./types";

const BLUE = "#2563eb";

/** The floor-plan picture, fetched with the signed-in user's token. */
export function usePlanImage(path: string | null | undefined): HTMLImageElement | null {
  const [img, setImg] = React.useState<HTMLImageElement | null>(null);
  React.useEffect(() => {
    if (!path) { setImg(null); return; }
    let url = "";
    let alive = true;
    fetchBlob(path).then((blob) => {
      if (!alive) return;
      url = URL.createObjectURL(blob);
      const el = new window.Image();
      el.onload = () => alive && setImg(el);
      el.src = url;
    }).catch(() => alive && setImg(null));
    return () => { alive = false; if (url) URL.revokeObjectURL(url); };
  }, [path]);
  return img;
}

/**
 * The room: outer wall (a stroke twice the wall thickness, half of it hidden under the floor so it sits
 * outside the line), the floor, the traced picture, the grid clipped to the floor, and a hairline edge.
 */
export function FloorLayer({ outline, wall, zoom, grid, image, background, planMode, onPlanMoved }: {
  outline: OutlineCorner[];
  wall: number;
  zoom: number;
  grid: { show: boolean; step: number; width: number; height: number };
  image: HTMLImageElement | null;
  background?: LayoutBackground;
  planMode: boolean;
  onPlanMoved: (x: number, y: number) => void;
}) {
  const poly = React.useMemo(() => flatten(outline), [outline]);
  const pts = React.useMemo(() => poly.flatMap((p) => [p.x, p.y]), [poly]);
  const showPlan = !!image && !!background && !background.hidden;
  const clip = React.useCallback((ctx: { beginPath(): void; moveTo(x: number, y: number): void; lineTo(x: number, y: number): void; closePath(): void }) => {
    ctx.beginPath();
    poly.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath();
  }, [poly]);
  return (
    <>
      {wall > 0 ? <Line points={pts} closed stroke="#334155" strokeWidth={wall * 2} lineJoin="miter" miterLimit={4} listening={false} /> : null}
      <Line name="room-bg" points={pts} closed fill={showPlan ? "rgba(255,255,255,0.72)" : "#ffffff"} shadowColor="#0f172a" shadowOpacity={wall ? 0 : 0.12} shadowBlur={12 / zoom} />
      {showPlan ? (
        <KonvaImage
          image={image!}
          x={background!.x}
          y={background!.y}
          width={background!.width}
          height={background!.height}
          opacity={background!.opacity ?? 0.5}
          listening={planMode && !background!.locked}
          draggable={planMode && !background!.locked}
          onDragEnd={(e) => onPlanMoved(e.target.x(), e.target.y())}
        />
      ) : null}
      {grid.show ? (
        <Group clipFunc={clip} listening={false}>
          <GridShape width={grid.width} height={grid.height} step={grid.step} zoom={zoom} />
        </Group>
      ) : null}
      <Line points={pts} closed stroke="#0f172a" strokeWidth={1.5 / zoom} listening={false} />
    </>
  );
}

function GridShape({ width, height, step, zoom }: { width: number; height: number; step: number; zoom: number }) {
  let s = step;
  while (s * zoom < 8) s *= 2;
  return (
    <Shape
      listening={false}
      sceneFunc={(ctx) => {
        const c = ctx._context;
        c.save();
        for (const [major, color] of [[false, "#eef2f7"], [true, "#dbe3ee"]] as const) {
          c.beginPath();
          c.strokeStyle = color;
          c.lineWidth = 1 / zoom;
          for (let x = 0; x <= width; x += s) {
            if ((Math.round(x) % 100 === 0) !== major) continue;
            c.moveTo(x, 0);
            c.lineTo(x, height);
          }
          for (let y = 0; y <= height; y += s) {
            if ((Math.round(y) % 100 === 0) !== major) continue;
            c.moveTo(0, y);
            c.lineTo(width, y);
          }
          c.stroke();
        }
        c.restore();
      }}
    />
  );
}

// ── shape editing ────────────────────────────────────────────────────────

/** Corner handles (drag), edge handles (drag sideways to bend), double-click an edge to add a corner. */
export function ShapeHandles({ outline, zoom, snapPoint, snapLength, selected, onSelect, onPreview, onCommit }: {
  outline: OutlineCorner[];
  zoom: number;
  snapPoint: (p: Pt) => Pt;
  snapLength: (v: number) => number;
  selected: { kind: "corner" | "edge"; index: number } | null;
  onSelect: (sel: { kind: "corner" | "edge"; index: number }) => void;
  onPreview: (outline: OutlineCorner[] | null) => void;
  onCommit: (outline: OutlineCorner[]) => void;
}) {
  const live = React.useRef<OutlineCorner[] | null>(null);
  const n = outline.length;
  const r = 6 / zoom;
  const update = (next: OutlineCorner[]) => { live.current = next; onPreview(next); };
  const finish = () => {
    if (live.current) onCommit(live.current);
    live.current = null;
    onPreview(null);
  };
  return (
    <Group>
      {outline.map((a, i) => {
        const b = outline[(i + 1) % n];
        const pts = a.bend ? [...arcPoints(a, b, a.bend), b] : [a, b];
        return (
          <Line
            key={`e${i}`}
            points={pts.flatMap((p) => [p.x, p.y])}
            stroke={selected?.kind === "edge" && selected.index === i ? BLUE : "transparent"}
            strokeWidth={3 / zoom}
            hitStrokeWidth={14 / zoom}
            onMouseDown={(e) => { e.cancelBubble = true; onSelect({ kind: "edge", index: i }); }}
            onDblClick={(e) => {
              e.cancelBubble = true;
              const stage = e.target.getStage();
              const p = stage?.getRelativePointerPosition();
              if (p) onCommit(splitEdge(outline, i, snapPoint(p)));
            }}
          />
        );
      })}
      {outline.map((a, i) => {
        const b = outline[(i + 1) % n];
        const { mid, n: nrm, len } = edgeFrame(a, b);
        const bend = a.bend ?? 0;
        const isSel = selected?.kind === "edge" && selected.index === i;
        return (
          <Rect
            key={`m${i}`}
            x={mid.x + nrm.x * bend}
            y={mid.y + nrm.y * bend}
            width={r * 1.6}
            height={r * 1.6}
            offsetX={r * 0.8}
            offsetY={r * 0.8}
            rotation={45}
            fill={isSel ? BLUE : "#ffffff"}
            stroke={BLUE}
            strokeWidth={1.5 / zoom}
            draggable
            onMouseDown={(e) => { e.cancelBubble = true; onSelect({ kind: "edge", index: i }); }}
            onDragMove={(e: KonvaEventObject<DragEvent>) => {
              const p = e.target.position();
              let s = (p.x - mid.x) * nrm.x + (p.y - mid.y) * nrm.y;
              s = Math.max(-len / 2, Math.min(len / 2, snapLength(s)));
              if (Math.abs(s) < 2) s = 0;
              e.target.position({ x: mid.x + nrm.x * s, y: mid.y + nrm.y * s });
              const next = outline.map((c, k) => (k === i ? { ...c, bend: s || undefined, r: undefined } : k === (i + 1) % n ? { ...c, r: s ? undefined : c.r } : c));
              update(next.map(clean));
            }}
            onDragEnd={finish}
          />
        );
      })}
      {outline.map((c, i) => {
        const isSel = selected?.kind === "corner" && selected.index === i;
        return (
          <Circle
            key={`c${i}`}
            x={c.x}
            y={c.y}
            radius={r}
            fill={isSel ? BLUE : "#ffffff"}
            stroke={BLUE}
            strokeWidth={1.5 / zoom}
            draggable
            onMouseDown={(e) => { e.cancelBubble = true; onSelect({ kind: "corner", index: i }); }}
            onDragMove={(e: KonvaEventObject<DragEvent>) => {
              const p = snapPoint(e.target.position());
              e.target.position(p);
              update(outline.map((k, j) => (j === i ? { ...k, x: Math.round(p.x), y: Math.round(p.y) } : k)));
            }}
            onDragEnd={finish}
          />
        );
      })}
    </Group>
  );
}

function clean(c: OutlineCorner): OutlineCorner {
  const out: OutlineCorner = { x: c.x, y: c.y };
  if (c.r) out.r = c.r;
  if (c.bend) out.bend = Math.round(c.bend);
  return out;
}

/** The diamond at the middle of one selected wall, partition or lane: drag it sideways to bend it. */
export function BendHandle({ obj, zoom, snapLength, onPreview, onCommit }: {
  obj: LayoutObject;
  zoom: number;
  snapLength: (v: number) => number;
  onPreview: (bend: number | null) => void;
  onCommit: (bend: number) => void;
}) {
  const live = React.useRef<number | null>(null);
  if (!BENDABLE.has(obj.type) || obj.locked) return null;
  const { a, b } = centreLine(obj);
  const { mid, n, len } = edgeFrame(a, b);
  const bend = obj.properties?.bend ?? 0;
  const r = 6 / zoom;
  return (
    <Rect
      x={mid.x + n.x * bend}
      y={mid.y + n.y * bend}
      width={r * 1.6}
      height={r * 1.6}
      offsetX={r * 0.8}
      offsetY={r * 0.8}
      rotation={45}
      fill="#ffffff"
      stroke="#f59e0b"
      strokeWidth={2 / zoom}
      draggable
      onMouseDown={(e) => { e.cancelBubble = true; }}
      onDragMove={(e: KonvaEventObject<DragEvent>) => {
        const p = e.target.position();
        let s = (p.x - mid.x) * n.x + (p.y - mid.y) * n.y;
        s = Math.max(-len / 2, Math.min(len / 2, snapLength(s)));
        if (Math.abs(s) < 2) s = 0;
        e.target.position({ x: mid.x + n.x * s, y: mid.y + n.y * s });
        live.current = Math.round(s);
        onPreview(live.current);
      }}
      onDragEnd={() => {
        if (live.current !== null) onCommit(live.current);
        live.current = null;
        onPreview(null);
      }}
    />
  );
}

/** Crosshairs on the points clicked while setting the picture's scale. */
export function CalibrationMarks({ points, zoom }: { points: Pt[]; zoom: number }) {
  const s = 10 / zoom;
  return (
    <Group listening={false}>
      {points.length === 2 ? <Line points={[points[0].x, points[0].y, points[1].x, points[1].y]} stroke="#dc2626" strokeWidth={2 / zoom} dash={[6 / zoom, 4 / zoom]} /> : null}
      {points.map((p, i) => (
        <Group key={i}>
          <Line points={[p.x - s, p.y, p.x + s, p.y]} stroke="#dc2626" strokeWidth={2 / zoom} />
          <Line points={[p.x, p.y - s, p.x, p.y + s]} stroke="#dc2626" strokeWidth={2 / zoom} />
        </Group>
      ))}
    </Group>
  );
}
