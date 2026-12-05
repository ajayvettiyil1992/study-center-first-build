import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignHorizontalDistributeCenter,
  AlignStartHorizontal,
  AlignStartVertical,
  AlignVerticalDistributeCenter,
  Group as GroupIcon,
  Lock,
  Ungroup,
  Unlock,
} from "lucide-react";
import * as React from "react";
import { useShallow } from "zustand/react/shallow";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { SeatCategory } from "@/types/api";
import { TYPE_LABEL } from "./catalog";
import { fromDisplay, normaliseRotation, toDisplay, type DisplayUnit } from "./geometry";
import { findProblems } from "./operations";
import { selectSelectedObjects, useEditor } from "./store";
import { BAY_CATEGORY, PARKING_CATEGORIES, isBay, isBookable, vehicleOf, type LayoutObject, type Vehicle } from "./types";

/** Numeric input that commits on blur/Enter (one undo step per edit, not per keystroke). */
function NumberField({ label, value, onCommit, step = 1, suffix }: { label: string; value: number; onCommit: (v: number) => void; step?: number; suffix?: string }) {
  const [text, setText] = React.useState(String(value));
  React.useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const n = Number(text);
    if (Number.isFinite(n) && n !== value) onCommit(n);
    else setText(String(value));
  };
  return (
    <div className="space-y-1">
      <Label className="text-[11px] text-muted-foreground">{label}{suffix ? ` (${suffix})` : ""}</Label>
      <Input
        type="number"
        step={step}
        value={text}
        className="h-8 text-xs"
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()}
        aria-label={label}
      />
    </div>
  );
}

function TextField({ label, value, onCommit, invalid }: { label: string; value: string; onCommit: (v: string) => void; invalid?: string }) {
  const [text, setText] = React.useState(value);
  React.useEffect(() => setText(value), [value]);
  return (
    <div className="space-y-1">
      <Label className="text-[11px] text-muted-foreground">{label}</Label>
      <Input
        value={text}
        className="h-8 text-xs"
        aria-invalid={!!invalid}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => (text.trim() && text !== value ? onCommit(text.trim()) : setText(value))}
        onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()}
        aria-label={label}
      />
      {invalid ? <p className="text-[11px] text-destructive">{invalid}</p> : null}
    </div>
  );
}

function Geometry({ obj, unit }: { obj: LayoutObject; unit: DisplayUnit }) {
  const update = (patch: Partial<LayoutObject>) => useEditor.getState().updateObject(obj.id, patch);
  return (
    <div className="grid grid-cols-2 gap-2">
      <NumberField label="X" suffix={unit} step={0.01} value={toDisplay(obj.x, unit)} onCommit={(v) => update({ x: fromDisplay(v, unit) })} />
      <NumberField label="Y" suffix={unit} step={0.01} value={toDisplay(obj.y, unit)} onCommit={(v) => update({ y: fromDisplay(v, unit) })} />
      <NumberField label="Width" suffix={unit} step={0.01} value={toDisplay(obj.width, unit)} onCommit={(v) => v > 0 && update({ width: fromDisplay(v, unit) })} />
      <NumberField label="Depth" suffix={unit} step={0.01} value={toDisplay(obj.height, unit)} onCommit={(v) => v > 0 && update({ height: fromDisplay(v, unit) })} />
      <NumberField label="Rotation" suffix="°" value={obj.rotation} onCommit={(v) => update({ rotation: normaliseRotation(v) })} />
    </div>
  );
}

