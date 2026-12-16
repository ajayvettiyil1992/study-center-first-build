import { Eye, EyeOff, ImagePlus, Loader2, Lock, PenLine, Ruler, Trash2, Unlock, X } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError } from "@/services/api";
import { cn } from "@/utils/cn";
import { fromDisplay, toDisplay, type DisplayUnit } from "./geometry";
import { areaM2, canRound, edgeLength, flatten, maxRadius, outlineProblems, pathOf, preset, PRESETS, roomOutline } from "./outline";
import { useEditor } from "./store";
import type { OutlineCorner } from "./types";

export interface PlanImageControls {
  has: boolean;
  upload: (file: File) => Promise<void>;
  remove: () => Promise<void>;
}

/** Commits on blur/Enter, so each edit is one undo step. */
function Num({ value, onCommit, label, step = 0.01, min, className }: { value: number; onCommit: (v: number) => void; label: string; step?: number; min?: number; className?: string }) {
  const [text, setText] = React.useState(String(value));
  React.useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const n = Number(text);
    if (Number.isFinite(n) && n !== value && (min === undefined || n >= min)) onCommit(n);
    else setText(String(value));
  };
  return (
    <Input type="number" step={step} value={text} aria-label={label} title={label} className={cn("h-7 px-1.5 text-xs", className)}
      onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()} />
  );
}

function Thumb({ outline }: { outline: OutlineCorner[] }) {
  const pts = flatten(outline, 4);
  return (
    <svg viewBox="-6 -6 112 92" className="h-9 w-full">
      <path d={pathOf(pts)} fill="#e2e8f0" stroke="#334155" strokeWidth={4} strokeLinejoin="round" />
    </svg>
  );
}

