import type Konva from "konva";
import type { KonvaEventObject } from "konva/lib/Node";
import * as React from "react";
import { Group, Layer, Line, Rect, Stage, Transformer } from "react-konva";
import { CATALOG_BY_KEY, createFromCatalog, newId } from "./catalog";
import { aabb, boxFromSegment, intersects, round2, snap } from "./geometry";
import { findProblems, moveObjects, nextSeatNumber } from "./operations";
import { roomOutline } from "./outline";
import { BendHandle, CalibrationMarks, FloorLayer, ShapeHandles, usePlanImage } from "./RoomShape";
import { Rulers, RULER } from "./Rulers";
import { ObjectShape } from "./Shapes";
import { useEditor } from "./store";
import { numberPrefix, type LayoutObject, type OutlineCorner } from "./types";

export const DND_MIME = "application/x-layout-item";

interface Props {
  categoryColors: Record<string, string>;
  readOnly?: boolean;
  highlightIds?: Set<string>;
  /** API path of the room's floor-plan picture, when it has one. */
  planImagePath?: string | null;
}

type Point = { x: number; y: number };

export function EditorCanvas({ categoryColors, readOnly = false, highlightIds, planImagePath }: Props) {
  const containerRef = React.useRef<HTMLDivElement>(null);
  const stageRef = React.useRef<Konva.Stage>(null);
  const trRef = React.useRef<Konva.Transformer>(null);
  const [size, setSize] = React.useState({ width: 800, height: 600 });
  const [marquee, setMarquee] = React.useState<{ a: Point; b: Point } | null>(null);
  const [segment, setSegment] = React.useState<{ a: Point; b: Point } | null>(null);
  const [spaceDown, setSpaceDown] = React.useState(false);
  const dragRef = React.useRef<{ anchor: string; start: Map<string, Point> } | null>(null);

  const doc = useEditor((s) => s.doc);
  const selected = useEditor((s) => s.selected);
  const zoom = useEditor((s) => s.zoom);
  const pan = useEditor((s) => s.pan);
  const tool = useEditor((s) => s.tool);
  const snapOn = useEditor((s) => s.snapToGrid);
  const showGrid = useEditor((s) => s.showGrid);
  const shapeSel = useEditor((s) => s.shapeSel);
  const calibration = useEditor((s) => s.calibration);
  const { select, clearSelection, commit, addObjects, setView } = useEditor.getState();
  const [outlinePreview, setOutlinePreview] = React.useState<OutlineCorner[] | null>(null);
  const [bendPreview, setBendPreview] = React.useState<number | null>(null);
  const planImage = usePlanImage(planImagePath);
  const shaping = tool === "shape" && !readOnly;
  const placingPlan = tool === "plan" && !readOnly;
  const outline = outlinePreview ?? roomOutline(doc);

  const gridSize = doc.grid?.size ?? 10;
  const problems = React.useMemo(() => findProblems(doc), [doc]);
  const selectedSet = React.useMemo(() => new Set(selected), [selected]);
  const panning = tool === "pan" || spaceDown;

  // ── sizing ───────────────────────────────────────────────────────────
  React.useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) =>
      setSize({ width: Math.max(100, entry.contentRect.width - RULER), height: Math.max(100, entry.contentRect.height - RULER) }),
    );
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Fit the room on first render of a document.
  const fittedFor = React.useRef<string>("");
  React.useEffect(() => {
    const key = `${doc.room.width}x${doc.room.height}`;
    if (fittedFor.current === key || size.width < 150) return;
    fittedFor.current = key;
    fitToRoom();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.room.width, doc.room.height, size.width, size.height]);

  function fitToRoom() {
    const pad = 40;
    const z = Math.min((size.width - pad * 2) / doc.room.width, (size.height - pad * 2) / doc.room.height);
    setView(z, { x: (size.width - doc.room.width * z) / 2, y: (size.height - doc.room.height * z) / 2 });
  }
  React.useEffect(() => {
    const handler = () => fitToRoom();
    window.addEventListener("editor:fit", handler);
    return () => window.removeEventListener("editor:fit", handler);
  });

  // Space-to-pan
  React.useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.code === "Space" && !(e.target as HTMLElement).closest("input,textarea,select")) {
        setSpaceDown(true);
        e.preventDefault();
      }
    };
    const up = (e: KeyboardEvent) => e.code === "Space" && setSpaceDown(false);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, []);

  // Attach transformer to selected, unlocked nodes.
  React.useEffect(() => {
    const stage = stageRef.current;
    const tr = trRef.current;
    if (!stage || !tr) return;
    const nodes = readOnly
      ? []
      : selected
          .filter((id) => !doc.objects.find((o) => o.id === id)?.locked)
          .map((id) => stage.findOne(`#${CSS.escape(id)}`))
          .filter(Boolean) as Konva.Node[];
    tr.nodes(nodes);
    tr.getLayer()?.batchDraw();
  }, [selected, doc, readOnly]);

  // ── coordinates ──────────────────────────────────────────────────────
  const toWorld = (p: Point): Point => ({ x: (p.x - pan.x) / zoom, y: (p.y - pan.y) / zoom });
  const pointer = (): Point | null => {
    const p = stageRef.current?.getPointerPosition();
    return p ? toWorld(p) : null;
  };
  const snapPoint = (p: Point): Point => (snapOn ? { x: snap(p.x, gridSize), y: snap(p.y, gridSize) } : p);
  const snapLength = (v: number) => (snapOn ? snap(v, gridSize) : Math.round(v));

  // ── zoom ─────────────────────────────────────────────────────────────
  const onWheel = (e: KonvaEventObject<WheelEvent>) => {
    e.evt.preventDefault();
    const p = stageRef.current?.getPointerPosition();
    if (!p) return;
    const world = toWorld(p);
    const factor = e.evt.deltaY > 0 ? 1 / 1.1 : 1.1;
    const z = Math.min(8, Math.max(0.05, zoom * factor));
    setView(z, { x: p.x - world.x * z, y: p.y - world.y * z });
  };

  // ── background interactions: marquee, wall drawing ───────────────────
  const isBackground = (e: KonvaEventObject<MouseEvent>) =>
    e.target === stageRef.current || e.target.name() === "room-bg";

  const onMouseDown = (e: KonvaEventObject<MouseEvent>) => {
    if (panning || readOnly || e.evt.button !== 0) return;
    const p = pointer();
    if (!p) return;
    if (placingPlan && calibration && calibration.length < 2) {
      useEditor.getState().addCalibrationPoint({ x: round2(p.x), y: round2(p.y) });
      return;
    }
    if (shaping || placingPlan) return;
    if (tool === "wall" || tool === "partition") {
      const s = snapPoint(p);
      setSegment({ a: s, b: s });
      return;
    }
    if (isBackground(e)) {
      if (!e.evt.shiftKey) clearSelection();
      setMarquee({ a: p, b: p });
    }
  };
  const onMouseMove = () => {
    const p = pointer();
    if (!p) return;
    if (segment) {
      let b = snapPoint(p);
      // Hold orthogonal when the segment is nearly horizontal/vertical.
      if (Math.abs(b.x - segment.a.x) < Math.abs(b.y - segment.a.y) * 0.15) b = { ...b, x: segment.a.x };
      if (Math.abs(b.y - segment.a.y) < Math.abs(b.x - segment.a.x) * 0.15) b = { ...b, y: segment.a.y };
      setSegment({ ...segment, b });
    } else if (marquee) setMarquee({ ...marquee, b: p });
  };
  const onMouseUp = (e: KonvaEventObject<MouseEvent>) => {
    if (segment) {
      const { a, b } = segment;
      setSegment(null);
      if (Math.hypot(b.x - a.x, b.y - a.y) >= 10) {
        const kind = tool === "partition" ? "partition" : "wall";
        const thickness = kind === "wall" ? 15 : 6;
        addObjects([{ id: newId(kind), type: kind, ...boxFromSegment(a.x, a.y, b.x, b.y, thickness) }]);
      }
      return;
    }
    if (marquee) {
      const box = {
        minX: Math.min(marquee.a.x, marquee.b.x),
        minY: Math.min(marquee.a.y, marquee.b.y),
        maxX: Math.max(marquee.a.x, marquee.b.x),
        maxY: Math.max(marquee.a.y, marquee.b.y),
      };
      setMarquee(null);
      if (box.maxX - box.minX < 2 && box.maxY - box.minY < 2) return;
      const hits = doc.objects.filter((o) => intersects(aabb(o), box)).map((o) => o.id);
      select(hits, e.evt.shiftKey);
    }
  };

  // ── object drag (multi-select aware, snapping) ───────────────────────
  const onObjectDragStart = (obj: LayoutObject, e: KonvaEventObject<DragEvent>) => {
    let sel = useEditor.getState().selected;
    if (!sel.includes(obj.id)) {
      select([obj.id], e.evt.shiftKey);
      sel = useEditor.getState().selected;
    }
    const start = new Map<string, Point>();
    for (const o of doc.objects) if (sel.includes(o.id) && !o.locked) start.set(o.id, { x: o.x + o.width / 2, y: o.y + o.height / 2 });
    dragRef.current = { anchor: obj.id, start };
  };
  const onObjectDragMove = (obj: LayoutObject, e: KonvaEventObject<DragEvent>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const node = e.target;
    if (snapOn) {
      const tlx = snap(node.x() - obj.width / 2, gridSize);
      const tly = snap(node.y() - obj.height / 2, gridSize);
      node.position({ x: tlx + obj.width / 2, y: tly + obj.height / 2 });
    }
    const s = drag.start.get(obj.id);
    if (!s) return;
    const dx = node.x() - s.x;
    const dy = node.y() - s.y;
    const stage = stageRef.current!;
    drag.start.forEach((p, id) => {
      if (id === obj.id) return;
      stage.findOne(`#${CSS.escape(id)}`)?.position({ x: p.x + dx, y: p.y + dy });
    });
  };
  const onObjectDragEnd = (obj: LayoutObject, e: KonvaEventObject<DragEvent>) => {
    const drag = dragRef.current;
    dragRef.current = null;
    const s = drag?.start.get(obj.id);
    if (!drag || !s) return;
    const dx = round2(e.target.x() - s.x);
    const dy = round2(e.target.y() - s.y);
    if (!dx && !dy) return;
    const ids = new Set(drag.start.keys());
    commit((d) => ({ ...d, objects: moveObjects(d.objects, ids, dx, dy) }));
  };

  // ── transform (resize / rotate) ──────────────────────────────────────
  const onTransformEnd = () => {
    const tr = trRef.current;
    if (!tr) return;
    const patches = new Map<string, Partial<LayoutObject>>();
    for (const node of tr.nodes()) {
      const obj = doc.objects.find((o) => o.id === node.id());
      if (!obj) continue;
      const w = Math.max(5, round2(obj.width * node.scaleX()));
      const h = Math.max(2, round2(obj.height * node.scaleY()));
      node.scale({ x: 1, y: 1 });
      const rotation = round2(((node.rotation() % 360) + 360) % 360) % 360;
      patches.set(obj.id, { width: w, height: h, x: round2(node.x() - w / 2), y: round2(node.y() - h / 2), rotation });
    }
    commit((d) => ({ ...d, objects: d.objects.map((o) => (patches.has(o.id) ? { ...o, ...patches.get(o.id) } : o)) }));
  };

  // ── drop from library ────────────────────────────────────────────────
  const onDrop = (e: React.DragEvent) => {
    const key = e.dataTransfer.getData(DND_MIME);
    const item = CATALOG_BY_KEY[key];
    if (!item || readOnly) return;
    e.preventDefault();
    const rect = (stageRef.current?.container() ?? containerRef.current!).getBoundingClientRect();
    let p = toWorld({ x: e.clientX - rect.left, y: e.clientY - rect.top });
    if (snapOn) p = { x: snap(p.x - item.width / 2, gridSize) + item.width / 2, y: snap(p.y - item.height / 2, gridSize) + item.height / 2 };
    addObjects([createFromCatalog(item, p.x, p.y, nextSeatNumber(doc.objects, numberPrefix(item)))]);
  };

  const cursor = panning ? "grab" : tool === "wall" || tool === "partition" || (placingPlan && calibration && calibration.length < 2) ? "crosshair" : "default";
  const single = selected.length === 1 && tool === "select" && !readOnly ? doc.objects.find((o) => o.id === selected[0]) : undefined;
  const dimObjects = shaping || placingPlan;

  return (
    <div
      ref={containerRef}
      className="relative h-full w-full select-none overflow-hidden bg-slate-100"
      onDragOver={(e) => e.dataTransfer.types.includes(DND_MIME) && e.preventDefault()}
      onDrop={onDrop}
      data-testid="editor-canvas"
    >
      <Rulers zoom={zoom} pan={pan} width={size.width} height={size.height} />
      <div className="absolute" style={{ left: RULER, top: RULER, cursor }}>
        <Stage
          ref={stageRef}
          width={size.width}
          height={size.height}
          x={pan.x}
          y={pan.y}
          scaleX={zoom}
          scaleY={zoom}
          draggable={panning}
          onDragEnd={(e) => {
            if (e.target === stageRef.current) setView(zoom, { x: e.target.x(), y: e.target.y() });
          }}
          onWheel={onWheel}
          onMouseDown={onMouseDown}
          onMouseMove={onMouseMove}
          onMouseUp={onMouseUp}
        >
          <Layer>
            <FloorLayer
              outline={outline}
              wall={doc.room.outline?.length ? doc.room.wall?.thickness ?? 0 : 0}
              zoom={zoom}
              grid={{ show: showGrid, step: gridSize, width: doc.room.width, height: doc.room.height }}
              image={planImage}
              background={doc.background}
              planMode={placingPlan && !calibration}
              onPlanMoved={(x, y) => useEditor.getState().setBackground({ x: round2(x), y: round2(y) })}
            />
          </Layer>
          <Layer opacity={dimObjects ? 0.35 : 1} listening={!dimObjects}>
            {doc.objects.map((obj) => {
              const c = { x: obj.x + obj.width / 2, y: obj.y + obj.height / 2 };
              const problem = problems.duplicateIds.has(obj.id) || problems.outsideIds.has(obj.id) || !!highlightIds?.has(obj.id);
              return (
                <Group
                  key={obj.id}
                  id={obj.id}
                  x={c.x}
                  y={c.y}
                  offsetX={obj.width / 2}
                  offsetY={obj.height / 2}
                  rotation={obj.rotation}
                  draggable={!readOnly && !panning && tool === "select" && !obj.locked}
                  onMouseDown={(e) => {
                    if (panning || readOnly || tool !== "select") return;
                    e.cancelBubble = true;
                    if (!selectedSet.has(obj.id) || e.evt.shiftKey) select([obj.id], e.evt.shiftKey);
                  }}
                  onDragStart={(e) => onObjectDragStart(obj, e)}
                  onDragMove={(e) => onObjectDragMove(obj, e)}
                  onDragEnd={(e) => onObjectDragEnd(obj, e)}
                >
                  <ObjectShape obj={bendPreview !== null && single?.id === obj.id ? { ...obj, properties: { ...obj.properties, bend: bendPreview } } : obj} color={categoryColors[obj.properties?.category ?? "standard"]} selected={selectedSet.has(obj.id)} problem={problem} zoom={zoom} />
                </Group>
              );
            })}
            <Transformer
              ref={trRef}
              rotationSnaps={[0, 45, 90, 135, 180, 225, 270, 315]}
              rotationSnapTolerance={6}
              anchorSize={8}
              borderStroke="#2563eb"
              anchorStroke="#2563eb"
              ignoreStroke
              flipEnabled={false}
              boundBoxFunc={(oldBox, newBox) => (newBox.width < 5 * zoom || newBox.height < 2 * zoom ? oldBox : newBox)}
              onTransformEnd={onTransformEnd}
            />
            {marquee ? (
              <Rect
                x={Math.min(marquee.a.x, marquee.b.x)}
                y={Math.min(marquee.a.y, marquee.b.y)}
                width={Math.abs(marquee.b.x - marquee.a.x)}
                height={Math.abs(marquee.b.y - marquee.a.y)}
                fill="rgba(37,99,235,0.08)"
                stroke="#2563eb"
                strokeWidth={1 / zoom}
                dash={[4 / zoom, 4 / zoom]}
                listening={false}
              />
            ) : null}
            {segment ? (
              <Line points={[segment.a.x, segment.a.y, segment.b.x, segment.b.y]} stroke={tool === "wall" ? "#334155" : "#94a3b8"} strokeWidth={tool === "wall" ? 15 : 6} opacity={0.7} listening={false} />
            ) : null}
            {single ? (
              <BendHandle obj={single} zoom={zoom} snapLength={snapLength} onPreview={setBendPreview}
                onCommit={(bend) => useEditor.getState().updateObject(single.id, { properties: { ...single.properties, bend: bend || undefined } })} />
            ) : null}
          </Layer>
          {shaping || calibration ? (
            <Layer>
              {shaping ? (
                <ShapeHandles
                  outline={outline}
                  zoom={zoom}
                  snapPoint={snapPoint}
                  snapLength={snapLength}
                  selected={shapeSel}
                  onSelect={(s) => useEditor.getState().setShapeSel(s)}
                  onPreview={setOutlinePreview}
                  onCommit={(o) => useEditor.getState().setOutline(o)}
                />
              ) : null}
              {calibration ? <CalibrationMarks points={calibration} zoom={zoom} /> : null}
            </Layer>
          ) : null}
        </Stage>
      </div>
    </div>
  );
}
