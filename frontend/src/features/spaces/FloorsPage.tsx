import { zodResolver } from "@hookform/resolvers/zod";
import { Pencil, Plus, Trash2 } from "lucide-react";
import * as React from "react";
import { useForm } from "react-hook-form";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { z } from "zod";
import { DataTable, SearchInput, useTableState } from "@/components/data-table";
import { applyServerErrors, Field, FormError } from "@/components/forms";
import { PageHeader, Toolbar } from "@/components/page";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input, Select, Textarea } from "@/components/ui/input";
import { useList, useOptions, useRemove, useSave } from "@/hooks/useResource";
import { can, useAuth } from "@/stores/auth";
import type { Branch, Floor } from "@/types/api";

const schema = z.object({
  branch: z.string().uuid("Select a branch"),
  name: z.string().min(1).max(100),
  level: z.coerce.number().int().min(-10).max(200),
  description: z.string(),
});
type Values = z.infer<typeof schema>;

function FloorForm({ initial, defaultBranch, onDone }: { initial?: Floor; defaultBranch?: string; onDone: () => void }) {
  const user = useAuth((s) => s.user);
  const branches = useOptions<Branch>("branches");
  const save = useSave<Floor>("floors", { invalidate: ["branches"] });
  const [formError, setFormError] = React.useState<string>();
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { branch: initial?.branch ?? defaultBranch ?? "", name: initial?.name ?? "", level: initial?.level ?? 0, description: initial?.description ?? "" },
  });
  const e = form.formState.errors;
  const submit = form.handleSubmit(async ({ branch, ...rest }) => {
    try {
      await save.mutateAsync({ id: initial?.id, data: initial ? rest : { branch, ...rest } });
      toast.success(initial ? "Floor updated" : "Floor created");
      onDone();
    } catch (err) {
      setFormError(applyServerErrors(form, err, ["branch", "name", "level", "description"]));
    }
  });
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <FormError message={formError} />
      <Field label="Branch" error={e.branch?.message}>
        <Select {...form.register("branch")} disabled={!!initial}>
          <option value="">Select…</option>
          {branches.data?.filter((b) => initial || can(user, "spaces.manage", { branchId: b.id, orgId: b.organization })).map((b) => (
            <option key={b.id} value={b.id}>{b.name}</option>
          ))}
        </Select>
      </Field>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Name" error={e.name?.message}><Input placeholder="Ground floor" {...form.register("name")} /></Field>
        <Field label="Level" error={e.level?.message} hint="0 = ground, negative = basement"><Input type="number" {...form.register("level")} /></Field>
      </div>
      <Field label="Description" error={e.description?.message}><Textarea {...form.register("description")} /></Field>
      <DialogFooter><Button type="submit" disabled={form.formState.isSubmitting}>{initial ? "Save changes" : "Create floor"}</Button></DialogFooter>
    </form>
  );
}

export function FloorsPage() {
  const user = useAuth((s) => s.user);
  const t = useTableState({ ordering: "level" });
  const branches = useOptions<Branch>("branches");
  const list = useList<Floor>("floors", t.query);
  const remove = useRemove("floors", { label: "Floor", invalidate: ["branches", "rooms", "seats"] });
  const [editing, setEditing] = React.useState<Floor | null | undefined>(undefined);
  const [deleting, setDeleting] = React.useState<Floor | null>(null);
  const canCreate = can(user, "spaces.manage");

  return (
    <>
      <PageHeader
        title="Floors"
        crumbs={[{ label: "Admin", to: "/admin" }, { label: "Floors" }]}
        actions={canCreate ? <Button onClick={() => setEditing(null)}><Plus /> New floor</Button> : null}
      />
      <Toolbar>
        <SearchInput value={t.search} onChange={t.setSearch} />
        <Select className="sm:w-56" value={t.filters.branch ?? ""} onChange={(e) => t.setFilter("branch", e.target.value)} aria-label="Filter by branch">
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
        empty={{ title: "No floors", description: "Add a floor to a branch before creating rooms." }}
        columns={[
          { key: "name", header: "Floor", sortKey: "name", cell: (f) => <span className="font-medium">{f.name}</span> },
          { key: "level", header: "Level", sortKey: "level", cell: (f) => f.level },
          { key: "branch", header: "Branch", cell: (f) => f.branch_name },
          { key: "rooms", header: "Rooms", cell: (f) => <Link className="text-primary hover:underline" to={`/admin/rooms?floor=${f.id}`}>{f.room_count}</Link> },
        ]}
        rowActions={(f) =>
          can(user, "spaces.manage", { branchId: f.branch }) ? (
            <>
              <Button variant="ghost" size="icon" onClick={() => setEditing(f)} aria-label={`Edit ${f.name}`}><Pencil /></Button>
              <Button variant="ghost" size="icon" onClick={() => setDeleting(f)} aria-label={`Delete ${f.name}`}><Trash2 /></Button>
            </>
          ) : null
        }
      />
      <Dialog open={editing !== undefined} onOpenChange={(o) => !o && setEditing(undefined)}>
        <DialogContent>
          <DialogHeader><DialogTitle>{editing ? "Edit floor" : "New floor"}</DialogTitle></DialogHeader>
          {editing !== undefined ? <FloorForm initial={editing ?? undefined} defaultBranch={t.filters.branch} onDone={() => setEditing(undefined)} /> : null}
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Delete ${deleting?.name}?`}
        description="All rooms and seats on this floor will be archived."
        pending={remove.isPending}
        onConfirm={() => deleting && remove.mutate(deleting.id, { onSuccess: () => setDeleting(null) })}
      />
    </>
  );
}
