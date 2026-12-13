import { zodResolver } from "@hookform/resolvers/zod";
import { Grid3x3, Pencil, Plug, Plus, Tags, Trash2 } from "lucide-react";
import * as React from "react";
import { useForm } from "react-hook-form";
import { Link, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { z } from "zod";
import { DataTable, SearchInput, useTableState } from "@/components/data-table";
import { applyServerErrors, Field, FormError } from "@/components/forms";
import { PageHeader, StatusBadge, Toolbar } from "@/components/page";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input, Select } from "@/components/ui/input";
import { useList, useOptions, useRemove, useSave } from "@/hooks/useResource";
import { api } from "@/services/api";
import { can, useAuth } from "@/stores/auth";
import type { Room, Seat, SeatCategory, StudyZone } from "@/types/api";
import { useQueryClient } from "@tanstack/react-query";
import { previewGrid, type Scheme } from "./numbering";
import { RelabelSeatsDialog } from "./RelabelSeatsDialog";

const seatSchema = z.object({
  room: z.string().uuid("Select a room"),
  seat_number: z.string().min(1).max(20),
  category: z.string().uuid("Select a category"),
  zone: z.string(),
  tier: z.enum(["standard", "premium"]),
  has_power_socket: z.boolean(),
  is_active: z.boolean(),
  maintenance_status: z.enum(["ok", "under_maintenance"]),
  x: z.coerce.number().min(0),
  y: z.coerce.number().min(0),
  width: z.coerce.number().min(1),
  height: z.coerce.number().min(1),
  rotation: z.coerce.number().min(0).max(359.99),
  notes: z.string().max(255),
});
type SeatValues = z.infer<typeof seatSchema>;

