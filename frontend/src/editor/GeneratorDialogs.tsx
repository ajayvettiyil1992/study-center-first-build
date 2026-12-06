import * as React from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input, Select } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { previewGrid, type Scheme } from "@/features/spaces/numbering";
import type { SeatCategory } from "@/types/api";
import { generateSeatGrid, renumberSeats, type GridSpec } from "./operations";
import { useEditor } from "./store";
import { BAY_CATEGORY, PARKING_CATEGORIES, isBookable, type Vehicle } from "./types";

function Num({ label, value, onChange, min = 0, max = 100000 }: { label: string; value: number; onChange: (v: number) => void; min?: number; max?: number }) {
  return (
    <div className="space-y-1">
      <Label className="text-xs">{label}</Label>
      <Input type="number" value={value} min={min} max={max} onChange={(e) => onChange(Math.min(max, Math.max(min, Number(e.target.value) || 0)))} aria-label={label} />
    </div>
  );
}

function PatternFields({ p, set }: { p: { scheme: Scheme; prefix: string; padding: number; start: number; startRow: number }; set: (patch: Partial<typeof p>) => void }) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
      <div className="space-y-1">
        <Label className="text-xs">Numbering</Label>
        <Select value={p.scheme} onChange={(e) => set({ scheme: e.target.value as Scheme })} aria-label="Numbering scheme">
          <option value="row_letter">A01, A02…</option>
          <option value="row_number">1-01, 1-02…</option>
          <option value="sequential">001, 002…</option>
        </Select>
      </div>
      <div className="space-y-1">
        <Label className="text-xs">Prefix</Label>
        <Input value={p.prefix} maxLength={8} onChange={(e) => set({ prefix: e.target.value })} aria-label="Prefix" />
      </div>
      <Num label="Digits" value={p.padding} min={1} max={6} onChange={(v) => set({ padding: v })} />
      <Num label="First number" value={p.start} max={9999} onChange={(v) => set({ start: v })} />
      <Num label="Row offset" value={p.startRow} max={700} onChange={(v) => set({ startRow: v })} />
    </div>
  );
}

const SEAT_GRID: GridSpec = {
  rows: 4, columns: 6, originX: 60, originY: 60, seatWidth: 60, seatHeight: 60, spacingX: 30, spacingY: 60,
  scheme: "row_letter", prefix: "", padding: 2, start: 1, startRow: 0, rotation: 0,
  properties: { category: "standard", tier: "standard", hasPowerSocket: false },
};
/** Bays sit side by side sharing their painted lines, one row facing the lane. */
const BAY_GRID: Record<Vehicle, GridSpec> = {
  car: {
    type: "parking_bay", rows: 1, columns: 8, originX: 0, originY: 0, seatWidth: 250, seatHeight: 500, spacingX: 0, spacingY: 600,
    scheme: "sequential", prefix: "P", padding: 2, start: 1, startRow: 0, rotation: 0, properties: { vehicle: "car", category: BAY_CATEGORY.car },
  },
  two_wheeler: {
    type: "parking_bay", rows: 1, columns: 12, originX: 0, originY: 0, seatWidth: 100, seatHeight: 200, spacingX: 0, spacingY: 400,
    scheme: "sequential", prefix: "T", padding: 2, start: 1, startRow: 0, rotation: 0, properties: { vehicle: "two_wheeler", category: BAY_CATEGORY.two_wheeler },
  },
};

