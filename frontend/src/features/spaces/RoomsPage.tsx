import { zodResolver } from "@hookform/resolvers/zod";
import { Armchair, PenTool, Pencil, Plus, Trash2 } from "lucide-react";
import * as React from "react";
import { useForm } from "react-hook-form";
import { Link, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { z } from "zod";
import { DataTable, SearchInput, useTableState } from "@/components/data-table";
import { applyServerErrors, Field, FormError } from "@/components/forms";
import { PageHeader, StatusBadge, Toolbar } from "@/components/page";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input, Select, Textarea } from "@/components/ui/input";
import { useList, useOptions, useRemove, useSave } from "@/hooks/useResource";
import { can, useAuth } from "@/stores/auth";
import type { Branch, Facility, Floor, Room } from "@/types/api";
import { titleCase } from "@/utils/format";

export const ROOM_CATEGORIES = ["reading_hall", "cubicle_room", "group_study", "exam_hall", "classroom", "conference", "parking", "other"] as const;

const positive = z.coerce.number().positive("Must be greater than 0");
const schema = z.object({
  floor: z.string().uuid("Select a floor"),
  name: z.string().min(1).max(100),
  number: z.string().min(1).max(20),
  category: z.enum(ROOM_CATEGORIES),
  length: positive,
  width: positive,
  height: positive,
  unit: z.enum(["m", "ft", "cm"]),
  capacity: z.coerce.number().int().min(0),
  status: z.enum(["active", "inactive", "maintenance"]),
  description: z.string(),
  facilities: z.array(z.string()),
});
type Values = z.infer<typeof schema>;
const FIELDS = Object.keys(schema.shape);

/** A room, or with `parking` a parking area: the same record with its category fixed and its words changed. */
export function RoomForm({ initial, defaultFloor, onDone, parking = false }: { initial?: Room; defaultFloor?: string; onDone: () => void; parking?: boolean }) {
  const user = useAuth((s) => s.user);
  const floors = useOptions<Floor>("floors");
  const facilities = useOptions<Facility>("facilities");
  const save = useSave<Room>("rooms", { invalidate: ["floors", "branches"] });
  const [formError, setFormError] = React.useState<string>();
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      floor: initial?.floor ?? defaultFloor ?? "", name: initial?.name ?? "", number: initial?.number ?? "",
      category: initial?.category ?? (parking ? "parking" : "reading_hall"), length: initial ? Number(initial.length) : 10,
      width: initial ? Number(initial.width) : 8, height: initial ? Number(initial.height) : 3, unit: initial?.unit ?? "m",
      capacity: initial?.capacity ?? 0, status: initial?.status ?? "active", description: initial?.description ?? "",
      facilities: initial?.facilities ?? [],
    },
  });
  const e = form.formState.errors;
  const selected = form.watch("facilities");
  const submit = form.handleSubmit(async ({ floor, ...rest }) => {
    try {
      const data = { ...rest, length: String(rest.length), width: String(rest.width), height: String(rest.height) };
      await save.mutateAsync({ id: initial?.id, data: initial ? data : { floor, ...data } });
      toast.success(`${parking ? "Parking area" : "Room"} ${initial ? "updated" : "created"}`);
      onDone();
    } catch (err) {
      setFormError(applyServerErrors(form, err, FIELDS));
    }
  });
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <FormError message={formError} />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Floor" error={e.floor?.message} className="sm:col-span-2">
          <Select {...form.register("floor")} disabled={!!initial}>
            <option value="">Select…</option>
            {floors.data?.filter((f) => initial || can(user, "spaces.manage", { branchId: f.branch })).map((f) => (
              <option key={f.id} value={f.id}>{f.branch_name} · {f.name}</option>
            ))}
          </Select>
        </Field>
        <Field label={parking ? "Area name" : "Room name"} error={e.name?.message}><Input placeholder={parking ? "Basement parking" : "Silent reading hall"} {...form.register("name")} /></Field>
        <Field label={parking ? "Area code" : "Room number"} error={e.number?.message}><Input placeholder={parking ? "P1" : "101"} {...form.register("number")} /></Field>
        {parking ? null : (
          <Field label="Category" error={e.category?.message}>
            <Select {...form.register("category")}>
              {ROOM_CATEGORIES.map((c) => <option key={c} value={c}>{titleCase(c)}</option>)}
            </Select>
          </Field>
        )}
        <Field label="Status" error={e.status?.message}>
          <Select {...form.register("status")}>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
            <option value="maintenance">Under maintenance</option>
          </Select>
        </Field>
      </div>
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-5">
        <Field label="Length" error={e.length?.message}><Input type="number" step="0.01" {...form.register("length")} /></Field>
        <Field label="Width" error={e.width?.message}><Input type="number" step="0.01" {...form.register("width")} /></Field>
        <Field label="Height" error={e.height?.message}><Input type="number" step="0.01" {...form.register("height")} /></Field>
        <Field label="Unit" error={e.unit?.message}>
          <Select {...form.register("unit")}><option value="m">Metres</option><option value="ft">Feet</option><option value="cm">cm</option></Select>
        </Field>
        <Field label={parking ? "Vehicles" : "Capacity"} error={e.capacity?.message}><Input type="number" {...form.register("capacity")} /></Field>
      </div>
      <Field label="Description" error={e.description?.message}><Textarea {...form.register("description")} /></Field>
      <Field label="Facilities">
        <div className="flex flex-wrap gap-2">
          {facilities.data?.filter((f) => f.applies_to !== "branch").map((f) => {
            const on = selected.includes(f.id);
            return (
              <button type="button" key={f.id} aria-pressed={on}
                onClick={() => form.setValue("facilities", on ? selected.filter((x) => x !== f.id) : [...selected, f.id])}
                className={`rounded-full border px-3 py-1 text-xs ${on ? "border-primary bg-primary/10 text-primary" : "text-muted-foreground"}`}>
                {f.name}
              </button>
            );
          })}
        </div>
      </Field>
      <DialogFooter><Button type="submit" disabled={form.formState.isSubmitting}>{initial ? "Save changes" : parking ? "Create parking area" : "Create room"}</Button></DialogFooter>
    </form>
  );
}