function SeatForm({ initial, roomId, onDone }: { initial?: Seat; roomId?: string; onDone: () => void }) {
  const user = useAuth((s) => s.user);
  const rooms = useOptions<Room>("rooms");
  const categories = useOptions<SeatCategory>("seat-categories");
  const save = useSave<Seat>("seats", { invalidate: ["rooms"] });
  const [formError, setFormError] = React.useState<string>();
  const form = useForm<SeatValues>({
    resolver: zodResolver(seatSchema),
    defaultValues: {
      room: initial?.room ?? roomId ?? "", seat_number: initial?.seat_number ?? "", category: initial?.category ?? "",
      zone: initial?.zone ?? "", tier: initial?.tier ?? "standard", has_power_socket: initial?.has_power_socket ?? false,
      is_active: initial?.is_active ?? true, maintenance_status: initial?.maintenance_status ?? "ok",
      x: Number(initial?.x ?? 0), y: Number(initial?.y ?? 0), width: Number(initial?.width ?? 60),
      height: Number(initial?.height ?? 60), rotation: Number(initial?.rotation ?? 0), notes: initial?.notes ?? "",
    },
  });
  const room = form.watch("room");
  const zones = useOptions<StudyZone>("zones", { room }, !!room);
  // Categories this room's branch can use: organisation-wide ones and the branch's own.
  const roomBranch = rooms.data?.find((r) => r.id === room)?.branch;
  const branchCats = useOptions<SeatCategory>("seat-categories", { for_branch: roomBranch }, !!roomBranch);
  const catChoices = roomBranch ? branchCats.data : categories.data;
  const e = form.formState.errors;
  const submit = form.handleSubmit(async ({ room: r, zone, ...rest }) => {
    try {
      const data = {
        ...rest, zone: zone || null, x: String(rest.x), y: String(rest.y), width: String(rest.width),
        height: String(rest.height), rotation: String(rest.rotation),
      };
      await save.mutateAsync({ id: initial?.id, data: initial ? data : { room: r, ...data } });
      toast.success(initial ? "Seat updated" : "Seat created");
      onDone();
    } catch (err) {
      setFormError(applyServerErrors(form, err, Object.keys(seatSchema.shape)));
    }
  });
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <FormError message={formError} />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Room" error={e.room?.message} className="sm:col-span-2">
          <Select {...form.register("room")} disabled={!!initial}>
            <option value="">Select…</option>
            {rooms.data?.filter((r) => initial || can(user, "spaces.manage", { branchId: r.branch })).map((r) => (
              <option key={r.id} value={r.id}>{r.branch_name} · {r.number} {r.name}</option>
            ))}
          </Select>
        </Field>
        <Field label="Seat number" error={e.seat_number?.message}><Input placeholder="A01" {...form.register("seat_number")} /></Field>
        <Field label="Category" error={e.category?.message}>
          <Select {...form.register("category")}>
            <option value="">Select…</option>
            {catChoices?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
        <Field label="Study zone" error={e.zone?.message}>
          <Select {...form.register("zone")}>
            <option value="">None</option>
            {zones.data?.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
          </Select>
        </Field>
        <Field label="Tier" error={e.tier?.message}>
          <Select {...form.register("tier")}><option value="standard">Standard</option><option value="premium">Premium</option></Select>
        </Field>
        <Field label="Maintenance" error={e.maintenance_status?.message}>
          <Select {...form.register("maintenance_status")}><option value="ok">Operational</option><option value="under_maintenance">Under maintenance</option></Select>
        </Field>
        <div className="flex items-end gap-4 pb-2 text-sm">
          <label className="flex items-center gap-2"><input type="checkbox" {...form.register("has_power_socket")} /> Power socket</label>
          <label className="flex items-center gap-2"><input type="checkbox" {...form.register("is_active")} /> Active</label>
        </div>
      </div>
      <fieldset className="rounded-2xl border p-3">
        <legend className="px-1 text-xs text-muted-foreground">Layout geometry (cm, degrees). The floor designer sets this visually from milestone 2.</legend>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          {(["x", "y", "width", "height", "rotation"] as const).map((k) => (
            <Field key={k} label={k.toUpperCase()} error={e[k]?.message}><Input type="number" step="0.01" {...form.register(k)} /></Field>
          ))}
        </div>
      </fieldset>
      <Field label="Notes" error={e.notes?.message}><Input {...form.register("notes")} /></Field>
      <DialogFooter><Button type="submit" disabled={form.formState.isSubmitting}>{initial ? "Save changes" : "Create seat"}</Button></DialogFooter>
    </form>
  );
}

const bulkSchema = z.object({
  room: z.string().uuid("Select a room"),
  category: z.string().uuid("Select a category"),
  rows: z.coerce.number().int().min(1).max(50),
  columns: z.coerce.number().int().min(1).max(50),
  scheme: z.enum(["row_letter", "row_number", "sequential"]),
  prefix: z.string().max(8),
  padding: z.coerce.number().int().min(1).max(6),
  start: z.coerce.number().int().min(0),
  start_row: z.coerce.number().int().min(0),
  seat_width: z.coerce.number().min(1),
  seat_height: z.coerce.number().min(1),
  spacing_x: z.coerce.number().min(0),
  spacing_y: z.coerce.number().min(0),
  tier: z.enum(["standard", "premium"]),
  has_power_socket: z.boolean(),
});
type BulkValues = z.infer<typeof bulkSchema>;

function BulkGenerateForm({ roomId, onDone }: { roomId?: string; onDone: () => void }) {
  const user = useAuth((s) => s.user);
  const qc = useQueryClient();
  const rooms = useOptions<Room>("rooms");
  const categories = useOptions<SeatCategory>("seat-categories");
  const [formError, setFormError] = React.useState<string>();
  const form = useForm<BulkValues>({
    resolver: zodResolver(bulkSchema),
    defaultValues: {
      room: roomId ?? "", category: "", rows: 4, columns: 6, scheme: "row_letter", prefix: "", padding: 2, start: 1,
      start_row: 0, seat_width: 60, seat_height: 60, spacing_x: 30, spacing_y: 60, tier: "standard", has_power_socket: false,
    },
  });
  React.useEffect(() => {
    const std = categories.data?.find((c) => c.code === "standard");
    if (std && !form.getValues("category")) form.setValue("category", std.id);
  }, [categories.data, form]);
  const v = form.watch();
  const rowsN = Math.min(Number(v.rows) || 0, 50);
  const colsN = Math.min(Number(v.columns) || 0, 50);
  const preview = previewGrid(
    { scheme: v.scheme as Scheme, prefix: v.prefix ?? "", padding: Number(v.padding) || 2, start: Number(v.start) || 0, startRow: Number(v.start_row) || 0 },
    Math.min(rowsN, 6),
    Math.min(colsN, 8),
  );
  const e = form.formState.errors;
  const submit = form.handleSubmit(async (values) => {
    setFormError(undefined);
    try {
      const created = await api.post<Seat[]>("/seats/bulk-generate/", values);
      qc.invalidateQueries({ queryKey: ["seats"] });
      qc.invalidateQueries({ queryKey: ["rooms"] });
      qc.invalidateQueries({ queryKey: ["overview"] });
      toast.success(`${created.length} seats generated`);
      onDone();
    } catch (err) {
      setFormError(applyServerErrors(form, err, Object.keys(bulkSchema.shape)));
    }
  });
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <FormError message={formError} />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Room" error={e.room?.message}>
          <Select {...form.register("room")}>
            <option value="">Select…</option>
            {rooms.data?.filter((r) => can(user, "spaces.manage", { branchId: r.branch })).map((r) => (
              <option key={r.id} value={r.id}>{r.branch_name} · {r.number} {r.name}</option>
            ))}
          </Select>
        </Field>
        <Field label="Category" error={e.category?.message}>
          <Select {...form.register("category")}>
            {categories.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Field label="Rows" error={e.rows?.message}><Input type="number" {...form.register("rows")} /></Field>
        <Field label="Columns" error={e.columns?.message}><Input type="number" {...form.register("columns")} /></Field>
        <Field label="Numbering" error={e.scheme?.message}>
          <Select {...form.register("scheme")}>
            <option value="row_letter">A01, A02…</option>
            <option value="row_number">1-01, 1-02…</option>
            <option value="sequential">001, 002…</option>
          </Select>
        </Field>
        <Field label="Prefix" error={e.prefix?.message}><Input placeholder="optional" {...form.register("prefix")} /></Field>
        <Field label="Digits" error={e.padding?.message}><Input type="number" {...form.register("padding")} /></Field>
        <Field label="First number" error={e.start?.message}><Input type="number" {...form.register("start")} /></Field>
        <Field label="Row offset" error={e.start_row?.message} hint="1 starts at B"><Input type="number" {...form.register("start_row")} /></Field>
        <Field label="Tier"><Select {...form.register("tier")}><option value="standard">Standard</option><option value="premium">Premium</option></Select></Field>
        <Field label="Seat W (cm)" error={e.seat_width?.message}><Input type="number" {...form.register("seat_width")} /></Field>
        <Field label="Seat D (cm)" error={e.seat_height?.message}><Input type="number" {...form.register("seat_height")} /></Field>
        <Field label="Gap X (cm)" error={e.spacing_x?.message}><Input type="number" {...form.register("spacing_x")} /></Field>
        <Field label="Gap Y (cm)" error={e.spacing_y?.message}><Input type="number" {...form.register("spacing_y")} /></Field>
      </div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" {...form.register("has_power_socket")} /> Every seat has a power socket</label>
      <div className="rounded-2xl border bg-muted/30 p-3">
        <p className="mb-2 text-xs text-muted-foreground">Preview · {rowsN * colsN} seats{rowsN > 6 || colsN > 8 ? " (first rows/columns shown)" : ""}</p>
        <div className="space-y-1 overflow-x-auto">
          {preview.map((row, i) => (
            <div key={i} className="flex gap-1">
              {row.map((label) => (
                <span key={label} className="min-w-[44px] rounded bg-seat-available/15 px-1.5 py-1 text-center font-mono text-[11px] text-emerald-800">{label}</span>
              ))}
            </div>
          ))}
        </div>
      </div>
      <DialogFooter><Button type="submit" disabled={form.formState.isSubmitting}>Generate {rowsN * colsN} seats</Button></DialogFooter>
    </form>
  );
}

export function SeatsPage() {
  const user = useAuth((s) => s.user);
  const [params] = useSearchParams();
  const t = useTableState({ ordering: "seat_number", filters: params.get("room") ? { room: params.get("room")! } : {} });
  const rooms = useOptions<Room>("rooms");
  const categories = useOptions<SeatCategory>("seat-categories");
  const list = useList<Seat>("seats", t.query);
  const remove = useRemove("seats", { label: "Seat", invalidate: ["rooms"] });
  const [editing, setEditing] = React.useState<Seat | null | undefined>(undefined);
  const [bulk, setBulk] = React.useState(false);
  const [deleting, setDeleting] = React.useState<Seat | null>(null);
  const [relabel, setRelabel] = React.useState(false);
  const room = rooms.data?.find((r) => r.id === t.filters.room);
  const manage = can(user, "spaces.manage") && !room?.has_layout;
  const canRelabel = !!room && can(user, "spaces.manage", { branchId: room.branch });

  return (
    <>
      <PageHeader
        title="Seats"
        description={room ? `${room.branch_name} · Room ${room.number} ${room.name}` : "Individual bookable seats across your rooms."}
        crumbs={[{ label: "Admin", to: "/admin" }, { label: "Rooms", to: "/admin/rooms" }, { label: "Seats" }]}
        actions={manage || canRelabel ? (
          <>
            {canRelabel ? <Button variant="outline" onClick={() => setRelabel(true)}><Tags /> Rename & categories</Button> : null}
            {manage ? <Button variant="outline" onClick={() => setBulk(true)}><Grid3x3 /> Generate grid</Button> : null}
            {manage ? <Button onClick={() => setEditing(null)}><Plus /> New seat</Button> : null}
          </>
        ) : null}
      />
      {room?.has_layout ? (
        <div className="mb-4 flex flex-col gap-2 rounded-2xl border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900 sm:flex-row sm:items-center sm:justify-between">
          <span>This room's seats are drawn in the floor designer: add or move seats there. Seat names, categories, maintenance and notes can be changed here, and the design is updated to match.</span>
          <Button size="sm" variant="outline" asChild><Link to={`/admin/designer/${room.id}`}>Open floor designer</Link></Button>
        </div>
      ) : null}
      <Toolbar>
        <SearchInput value={t.search} onChange={t.setSearch} placeholder="Seat number…" />
        <Select className="sm:w-60" value={t.filters.room ?? ""} onChange={(e) => t.setFilter("room", e.target.value)} aria-label="Filter by room">
          <option value="">All rooms</option>
          {rooms.data?.map((r) => <option key={r.id} value={r.id}>{r.branch_name} · {r.number} {r.name}</option>)}
        </Select>
        <Select className="sm:w-44" value={t.filters.category ?? ""} onChange={(e) => t.setFilter("category", e.target.value)} aria-label="Filter by category">
          <option value="">All categories</option>
          {categories.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </Select>
        <Select className="sm:w-40" value={t.filters.maintenance_status ?? ""} onChange={(e) => t.setFilter("maintenance_status", e.target.value)} aria-label="Filter by maintenance">
          <option value="">Any condition</option>
          <option value="ok">Operational</option>
          <option value="under_maintenance">Maintenance</option>
        </Select>
      </Toolbar>
      <DataTable
        data={list.data}
        isLoading={list.isLoading}
        error={list.error}
        page={t.page}
        pageSize={t.pageSize}
        onPageChange={t.setPage}
        ordering={t.ordering}
        onOrderingChange={t.setOrdering}
        empty={{
          title: "No seats",
          description: "Add seats one by one or generate a full row/column grid.",
          action: manage ? <Button size="sm" variant="outline" onClick={() => setBulk(true)}><Grid3x3 /> Generate grid</Button> : undefined,
        }}
        columns={[
          { key: "seat", header: "Seat", sortKey: "seat_number", cell: (s) => <span className="font-mono font-medium">{s.seat_number}</span> },
          { key: "room", header: "Room", cell: (s) => s.room_number },
          { key: "category", header: "Category", cell: (s) => s.category_name },
          { key: "tier", header: "Tier", cell: (s) => (s.tier === "premium" ? <Badge>Premium</Badge> : "Standard") },
          { key: "power", header: "Power", cell: (s) => (s.has_power_socket ? <Plug className="h-4 w-4 text-emerald-600" aria-label="Has power socket" /> : "—") },
          { key: "state", header: "State", cell: (s) => <StatusBadge status={!s.is_active ? "inactive" : s.maintenance_status} /> },
        ]}
        rowActions={(s) =>
          can(user, "spaces.manage", { branchId: s.branch }) ? (
            <>
              <Button variant="ghost" size="icon" onClick={() => setEditing(s)} aria-label={`Edit seat ${s.seat_number}`}><Pencil /></Button>
              <Button variant="ghost" size="icon" onClick={() => setDeleting(s)} aria-label={`Delete seat ${s.seat_number}`}><Trash2 /></Button>
            </>
          ) : null
        }
      />
      <Dialog open={editing !== undefined} onOpenChange={(o) => !o && setEditing(undefined)}>
        <DialogContent size="lg">
          <DialogHeader><DialogTitle>{editing ? `Edit seat ${editing.seat_number}` : "New seat"}</DialogTitle></DialogHeader>
          {editing !== undefined ? <SeatForm initial={editing ?? undefined} roomId={t.filters.room} onDone={() => setEditing(undefined)} /> : null}
        </DialogContent>
      </Dialog>
      <RelabelSeatsDialog room={room} open={relabel} onOpenChange={setRelabel} />
      <Dialog open={bulk} onOpenChange={setBulk}>
        <DialogContent size="lg">
          <DialogHeader>
            <DialogTitle>Generate seat grid</DialogTitle>
            <DialogDescription>Creates every seat in one transaction. Nothing is created if any seat number already exists in the room.</DialogDescription>
          </DialogHeader>
          {bulk ? <BulkGenerateForm roomId={t.filters.room} onDone={() => setBulk(false)} /> : null}
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Delete seat ${deleting?.seat_number}?`}
        description="The seat is archived and its number can be reused."
        pending={remove.isPending}
        onConfirm={() => deleting && remove.mutate(deleting.id, { onSuccess: () => setDeleting(null) })}
      />
    </>
  );
}
