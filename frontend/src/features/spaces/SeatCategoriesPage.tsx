import { zodResolver } from "@hookform/resolvers/zod";
import { Lock, Pencil, Plus, Trash2 } from "lucide-react";
import * as React from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { DataTable, SearchInput, useTableState } from "@/components/data-table";
import { applyServerErrors, Field, FormError } from "@/components/forms";
import { PageHeader, Toolbar } from "@/components/page";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input, Select } from "@/components/ui/input";
import { useList, useOptions, useRemove, useSave } from "@/hooks/useResource";
import { canOrgWide, useAuth } from "@/stores/auth";
import type { Organization, SeatCategory } from "@/types/api";

const schema = z.object({
  organization: z.string().uuid("Select an organization"),
  code: z.string().regex(/^[a-z0-9_-]+$/, "Lowercase letters, numbers, - and _").max(64),
  name: z.string().min(1).max(100),
  description: z.string().max(255),
  is_premium: z.boolean(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, "Hex colour, e.g. #22c55e"),
  sort_order: z.coerce.number().int().min(0).max(32767),
});
type Values = z.infer<typeof schema>;

function CategoryForm({ initial, onDone }: { initial?: SeatCategory; onDone: () => void }) {
  const user = useAuth((s) => s.user);
  const orgs = useOptions<Organization>("organizations");
  const save = useSave<SeatCategory>("seat-categories");
  const [formError, setFormError] = React.useState<string>();
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      organization: initial?.organization ?? "", code: initial?.code ?? "", name: initial?.name ?? "",
      description: initial?.description ?? "", is_premium: initial?.is_premium ?? false, color: initial?.color ?? "#64748b",
      sort_order: initial?.sort_order ?? 100,
    },
  });
  React.useEffect(() => {
    if (!initial && orgs.data?.length === 1) form.setValue("organization", orgs.data[0].id);
  }, [orgs.data, initial, form]);
  const e = form.formState.errors;
  const submit = form.handleSubmit(async ({ organization, ...rest }) => {
    try {
      await save.mutateAsync({ id: initial?.id, data: initial ? rest : { organization, ...rest } });
      toast.success(initial ? "Category updated" : "Category created");
      onDone();
    } catch (err) {
      setFormError(applyServerErrors(form, err, Object.keys(schema.shape)));
    }
  });
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <FormError message={formError} />
      <Field label="Organization" error={e.organization?.message}>
        <Select {...form.register("organization")} disabled={!!initial}>
          <option value="">Select…</option>
          {orgs.data?.filter((o) => canOrgWide(user, "spaces.manage", o.id)).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </Select>
      </Field>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Name" error={e.name?.message}><Input {...form.register("name")} /></Field>
        <Field label="Code" error={e.code?.message}><Input {...form.register("code")} /></Field>
        <Field label="Colour" error={e.color?.message}>
          <div className="flex gap-2"><input type="color" className="h-9 w-12 rounded border" {...form.register("color")} /><Input {...form.register("color")} /></div>
        </Field>
        <Field label="Sort order" error={e.sort_order?.message}><Input type="number" {...form.register("sort_order")} /></Field>
      </div>
      <Field label="Description" error={e.description?.message}><Input {...form.register("description")} /></Field>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" {...form.register("is_premium")} /> Premium category</label>
      <DialogFooter><Button type="submit" disabled={form.formState.isSubmitting}>{initial ? "Save changes" : "Create category"}</Button></DialogFooter>
    </form>
  );
}

export function SeatCategoriesPage() {
  const user = useAuth((s) => s.user);
  const t = useTableState({ ordering: "sort_order" });
  const list = useList<SeatCategory>("seat-categories", t.query);
  const remove = useRemove("seat-categories", { label: "Category" });
  const [editing, setEditing] = React.useState<SeatCategory | null | undefined>(undefined);
  const [deleting, setDeleting] = React.useState<SeatCategory | null>(null);
  const editable = (c: SeatCategory) => (c.organization ? canOrgWide(user, "spaces.manage", c.organization) : !!user?.is_superuser);

  return (
    <>
      <PageHeader
        title="Seat categories"
        description="System categories are shared by every organization. Add your own for custom seat types."
        crumbs={[{ label: "Admin", to: "/admin" }, { label: "Seat categories" }]}
        actions={canOrgWide(user, "spaces.manage") ? <Button onClick={() => setEditing(null)}><Plus /> New category</Button> : null}
      />
      <Toolbar><SearchInput value={t.search} onChange={t.setSearch} /></Toolbar>
      <DataTable
        data={list.data}
        isLoading={list.isLoading}
        error={list.error}
        page={t.page}
        pageSize={t.pageSize}
        onPageChange={t.setPage}
        ordering={t.ordering}
        onOrderingChange={t.setOrdering}
        empty={{ title: "No categories" }}
        columns={[
          { key: "name", header: "Category", sortKey: "name", cell: (c) => <span className="flex items-center gap-2 font-medium"><span className="h-3 w-3 rounded-sm" style={{ background: c.color }} />{c.name}</span> },
          { key: "code", header: "Code", cell: (c) => <code className="text-xs">{c.code}</code> },
          { key: "premium", header: "Type", cell: (c) => (c.is_premium ? <Badge>Premium</Badge> : "Standard") },
          { key: "owner", header: "Owner", cell: (c) => (c.organization ? "Organization" : <span className="inline-flex items-center gap-1 text-muted-foreground"><Lock className="h-3 w-3" /> System</span>) },
        ]}
        rowActions={(c) =>
          editable(c) ? (
            <>
              <Button variant="ghost" size="icon" onClick={() => setEditing(c)} aria-label={`Edit ${c.name}`}><Pencil /></Button>
              <Button variant="ghost" size="icon" onClick={() => setDeleting(c)} aria-label={`Delete ${c.name}`}><Trash2 /></Button>
            </>
          ) : null
        }
      />
      <Dialog open={editing !== undefined} onOpenChange={(o) => !o && setEditing(undefined)}>
        <DialogContent>
          <DialogHeader><DialogTitle>{editing ? "Edit category" : "New category"}</DialogTitle></DialogHeader>
          {editing !== undefined ? <CategoryForm initial={editing ?? undefined} onDone={() => setEditing(undefined)} /> : null}
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Delete ${deleting?.name}?`}
        description="Categories in use by seats cannot be deleted."
        pending={remove.isPending}
        onConfirm={() => deleting && remove.mutate(deleting.id, { onSuccess: () => setDeleting(null) })}
      />
    </>
  );
}