export function PropertiesPanel({ categories: allCategories, zones = [], mode = "seats" }: { categories: SeatCategory[]; zones?: { code: string; name: string }[]; mode?: "seats" | "parking" }) {
  // the bay categories follow the vehicle; a seat chooses only among the seat ones
  const categories = React.useMemo(() => allCategories.filter((c) => !PARKING_CATEGORIES.has(c.code)), [allCategories]);
  // useShallow: the selector builds a new array each call; compare by element identity to avoid render loops.
  const selected = useEditor(useShallow(selectSelectedObjects));
  const unit = useEditor((s) => s.unit);
  const doc = useEditor((s) => s.doc);
  const st = useEditor.getState();
  const problems = React.useMemo(() => findProblems(doc), [doc]);

  if (!selected.length) {
    const seats = doc.objects.filter((o) => o.type === "seat");
    const bays = doc.objects.filter(isBay);
    return (
      <aside className="w-64 shrink-0 space-y-4 overflow-y-auto border-l bg-background p-4 text-sm">
        <h3 className="font-semibold">Room</h3>
        <div className="grid grid-cols-2 gap-2">
          <NumberField label="Width" suffix={unit} step={0.01} value={toDisplay(doc.room.width, unit)} onCommit={(v) => v > 0 && st.setRoomSize(fromDisplay(v, unit), doc.room.height)} />
          <NumberField label="Depth" suffix={unit} step={0.01} value={toDisplay(doc.room.height, unit)} onCommit={(v) => v > 0 && st.setRoomSize(doc.room.width, fromDisplay(v, unit))} />
          <NumberField label="Grid" suffix="cm" value={doc.grid?.size ?? 10} onCommit={(v) => v >= 1 && v <= 500 && st.setGridSize(v)} />
          <div className="space-y-1">
            <Label className="text-[11px] text-muted-foreground">Display unit</Label>
            <Select className="h-8 text-xs" value={unit} onChange={(e) => st.setUnit(e.target.value as DisplayUnit)} aria-label="Display unit">
              <option value="m">Metres</option>
              <option value="ft">Feet</option>
            </Select>
          </div>
        </div>
        <dl className="grid grid-cols-2 gap-y-1 rounded-md bg-muted/50 p-3 text-xs">
          <dt className="text-muted-foreground">Objects</dt><dd className="text-right">{doc.objects.length}</dd>
          {mode === "parking" || bays.length ? (
            <>
              <dt className="text-muted-foreground">Car bays</dt><dd className="text-right">{bays.filter((b) => vehicleOf(b) === "car").length}</dd>
              <dt className="text-muted-foreground">Two-wheeler bays</dt><dd className="text-right">{bays.filter((b) => vehicleOf(b) === "two_wheeler").length}</dd>
            </>
          ) : null}
          {mode === "seats" || seats.length ? (
            <>
              <dt className="text-muted-foreground">Seats</dt><dd className="text-right">{seats.length}</dd>
              <dt className="text-muted-foreground">Power sockets</dt><dd className="text-right">{seats.filter((s) => s.properties?.hasPowerSocket).length}</dd>
            </>
          ) : null}
          <dt className="text-muted-foreground">Problems</dt><dd className={`text-right ${problems.duplicateIds.size + problems.outsideIds.size ? "font-semibold text-destructive" : ""}`}>{problems.duplicateIds.size + problems.outsideIds.size}</dd>
        </dl>
        <p className="text-xs text-muted-foreground">Select an object to edit it. Drag on empty space to select several.</p>
      </aside>
    );
  }

  const single = selected.length === 1 ? selected[0] : null;
  const seats = selected.filter((o) => o.type === "seat");
  const bays = selected.filter(isBay);
  const anyLocked = selected.some((o) => o.locked);
  const grouped = selected.some((o) => o.groupId);

  return (
    <aside className="w-64 shrink-0 space-y-4 overflow-y-auto border-l bg-background p-4 text-sm">
      <div className="flex items-center justify-between">
        <h3 className="font-semibold">{single ? TYPE_LABEL[single.type] : `${selected.length} objects`}</h3>
        <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={anyLocked ? "Unlock" : "Lock"} title={anyLocked ? "Unlock" : "Lock position"}
          onClick={() => st.updateSelected(() => ({ locked: !anyLocked }))}>
          {anyLocked ? <Unlock /> : <Lock />}
        </Button>
      </div>

      {single ? <Geometry obj={single} unit={unit} /> : null}

      {single && isBookable(single) ? (
        <TextField
          label={isBay(single) ? "Bay number" : "Seat number"}
          value={single.seatNumber ?? ""}
          onCommit={(v) => st.updateObject(single.id, { seatNumber: v.slice(0, 20) })}
          invalid={problems.duplicateIds.has(single.id) ? "This number is already used in this room" : undefined}
        />
      ) : null}
      {single && !isBookable(single) ? (
        <TextField label="Label" value={single.label ?? ""} onCommit={(v) => st.updateObject(single.id, { label: v.slice(0, 100) })} />
      ) : null}
      {single?.type === "door" ? (
        <div className="space-y-1">
          <Label className="text-[11px] text-muted-foreground">Door swing</Label>
          <Select className="h-8 text-xs" value={single.properties?.swing ?? "right"} aria-label="Door swing"
            onChange={(e) => st.updateObject(single.id, { properties: { ...single.properties, swing: e.target.value as "left" | "right" | "none" } })}>
            <option value="right">Right</option>
            <option value="left">Left</option>
            <option value="none">Sliding / none</option>
          </Select>
        </div>
      ) : null}
      {single?.type === "label" ? (
        <NumberField label="Font size" suffix="cm" value={single.properties?.fontSize ?? 24} onCommit={(v) => v >= 4 && v <= 400 && st.updateObject(single.id, { properties: { ...single.properties, fontSize: v } })} />
      ) : null}

      {bays.length ? (
        <div className="space-y-3 rounded-md border p-3">
          <p className="text-xs font-medium">{bays.length > 1 ? `${bays.length} bays` : "Bay"}</p>
          <div className="space-y-1">
            <Label className="text-[11px] text-muted-foreground">Vehicle</Label>
            <Select className="h-8 text-xs" aria-label="Vehicle"
              value={bays.every((b) => vehicleOf(b) === vehicleOf(bays[0])) ? vehicleOf(bays[0]) : ""}
              onChange={(e) => {
                const vehicle = e.target.value as Vehicle;
                st.updateSelected((o) => (isBay(o) ? { properties: { ...o.properties, vehicle, category: BAY_CATEGORY[vehicle] } } : {}));
              }}>
              <option value="" disabled>Mixed</option>
              <option value="car">Car</option>
              <option value="two_wheeler">Two-wheeler</option>
            </Select>
          </div>
          <p className="text-[11px] leading-relaxed text-muted-foreground">The bay opens on its top edge; turn it so that edge faces the lane. Its price comes from the pricing rules for its vehicle.</p>
        </div>
      ) : null}

      {seats.length ? (
        <div className="space-y-3 rounded-md border p-3">
          <p className="text-xs font-medium">{seats.length > 1 ? `${seats.length} seats` : "Seat"}</p>
          <div className="space-y-1">
            <Label className="text-[11px] text-muted-foreground">Category</Label>
            <Select className="h-8 text-xs" aria-label="Seat category"
              value={seats.every((s) => s.properties?.category === seats[0].properties?.category) ? seats[0].properties?.category ?? "standard" : ""}
              onChange={(e) => {
                const cat = categories.find((c) => c.code === e.target.value);
                st.updateSelected((o) => (o.type === "seat" ? { properties: { ...o.properties, category: e.target.value, tier: cat?.is_premium ? "premium" : o.properties?.tier ?? "standard" } } : {}));
              }}>
              <option value="" disabled>Mixed</option>
              {categories.map((c) => <option key={c.id} value={c.code}>{c.name}</option>)}
            </Select>
          </div>
          <div className="space-y-1">
            <Label className="text-[11px] text-muted-foreground">Tier</Label>
            <Select className="h-8 text-xs" aria-label="Seat tier"
              value={seats.every((s) => (s.properties?.tier ?? "standard") === (seats[0].properties?.tier ?? "standard")) ? seats[0].properties?.tier ?? "standard" : ""}
              onChange={(e) => st.updateSelected((o) => (o.type === "seat" ? { properties: { ...o.properties, tier: e.target.value as "standard" | "premium" } } : {}))}>
              <option value="" disabled>Mixed</option>
              <option value="standard">Standard</option>
              <option value="premium">Premium</option>
            </Select>
          </div>
          {zones.length ? (
            <div className="space-y-1">
              <Label className="text-[11px] text-muted-foreground">Study zone</Label>
              <Select className="h-8 text-xs" aria-label="Study zone" value={seats[0].properties?.zone ?? ""}
                onChange={(e) => st.updateSelected((o) => (o.type === "seat" ? { properties: { ...o.properties, zone: e.target.value || null } } : {}))}>
                <option value="">None</option>
                {zones.map((z) => <option key={z.code} value={z.code}>{z.name}</option>)}
              </Select>
            </div>
          ) : null}
          <label className="flex items-center gap-2 text-xs">
            <input type="checkbox" checked={seats.every((s) => s.properties?.hasPowerSocket)}
              onChange={(e) => st.updateSelected((o) => (o.type === "seat" ? { properties: { ...o.properties, hasPowerSocket: e.target.checked } } : {}))} />
            Power socket
          </label>
        </div>
      ) : null}

      {selected.length > 1 ? (
        <div className="space-y-2">
          <p className="text-xs font-medium">Align &amp; distribute</p>
          <div className="grid grid-cols-4 gap-1">
            {([
              ["left", AlignStartVertical, "Align left"], ["center-x", AlignCenterVertical, "Align centres horizontally"],
              ["right", AlignEndVertical, "Align right"], ["top", AlignStartHorizontal, "Align top"],
              ["center-y", AlignCenterHorizontal, "Align centres vertically"], ["bottom", AlignEndHorizontal, "Align bottom"],
            ] as const).map(([mode, Icon, title]) => (
              <Button key={mode} variant="outline" size="icon" className="h-8 w-full" title={title} aria-label={title} onClick={() => st.align(mode)}><Icon /></Button>
            ))}
            <Button variant="outline" size="icon" className="h-8 w-full" title="Distribute horizontally" aria-label="Distribute horizontally" onClick={() => st.distribute("x")}><AlignHorizontalDistributeCenter /></Button>
            <Button variant="outline" size="icon" className="h-8 w-full" title="Distribute vertically" aria-label="Distribute vertically" onClick={() => st.distribute("y")}><AlignVerticalDistributeCenter /></Button>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" className="flex-1" onClick={() => st.group()}><GroupIcon /> Group</Button>
            {grouped ? <Button variant="outline" size="sm" className="flex-1" onClick={() => st.ungroup()}><Ungroup /> Ungroup</Button> : null}
          </div>
        </div>
      ) : grouped ? (
        <Button variant="outline" size="sm" onClick={() => st.ungroup()}><Ungroup /> Ungroup</Button>
      ) : null}
    </aside>
  );
}
