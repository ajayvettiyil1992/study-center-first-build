import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Tags, Wand2 } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { Field, FormError } from "@/components/forms";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input, Select } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { PARKING_CATEGORIES } from "@/editor/types";
import { useOptions } from "@/hooks/useResource";
import { api, ApiError } from "@/services/api";
import type { Paginated } from "@/types/api";
import type { Room, Seat, SeatCategory } from "@/types/api";
import { cn } from "@/utils/cn";

interface Row {
  seat: Seat;
  name: string;
  category: string;
}

async function allSeats(roomId: string): Promise<Seat[]> {
  const out: Seat[] = [];
  for (let page = 1; page < 50; page++) {
    const r = await api.get<Paginated<Seat>>("/seats/", { room: roomId, ordering: "seat_number", page_size: 100, page });
    out.push(...r.results);
    if (!r.next) break;
  }
  return out;
}

/** "A" + 1 + 2 digits -> A01, A02, ... */
export function numbered(prefix: string, start: number, digits: number, i: number): string {
  return `${prefix}${String(start + i).padStart(digits, "0")}`;
}

/** Rename seats and set their categories for one room, one at a time or many at once. Works in designed rooms too. */
export function RelabelSeatsDialog({ room, open, onOpenChange }: { room: Room | undefined; open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const seats = useQuery({ queryKey: ["seats", "relabel", room?.id], queryFn: () => allSeats(room!.id), enabled: open && !!room });
  const cats = useOptions<SeatCategory>("seat-categories", { for_branch: room?.branch, ordering: "sort_order" }, open && !!room);
  const parking = room?.category === "parking";
  const choices = (cats.data ?? []).filter((c) => PARKING_CATEGORIES.has(c.code) === parking);

  const [rows, setRows] = React.useState<Row[]>([]);
  const [picked, setPicked] = React.useState<Set<string>>(new Set());
  const [prefix, setPrefix] = React.useState("A");
  const [start, setStart] = React.useState(1);
  const [digits, setDigits] = React.useState(2);
  const [bulkCat, setBulkCat] = React.useState("");
  const [err, setErr] = React.useState("");
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (!open || !seats.data) return;
    setRows(seats.data.map((s) => ({ seat: s, name: s.seat_number, category: s.category })));
    setPicked(new Set());
    setErr("");
  }, [open, seats.data]);

  const changed = rows.filter((r) => r.name.trim() !== r.seat.seat_number || r.category !== r.seat.category);
  const dupes = React.useMemo(() => {
    const seen = new Map<string, number>();
    rows.forEach((r) => seen.set(r.name.trim().toUpperCase(), (seen.get(r.name.trim().toUpperCase()) ?? 0) + 1));
    return new Set([...seen].filter(([, n]) => n > 1).map(([k]) => k));
  }, [rows]);
  const targets = picked.size ? rows.filter((r) => picked.has(r.seat.id)) : rows;

  const update = (id: string, patch: Partial<Row>) => setRows((cur) => cur.map((r) => (r.seat.id === id ? { ...r, ...patch } : r)));
  const renumber = () => {
    const ids = targets.map((r) => r.seat.id);
    setRows((cur) => cur.map((r) => (ids.includes(r.seat.id) ? { ...r, name: numbered(prefix, start, digits, ids.indexOf(r.seat.id)) } : r)));
  };
  const setCategory = () => {
    if (!bulkCat) return;
    const ids = new Set(targets.map((r) => r.seat.id));
    setRows((cur) => cur.map((r) => (ids.has(r.seat.id) ? { ...r, category: bulkCat } : r)));
  };
  const allPicked = rows.length > 0 && picked.size === rows.length;

  const save = async () => {
    if (!room || !changed.length) return;
    setBusy(true);
    setErr("");
    try {
      await api.post("/seats/relabel/", {
        room: room.id,
        seats: changed.map((r) => ({
          id: r.seat.id,
          ...(r.name.trim() !== r.seat.seat_number ? { seat_number: r.name.trim() } : {}),
          ...(r.category !== r.seat.category ? { category: r.category } : {}),
        })),
      });
      toast.success(`${changed.length} ${changed.length === 1 ? "seat" : "seats"} updated`);
      ["seats", "rooms", "seat-categories", "layouts", "availability"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
      onOpenChange(false);
    } catch (e) {
      setErr(e instanceof ApiError ? e.summary : "Could not save");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="xl">
        <DialogHeader>
          <DialogTitle>Rename seats and set categories</DialogTitle>
          <DialogDescription>
            {room ? `Room ${room.number} ${room.name}. ` : ""}Edit names one by one, or tick seats and number them or give them a category in one go.
            {room?.has_layout ? " The floor design is updated too, so publishing again keeps your changes." : ""}
          </DialogDescription>
        </DialogHeader>
        {!room ? <p className="text-sm text-muted-foreground">Choose a room first.</p> : seats.isLoading ? <Skeleton className="h-64" /> : (
          <div className="space-y-4">
            <FormError message={err} />
            <div className="grid grid-cols-1 gap-3 rounded-2xl border bg-muted/30 p-3 lg:grid-cols-2">
              <div className="flex flex-wrap items-end gap-2">
                <Field label="Prefix" className="w-20"><Input value={prefix} onChange={(e) => setPrefix(e.target.value)} maxLength={8} /></Field>
                <Field label="From" className="w-20"><Input type="number" min={0} value={start} onChange={(e) => setStart(Math.max(0, Number(e.target.value) || 0))} /></Field>
                <Field label="Digits" className="w-20"><Input type="number" min={1} max={6} value={digits} onChange={(e) => setDigits(Math.min(6, Math.max(1, Number(e.target.value) || 1)))} /></Field>
                <Button type="button" variant="outline" onClick={renumber}><Wand2 /> Number {picked.size ? `${picked.size} ticked` : "all"}</Button>
                <span className="w-full text-xs text-muted-foreground">e.g. {numbered(prefix, start, digits, 0)}, {numbered(prefix, start, digits, 1)}, {numbered(prefix, start, digits, 2)} …</span>
              </div>
              <div className="flex flex-wrap items-end gap-2">
                <Field label="Category" className="min-w-40 flex-1">
                  <Select value={bulkCat} onChange={(e) => setBulkCat(e.target.value)} aria-label="Category for ticked seats">
                    <option value="">Choose…</option>
                    {choices.map((c) => <option key={c.id} value={c.id}>{c.name}{c.branch_name ? ` (${c.branch_name})` : ""}</option>)}
                  </Select>
                </Field>
                <Button type="button" variant="outline" onClick={setCategory} disabled={!bulkCat}><Tags /> Set for {picked.size ? `${picked.size} ticked` : "all"}</Button>
              </div>
            </div>
            <div className="max-h-[45vh] overflow-auto rounded-2xl border">
              <table className="w-full text-sm" data-testid="relabel-table">
                <thead className="sticky top-0 bg-card text-left text-xs text-muted-foreground">
                  <tr className="border-b">
                    <th className="w-10 p-2"><input type="checkbox" aria-label="Tick all seats" checked={allPicked} onChange={() => setPicked(allPicked ? new Set() : new Set(rows.map((r) => r.seat.id)))} /></th>
                    <th className="p-2">Now</th><th className="p-2">New name</th><th className="p-2">Category</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {rows.map((r) => {
                    const dup = dupes.has(r.name.trim().toUpperCase());
                    const dirty = r.name.trim() !== r.seat.seat_number || r.category !== r.seat.category;
                    return (
                      <tr key={r.seat.id} className={cn(dirty && "bg-primary/5")}>
                        <td className="p-2"><input type="checkbox" aria-label={`Tick ${r.seat.seat_number}`} checked={picked.has(r.seat.id)} onChange={() => setPicked((cur) => { const n = new Set(cur); if (n.has(r.seat.id)) n.delete(r.seat.id); else n.add(r.seat.id); return n; })} /></td>
                        <td className="p-2 font-mono text-muted-foreground">{r.seat.seat_number}</td>
                        <td className="p-2"><Input value={r.name} maxLength={20} aria-label={`New name for ${r.seat.seat_number}`} aria-invalid={dup || !r.name.trim()} className={cn("h-8 font-mono", (dup || !r.name.trim()) && "border-destructive")} onChange={(e) => update(r.seat.id, { name: e.target.value })} /></td>
                        <td className="p-2">
                          <Select className="h-8" value={r.category} aria-label={`Category for ${r.seat.seat_number}`} onChange={(e) => update(r.seat.id, { category: e.target.value })}>
                            {choices.some((c) => c.id === r.category) ? null : <option value={r.category}>{r.seat.category_name}</option>}
                            {choices.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                          </Select>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {dupes.size ? <p className="text-sm text-destructive">Two seats cannot have the same name: {[...dupes].slice(0, 5).join(", ")}</p> : null}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={save} disabled={busy || !changed.length || dupes.size > 0 || rows.some((r) => !r.name.trim())}>
            {busy ? <Loader2 className="animate-spin" /> : null} Save {changed.length ? `${changed.length} ${changed.length === 1 ? "change" : "changes"}` : ""}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
