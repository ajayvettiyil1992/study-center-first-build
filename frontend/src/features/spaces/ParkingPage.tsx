import { Bike, Car, PenTool, Pencil, Plus, Receipt, Trash2 } from "lucide-react";
import * as React from "react";
import { Link } from "react-router-dom";
import { DataTable, SearchInput, useTableState } from "@/components/data-table";
import { PageHeader, StatusBadge, Toolbar } from "@/components/page";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select } from "@/components/ui/input";
import { useList, useOptions, useRemove } from "@/hooks/useResource";
import { can, useAuth } from "@/stores/auth";
import type { Branch, Room } from "@/types/api";
import { RoomForm } from "./RoomsPage";

/**
 * Parking areas in the branches: a basement, a forecourt, a bike shed. Each is a room of the category
 * "parking" whose bays are drawn in the designer; a published bay is booked like a seat, priced by its
 * vehicle (the "Car bay" and "Two-wheeler bay" categories) and held against the driver's vehicle number.
 */
export function ParkingPage() {
  const user = useAuth((s) => s.user);
  const t = useTableState({ ordering: "number", filters: { category: "parking" } });
  const branches = useOptions<Branch>("branches");
  const list = useList<Room>("rooms", t.query);
  const remove = useRemove("rooms", { label: "Parking area", invalidate: ["floors", "branches", "seats"] });
  const [editing, setEditing] = React.useState<Room | null | undefined>(undefined);
  const [deleting, setDeleting] = React.useState<Room | null>(null);

  return (
    <>
      <PageHeader
        title="Parking"
        description="Car and two-wheeler parking in your branches. Mark out the bays in the designer and publish: customers then book a bay for a time, with their vehicle number."
        crumbs={[{ label: "Admin", to: "/admin" }, { label: "Parking" }]}
        actions={
          <>
            {can(user, "pricing.manage") ? <Button variant="outline" asChild><Link to="/admin/pricing?kind=parking"><Receipt /> Parking prices</Link></Button> : null}
            {can(user, "spaces.manage") ? <Button onClick={() => setEditing(null)}><Plus /> New parking area</Button> : null}
          </>
        }
      />
      <Toolbar>
        <SearchInput value={t.search} onChange={t.setSearch} />
        <Select className="sm:w-48" value={t.filters.branch ?? ""} onChange={(e) => t.setFilter("branch", e.target.value)} aria-label="Filter by branch">
          <option value="">All branches</option>
          {branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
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
        empty={{ title: "No parking areas yet", description: "Add one on a floor of a branch (a basement, a forecourt), then draw its bays in the designer." }}
        columns={[
          { key: "number", header: "Area", sortKey: "number", cell: (r) => <div><div className="font-medium">{r.number} · {r.name}</div><div className="text-xs text-muted-foreground">{r.branch_name} · {r.floor_name}</div></div> },
          { key: "bays", header: "Bays", cell: (r) => <Link className="text-primary hover:underline" to={`/admin/seats?room=${r.id}`}>{r.seat_count}</Link> },
          { key: "size", header: "Size", cell: (r) => `${Number(r.length)} × ${Number(r.width)} ${r.unit}` },
          { key: "plan", header: "Plan", cell: (r) => (r.layout_version ? `v${r.layout_version} live` : r.has_layout ? "Draft" : "Not drawn") },
          { key: "status", header: "Status", cell: (r) => <StatusBadge status={r.status} /> },
        ]}
        rowActions={(r) => (
          <>
            <Button variant="outline" size="sm" asChild><Link to={`/admin/designer/${r.id}`}><PenTool /> Design bays</Link></Button>
            {can(user, "spaces.manage", { branchId: r.branch }) ? (
              <>
                <Button variant="ghost" size="icon" onClick={() => setEditing(r)} aria-label={`Edit ${r.name}`}><Pencil /></Button>
                <Button variant="ghost" size="icon" onClick={() => setDeleting(r)} aria-label={`Delete ${r.name}`}><Trash2 /></Button>
              </>
            ) : null}
          </>
        )}
      />
      <div className="mt-6 grid gap-3 sm:grid-cols-2">
        <Hint icon={Car} title="Car bays">250 × 500 cm by default. Price them with a pricing rule for the Car bay category.</Hint>
        <Hint icon={Bike} title="Two-wheeler bays">100 × 200 cm by default. Price them with a pricing rule for the Two-wheeler bay category.</Hint>
      </div>
      <p className="mt-3 text-sm text-muted-foreground">
        Set the rates in <Link className="font-medium text-primary hover:underline" to="/admin/pricing">Pricing</Link>. A bay with no rule cannot be booked.
      </p>
      <Dialog open={editing !== undefined} onOpenChange={(o) => !o && setEditing(undefined)}>
        <DialogContent size="lg">
          <DialogHeader><DialogTitle>{editing ? "Edit parking area" : "New parking area"}</DialogTitle></DialogHeader>
          {editing !== undefined ? <RoomForm parking initial={editing ?? undefined} onDone={() => setEditing(undefined)} /> : null}
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Delete parking area ${deleting?.number}?`}
        description="All its bays will be archived. Existing bookings stay on record."
        pending={remove.isPending}
        onConfirm={() => deleting && remove.mutate(deleting.id, { onSuccess: () => setDeleting(null) })}
      />
    </>
  );
}

function Hint({ icon: Icon, title, children }: { icon: typeof Car; title: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-3 rounded-xl border bg-card p-4 text-sm">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"><Icon className="h-4 w-4" /></span>
      <div><p className="font-medium">{title}</p><p className="text-muted-foreground">{children}</p></div>
    </div>
  );
}