/** Room shape: presets, edit mode, outer wall, exact corners; and the floor-plan picture to trace. */
export function RoomShapePanel({ unit, plan }: { unit: DisplayUnit; plan?: PlanImageControls }) {
  const doc = useEditor((s) => s.doc);
  const tool = useEditor((s) => s.tool);
  const st = useEditor.getState();
  const shaped = !!doc.room.outline?.length;
  const outline = roomOutline(doc);
  const problems = shaped ? outlineProblems(outline) : [];
  const [showCorners, setShowCorners] = React.useState(false);
  const d = (cm: number) => toDisplay(cm, unit);
  const cm = (v: number) => fromDisplay(v, unit);

  const applyPreset = (key: (typeof PRESETS)[number]["key"]) => {
    if (doc.objects.length && shaped && !window.confirm("Replace the room's shape? Seats and furniture stay where they are.")) return;
    st.setOutline(preset(key, doc.room.width, doc.room.height));
  };

  /** Edit the length of edge i: moves the next corner along the edge. */
  const setLength = (i: number, length: number) => {
    const a = outline[i], b = outline[(i + 1) % outline.length];
    const cur = edgeLength(outline, i) || 1;
    const next = outline.map((c, k) => (k === (i + 1) % outline.length ? { ...c, x: Math.round(a.x + ((b.x - a.x) * length) / cur), y: Math.round(a.y + ((b.y - a.y) * length) / cur) } : c));
    st.setOutline(next);
  };

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <Label className="text-[11px] text-muted-foreground">Shape</Label>
        <div className="grid grid-cols-3 gap-1.5">
          {PRESETS.map((p) => (
            <button key={p.key} type="button" onClick={() => applyPreset(p.key)} title={p.label}
              className="rounded-md border p-1 text-[10px] text-muted-foreground hover:border-primary hover:text-foreground">
              <Thumb outline={preset(p.key, 100, 80)} />
              {p.label}
            </button>
          ))}
        </div>
      </div>
      <div className="flex gap-2">
        <Button size="sm" variant={tool === "shape" ? "default" : "outline"} className="flex-1" onClick={() => st.setTool(tool === "shape" ? "select" : "shape")}>
          <PenLine /> {tool === "shape" ? "Done" : "Edit shape"}
        </Button>
        {shaped ? <Button size="sm" variant="ghost" onClick={() => st.setOutline(undefined)} title="Back to a plain rectangle">Reset</Button> : null}
      </div>
      {tool === "shape" ? (
        <p className="text-[11px] leading-relaxed text-muted-foreground">Drag a corner to move it. Drag the diamond on an edge sideways to curve it. Double-click an edge to add a corner. Select a corner and press Delete to remove it.</p>
      ) : null}
      {problems.length ? <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-destructive">{problems.map((p) => <li key={p}>{p}</li>)}</ul> : null}

      {shaped ? (
        <div className="grid grid-cols-2 gap-2 text-xs">
          <div className="space-y-1">
            <Label className="text-[11px] text-muted-foreground">Outer wall (cm)</Label>
            <Num label="Outer wall thickness" step={1} min={0} value={doc.room.wall?.thickness ?? 0} onCommit={(v) => v <= 100 && st.setWallThickness(v)} />
          </div>
          <div className="space-y-1">
            <Label className="text-[11px] text-muted-foreground">Floor area</Label>
            <p className="h-7 leading-7 tabular-nums">{unit === "ft" ? `${Math.round(areaM2(outline) * 10.7639)} sq ft` : `${areaM2(outline).toFixed(1)} m²`}</p>
          </div>
        </div>
      ) : null}

      <div>
        <button type="button" className="text-xs font-medium text-primary hover:underline" onClick={() => setShowCorners((v) => !v)}>
          {showCorners ? "Hide exact measurements" : "Type exact measurements"}
        </button>
        {showCorners ? (
          <div className="mt-2 space-y-1">
            <div className="grid grid-cols-[1.2rem_1fr_1fr_1fr_1fr_1fr] gap-1 text-[10px] text-muted-foreground">
              <span>#</span><span>X</span><span>Y</span><span title="Corner radius">Round</span><span title="Length of the edge to the next corner">Edge</span><span title="How far the edge curves out">Curve</span>
            </div>
            {outline.map((c, i) => (
              <div key={i} className="grid grid-cols-[1.2rem_1fr_1fr_1fr_1fr_1fr] items-center gap-1">
                <span className="text-[10px] text-muted-foreground">{i + 1}</span>
                <Num label={`Corner ${i + 1} X (${unit})`} value={d(c.x)} onCommit={(v) => st.setOutline(outline.map((k, j) => (j === i ? { ...k, x: Math.round(cm(v)) } : k)))} />
                <Num label={`Corner ${i + 1} Y (${unit})`} value={d(c.y)} onCommit={(v) => st.setOutline(outline.map((k, j) => (j === i ? { ...k, y: Math.round(cm(v)) } : k)))} />
                <Num label={`Corner ${i + 1} radius (${unit})`} min={0} value={d(c.r ?? 0)} className={!canRound(outline, i) && !c.r ? "opacity-40" : undefined}
                  onCommit={(v) => st.setOutline(outline.map((k, j) => (j === i ? { ...k, r: Math.min(Math.round(cm(v)), maxRadius(outline, i)) || undefined } : k)))} />
                <Num label={`Edge ${i + 1} length (${unit})`} min={0.01} value={d(Math.round(edgeLength(outline, i)))} onCommit={(v) => setLength(i, cm(v))} />
                <Num label={`Edge ${i + 1} curve (${unit})`} value={d(c.bend ?? 0)} onCommit={(v) => st.setOutline(outline.map((k, j) => (j === i ? { ...k, bend: Math.round(cm(v)) || undefined } : k)))} />
              </div>
            ))}
            <p className="text-[10px] leading-relaxed text-muted-foreground">Corners go clockwise. A positive curve bows the edge outward; rounding works between two straight edges.</p>
          </div>
        ) : null}
      </div>

      {plan ? <PlanImage plan={plan} unit={unit} /> : null}
    </div>
  );
}