export function GridGeneratorDialog({ open, onOpenChange, categories, mode = "seats" }: { open: boolean; onOpenChange: (o: boolean) => void; categories: SeatCategory[]; mode?: "seats" | "parking" }) {
  const parking = mode === "parking";
  const [spec, setSpec] = React.useState<GridSpec>(parking ? BAY_GRID.car : SEAT_GRID);
  React.useEffect(() => { setSpec(parking ? BAY_GRID.car : SEAT_GRID); }, [parking]);
  const noun = parking ? "bays" : "seats";
  const set = (patch: Partial<GridSpec>) => setSpec((s) => ({ ...s, ...patch }));
  const doc = useEditor((s) => s.doc);
  const preview = previewGrid(spec, Math.min(spec.rows, 5), Math.min(spec.columns, 8));
  const totalW = spec.columns * spec.seatWidth + (spec.columns - 1) * spec.spacingX;
  const totalH = spec.rows * spec.seatHeight + (spec.rows - 1) * spec.spacingY;
  const fits = spec.originX + totalW <= doc.room.width && spec.originY + totalH <= doc.room.height;
  const existing = new Set(doc.objects.filter(isBookable).map((o) => o.seatNumber?.toUpperCase()));
  const clashes = previewGrid(spec, spec.rows, spec.columns).flat().filter((n) => existing.has(n.toUpperCase()));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>Row &amp; column generator</DialogTitle>
          <DialogDescription>
            {parking ? "Adds rows of parking bays, each opening towards the top of the plan unless you turn them. " : "Adds a grid of seats. "}
            Dimensions in centimetres from the room's top-left corner.
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Num label="Rows" value={spec.rows} min={1} max={50} onChange={(v) => set({ rows: v })} />
          <Num label="Columns" value={spec.columns} min={1} max={50} onChange={(v) => set({ columns: v })} />
          <Num label="Start X" value={spec.originX} onChange={(v) => set({ originX: v })} />
          <Num label="Start Y" value={spec.originY} onChange={(v) => set({ originY: v })} />
          <Num label={parking ? "Bay width" : "Seat width"} value={spec.seatWidth} min={10} onChange={(v) => set({ seatWidth: v })} />
          <Num label={parking ? "Bay length" : "Seat depth"} value={spec.seatHeight} min={10} onChange={(v) => set({ seatHeight: v })} />
          <Num label="Gap between columns" value={spec.spacingX} onChange={(v) => set({ spacingX: v })} />
          <Num label="Gap between rows" value={spec.spacingY} onChange={(v) => set({ spacingY: v })} />
          {parking ? (
            <div className="space-y-1">
              <Label className="text-xs">Vehicle</Label>
              <Select value={spec.properties.vehicle ?? "car"} aria-label="Vehicle"
                onChange={(e) => { const v = e.target.value as Vehicle; setSpec({ ...BAY_GRID[v], originX: spec.originX, originY: spec.originY, rows: spec.rows }); }}>
                <option value="car">Car</option>
                <option value="two_wheeler">Two-wheeler</option>
              </Select>
            </div>
          ) : (
            <div className="space-y-1">
              <Label className="text-xs">Category</Label>
              <Select value={spec.properties.category} aria-label="Category"
                onChange={(e) => {
                  const cat = categories.find((c) => c.code === e.target.value);
                  set({ properties: { ...spec.properties, category: e.target.value, tier: cat?.is_premium ? "premium" : "standard" } });
                }}>
                {categories.filter((c) => !PARKING_CATEGORIES.has(c.code)).map((c) => <option key={c.id} value={c.code}>{c.name}</option>)}
              </Select>
            </div>
          )}
          <div className="space-y-1">
            <Label className="text-xs">Facing</Label>
            <Select value={spec.rotation} onChange={(e) => set({ rotation: Number(e.target.value) })} aria-label="Facing">
              <option value={0}>{parking ? "Opens up (lane above)" : "Up (towards top wall)"}</option>
              <option value={90}>Right</option>
              <option value={180}>Down</option>
              <option value={270}>Left</option>
            </Select>
          </div>
          {parking ? null : (
            <label className="flex items-end gap-2 pb-2 text-sm sm:col-span-2">
              <input type="checkbox" checked={!!spec.properties.hasPowerSocket} onChange={(e) => set({ properties: { ...spec.properties, hasPowerSocket: e.target.checked } })} />
              Power socket at every seat
            </label>
          )}
        </div>
        <PatternFields p={spec} set={set} />
        <div className="rounded-md border bg-muted/30 p-3">
          <p className="mb-2 text-xs text-muted-foreground">
            {spec.rows * spec.columns} {noun} · block {(totalW / 100).toFixed(2)} × {(totalH / 100).toFixed(2)} m
            {!fits ? <span className="ml-2 font-medium text-amber-700">Extends beyond the room</span> : null}
            {clashes.length ? <span className="ml-2 font-medium text-destructive">{clashes.length} number(s) already used: {clashes.slice(0, 5).join(", ")}</span> : null}
          </p>
          <div className="space-y-1 overflow-x-auto">
            {preview.map((row, i) => (
              <div key={i} className="flex gap-1">
                {row.map((n) => <span key={n} className="min-w-[44px] rounded bg-emerald-50 px-1.5 py-1 text-center font-mono text-[11px] text-emerald-800">{n}</span>)}
              </div>
            ))}
          </div>
        </div>
        <DialogFooter>
          <Button
            disabled={clashes.length > 0}
            onClick={() => {
              useEditor.getState().addObjects(generateSeatGrid(spec));
              onOpenChange(false);
            }}
          >
            Add {spec.rows * spec.columns} {noun}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function RenumberDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [p, setP] = React.useState({ scheme: "row_letter" as Scheme, prefix: "", padding: 2, start: 1, startRow: 0 });
  const [tolerance, setTolerance] = React.useState(30);
  const selected = useEditor((s) => s.selected);
  const doc = useEditor((s) => s.doc);
  const selectedSeats = doc.objects.filter((o) => isBookable(o) && selected.includes(o.id));
  const target = selectedSeats.length ? selectedSeats : doc.objects.filter(isBookable);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>Auto-number seats</DialogTitle>
          <DialogDescription>
            Renumbers {selectedSeats.length ? `the ${selectedSeats.length} selected seats` : `all ${target.length} seats`} in reading order: rows top to bottom, seats left to right.
          </DialogDescription>
        </DialogHeader>
        <PatternFields p={p} set={(patch) => setP((s) => ({ ...s, ...patch }))} />
        <div className="w-48">
          <Num label="Row tolerance (cm)" value={tolerance} min={1} max={500} onChange={setTolerance} />
        </div>
        <DialogFooter>
          <Button
            disabled={!target.length}
            onClick={() => {
              const ids = new Set(target.map((o) => o.id));
              useEditor.getState().commit((d) => ({ ...d, objects: renumberSeats(d.objects, ids, p, tolerance) }));
              onOpenChange(false);
            }}
          >
            Renumber {target.length} seats
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