export function RoomsPage() {
  const user = useAuth((s) => s.user);
  const [params] = useSearchParams();
  const t = useTableState({ ordering: "number", filters: params.get("floor") ? { floor: params.get("floor")! } : {} });
  const branches = useOptions<Branch>("branches");
  const floors = useOptions<Floor>("floors", t.filters.branch ? { branch: t.filters.branch } : {});
  const list = useList<Room>("rooms", t.query);
  const remove = useRemove("rooms", { label: "Room", invalidate: ["floors", "branches", "seats"] });
  const [editing, setEditing] = React.useState<Room | null | undefined>(undefined);
  const [deleting, setDeleting] = React.useState<Room | null>(null);

  return (
    <>
      <PageHeader
        title="Rooms"
        description="Reading halls, cubicle rooms, exam halls and other bookable spaces."
        crumbs={[{ label: "Admin", to: "/admin" }, { label: "Rooms" }]}
        actions={can(user, "spaces.manage") ? <Button onClick={() => setEditing(null)}><Plus /> New room</Button> : null}
      />
      <Toolbar>
        <SearchInput value={t.search} onChange={t.setSearch} />
        <Select className="sm:w-48" value={t.filters.branch ?? ""} onChange={(e) => { t.setFilter("branch", e.target.value); t.setFilter("floor", ""); }} aria-label="Filter by branch">
          <option value="">All branches</option>
          {branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </Select>
        <Select className="sm:w-48" value={t.filters.floor ?? ""} onChange={(e) => t.setFilter("floor", e.target.value)} aria-label="Filter by floor">
          <option value="">All floors</option>
          {floors.data?.map((f) => <option key={f.id} value={f.id}>{f.branch_name} · {f.name}</option>)}
        </Select>
        <Select className="sm:w-44" value={t.filters.category ?? ""} onChange={(e) => t.setFilter("category", e.target.value)} aria-label="Filter by category">
          <option value="">All categories</option>
          {ROOM_CATEGORIES.map((c) => <option key={c} value={c}>{titleCase(c)}</option>)}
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
        empty={{ title: "No rooms", description: "Create a room on a floor, then add or generate its seats." }}
        columns={[
          { key: "number", header: "Room", sortKey: "number", cell: (r) => <div><div className="font-medium">{r.number} · {r.name}</div><div className="text-xs text-muted-foreground">{r.branch_name} · {r.floor_name}</div></div> },
          { key: "category", header: "Category", cell: (r) => titleCase(r.category) },
          { key: "size", header: "Size", cell: (r) => `${Number(r.length)} × ${Number(r.width)} ${r.unit}` },
          { key: "capacity", header: "Capacity", sortKey: "capacity", cell: (r) => r.capacity },
          { key: "seats", header: "Seats", cell: (r) => <Link className="text-primary hover:underline" to={`/admin/seats?room=${r.id}`}>{r.seat_count}</Link> },
          { key: "status", header: "Status", cell: (r) => <StatusBadge status={r.status} /> },
        ]}
        rowActions={(r) => (
          <>
            <Button variant="ghost" size="icon" asChild aria-label={`Floor plan of ${r.name}`} title="Floor designer"><Link to={`/admin/designer/${r.id}`}><PenTool /></Link></Button>
            <Button variant="ghost" size="icon" asChild aria-label={`Seats in ${r.name}`}><Link to={`/admin/seats?room=${r.id}`}><Armchair /></Link></Button>
            {can(user, "spaces.manage", { branchId: r.branch }) ? (
              <>
                <Button variant="ghost" size="icon" onClick={() => setEditing(r)} aria-label={`Edit ${r.name}`}><Pencil /></Button>
                <Button variant="ghost" size="icon" onClick={() => setDeleting(r)} aria-label={`Delete ${r.name}`}><Trash2 /></Button>
              </>
            ) : null}
          </>
        )}
      />
      <Dialog open={editing !== undefined} onOpenChange={(o) => !o && setEditing(undefined)}>
        <DialogContent size="lg">
          <DialogHeader><DialogTitle>{editing ? "Edit room" : "New room"}</DialogTitle></DialogHeader>
          {editing !== undefined ? <RoomForm initial={editing ?? undefined} defaultFloor={t.filters.floor} onDone={() => setEditing(undefined)} /> : null}
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Delete room ${deleting?.number}?`}
        description="All seats and zones in this room will be archived."
        pending={remove.isPending}
        onConfirm={() => deleting && remove.mutate(deleting.id, { onSuccess: () => setDeleting(null) })}
      />
    </>
  );
}