function PlanImage({ plan, unit }: { plan: PlanImageControls; unit: DisplayUnit }) {
  const doc = useEditor((s) => s.doc);
  const tool = useEditor((s) => s.tool);
  const calibration = useEditor((s) => s.calibration);
  const st = useEditor.getState();
  const file = React.useRef<HTMLInputElement>(null);
  const [busy, setBusy] = React.useState(false);
  const [distance, setDistance] = React.useState("");
  const bg = doc.background;

  const upload = async (f: File) => {
    setBusy(true);
    try {
      await plan.upload(f);
      if (!doc.background) st.setBackground({ x: 0, y: 0, width: doc.room.width, height: doc.room.width * 0.75, opacity: 0.5 });
      // keep the picture's own proportions
      const img = new window.Image();
      img.onload = () => {
        const b = useEditor.getState().doc.background;
        if (b && img.width) st.setBackground({ height: Math.round((b.width * img.height) / img.width) });
        URL.revokeObjectURL(img.src);
      };
      img.src = URL.createObjectURL(f);
      st.setTool("plan");
      toast.success("Plan added: drag it into place, then set its scale");
    } catch (e) {
      toast.error(e instanceof ApiError ? e.summary : "Could not upload the picture");
    } finally {
      setBusy(false);
      if (file.current) file.current.value = "";
    }
  };
  const remove = async () => {
    if (!window.confirm("Remove the floor-plan picture?")) return;
    setBusy(true);
    try {
      await plan.remove();
      st.setBackground(null);
      if (tool === "plan") st.setTool("select");
    } catch (e) {
      toast.error(e instanceof ApiError ? e.summary : "Could not remove the picture");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2 rounded-md border p-3">
      <p className="text-xs font-medium">Floor-plan picture</p>
      <input ref={file} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
      {!plan.has ? (
        <>
          <p className="text-[11px] leading-relaxed text-muted-foreground">Trace over a photo or drawing of the real floor. PNG, JPEG or WebP; export a PDF page as an image.</p>
          <Button size="sm" variant="outline" className="w-full" disabled={busy} onClick={() => file.current?.click()}>{busy ? <Loader2 className="animate-spin" /> : <ImagePlus />} Add picture</Button>
        </>
      ) : (
        <>
          <div className="flex items-center gap-1">
            <Button size="sm" variant={tool === "plan" && !calibration ? "default" : "outline"} className="flex-1" onClick={() => st.setTool(tool === "plan" ? "select" : "plan")} disabled={!!bg?.locked}>
              {tool === "plan" && !calibration ? "Done" : "Move"}
            </Button>
            <Button size="icon" variant="ghost" className="h-8 w-8" title={bg?.locked ? "Unlock" : "Lock in place"} aria-label={bg?.locked ? "Unlock picture" : "Lock picture"} onClick={() => st.setBackground({ locked: !bg?.locked })}>{bg?.locked ? <Lock /> : <Unlock />}</Button>
            <Button size="icon" variant="ghost" className="h-8 w-8" title={bg?.hidden ? "Show" : "Hide"} aria-label={bg?.hidden ? "Show picture" : "Hide picture"} onClick={() => st.setBackground({ hidden: !bg?.hidden })}>{bg?.hidden ? <EyeOff /> : <Eye />}</Button>
            <Button size="icon" variant="ghost" className="h-8 w-8" title="Remove" aria-label="Remove picture" disabled={busy} onClick={remove}><Trash2 /></Button>
          </div>
          <div className="space-y-1">
            <Label className="text-[11px] text-muted-foreground">Fade</Label>
            <input type="range" min={0.1} max={1} step={0.05} value={bg?.opacity ?? 0.5} className="w-full" aria-label="Picture opacity"
              onChange={(e) => st.setBackground({ opacity: Number(e.target.value) })} />
          </div>
          {calibration ? (
            <div className="space-y-2 rounded-md bg-muted/60 p-2 text-[11px]">
              {calibration.length < 2 ? (
                <p>Click two points on the picture whose real distance you know ({calibration.length}/2), such as the ends of a wall.</p>
              ) : (
                <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); const v = Number(distance); if (v > 0) { st.applyCalibration(fromDisplay(v, unit)); setDistance(""); toast.success("Scale set"); } }}>
                  <Label htmlFor="cal-d" className="text-[11px]">Real distance between them ({unit})</Label>
                  <Input id="cal-d" type="number" step={0.01} min={0.01} className="h-7 text-xs" value={distance} onChange={(e) => setDistance(e.target.value)} autoFocus />
                  <Button type="submit" size="sm" className="w-full" disabled={!(Number(distance) > 0)}>Apply scale</Button>
                </form>
              )}
              <Button size="sm" variant="ghost" className="h-7 w-full" onClick={st.cancelCalibration}><X /> Cancel</Button>
            </div>
          ) : (
            <Button size="sm" variant="outline" className="w-full" onClick={st.startCalibration} disabled={!bg}><Ruler /> Set scale</Button>
          )}
          {bg ? <p className="text-[10px] text-muted-foreground">Picture spans {toDisplay(bg.width, unit)} × {toDisplay(bg.height, unit)} {unit}</p> : null}
        </>
      )}
    </div>
  );
}
