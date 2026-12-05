import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Clock, Pencil, Plus, Trash2 } from "lucide-react";
import * as React from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { DataTable, SearchInput, useTableState } from "@/components/data-table";
import { applyServerErrors, Field, FormError } from "@/components/forms";
import { PageHeader, StatusBadge, Toolbar } from "@/components/page";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input, Select, Textarea } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useList, useOptions, useRemove, useSave } from "@/hooks/useResource";
import { api, ApiError } from "@/services/api";
import { can, canOrgWide, useAuth } from "@/stores/auth";
import type { Branch, Facility, OperatingHours, Organization } from "@/types/api";

const schema = z.object({
  organization: z.string().uuid("Select an organization"),
  name: z.string().min(2).max(200),
  slug: z.string().regex(/^[a-z0-9-]*$/, "Lowercase letters, numbers and hyphens").max(80).optional().or(z.literal("")),
  description: z.string(),
  address_line1: z.string().max(255),
  address_line2: z.string().max(255),
  city: z.string().max(100),
  state: z.string().max(100),
  postal_code: z.string().max(20),
  country: z.string().length(2, "2-letter ISO code"),
  phone: z.string().max(20),
  email: z.string().email().or(z.literal("")),
  timezone: z.string().min(1),
  status: z.enum(["draft", "active", "inactive"]),
  is_public: z.boolean(),
  facilities: z.array(z.string()),
});
type Values = z.infer<typeof schema>;
const FIELDS = Object.keys(schema.shape);

function BranchForm({ initial, onDone }: { initial?: Branch; onDone: () => void }) {
  const user = useAuth((s) => s.user);
  const orgs = useOptions<Organization>("organizations");
  const facilities = useOptions<Facility>("facilities");
  const save = useSave<Branch>("branches");
  const [formError, setFormError] = React.useState<string>();
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      organization: initial?.organization ?? "", name: initial?.name ?? "", slug: initial?.slug ?? "",
      description: initial?.description ?? "", address_line1: initial?.address_line1 ?? "",
      address_line2: initial?.address_line2 ?? "", city: initial?.city ?? "", state: initial?.state ?? "",
      postal_code: initial?.postal_code ?? "", country: initial?.country ?? "IN", phone: initial?.phone ?? "",
      email: initial?.email ?? "", timezone: initial?.timezone ?? "Asia/Kolkata", status: initial?.status ?? "draft",
      is_public: initial?.is_public ?? true, facilities: initial?.facilities ?? [],
    },
  });
  React.useEffect(() => {
    if (!initial && orgs.data?.length === 1) form.setValue("organization", orgs.data[0].id);
  }, [orgs.data, initial, form]);
  const e = form.formState.errors;
  const creatableOrgs = (orgs.data ?? []).filter((o) => initial || canOrgWide(user, "branches.create", o.id));
  const selected = form.watch("facilities");
  const orgId = form.watch("organization");

  const submit = form.handleSubmit(async (values) => {
    try {
      // Organization is immutable after creation, so it is only sent on create.
      const { organization: _org, ...rest } = values;
      const base = initial ? rest : values;
      await save.mutateAsync({ id: initial?.id, data: { ...base, slug: base.slug || undefined } });
      toast.success(initial ? "Branch updated" : "Branch created");
      onDone();
    } catch (err) {
      setFormError(applyServerErrors(form, err, FIELDS));
    }
  });

  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <FormError message={formError} />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Organization" error={e.organization?.message}>
          <Select {...form.register("organization")} disabled={!!initial}>
            <option value="">Select…</option>
            {creatableOrgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </Select>
        </Field>
        <Field label="Branch name" error={e.name?.message}><Input {...form.register("name")} /></Field>
        <Field label="Slug" error={e.slug?.message} hint="Generated from the name if empty"><Input {...form.register("slug")} /></Field>
        <Field label="Status" error={e.status?.message}>
          <Select {...form.register("status")}>
            <option value="draft">Draft</option>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
          </Select>
        </Field>
        <Field label="Description" error={e.description?.message} className="sm:col-span-2"><Textarea {...form.register("description")} /></Field>
        <Field label="Address line 1" error={e.address_line1?.message}><Input {...form.register("address_line1")} /></Field>
        <Field label="Address line 2" error={e.address_line2?.message}><Input {...form.register("address_line2")} /></Field>
        <Field label="City" error={e.city?.message}><Input {...form.register("city")} /></Field>
        <Field label="State" error={e.state?.message}><Input {...form.register("state")} /></Field>
        <Field label="Postal code" error={e.postal_code?.message}><Input {...form.register("postal_code")} /></Field>
        <Field label="Country" error={e.country?.message}><Input maxLength={2} {...form.register("country")} /></Field>
        <Field label="Phone" error={e.phone?.message}><Input {...form.register("phone")} /></Field>
        <Field label="Email" error={e.email?.message}><Input type="email" {...form.register("email")} /></Field>
        <Field label="Timezone" error={e.timezone?.message} hint="IANA name, e.g. Asia/Kolkata"><Input {...form.register("timezone")} /></Field>
        <label className="flex items-center gap-2 self-end pb-2 text-sm">
          <input type="checkbox" className="h-4 w-4" {...form.register("is_public")} /> Listed on customer website
        </label>
      </div>
      <Field label="Facilities" error={e.facilities?.message}>
        <div className="flex flex-wrap gap-2">
          {(facilities.data ?? [])
            .filter((f) => f.applies_to !== "seat" && (!f.organization || f.organization === orgId))
            .map((f) => {
              const on = selected.includes(f.id);
              return (
                <button
                  type="button"
                  key={f.id}
                  onClick={() => form.setValue("facilities", on ? selected.filter((x) => x !== f.id) : [...selected, f.id])}
                  className={`rounded-full border px-3 py-1 text-xs ${on ? "border-primary bg-primary/10 text-primary" : "text-muted-foreground"}`}
                  aria-pressed={on}
                >
                  {f.name}
                </button>
              );
            })}
        </div>
      </Field>
      <DialogFooter>
        <Button type="submit" disabled={form.formState.isSubmitting}>{initial ? "Save changes" : "Create branch"}</Button>
      </DialogFooter>
    </form>
  );
}

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

function HoursEditor({ branch, onDone }: { branch: Branch; onDone: () => void }) {
  const qc = useQueryClient();
  const user = useAuth((s) => s.user);
  const editable = can(user, "branches.manage", { branchId: branch.id, orgId: branch.organization });
  const { data, isLoading } = useQuery({
    queryKey: ["branches", "hours", branch.id],
    queryFn: () => api.get<OperatingHours[]>(`/branches/${branch.id}/operating-hours/`),
  });
  const [rows, setRows] = React.useState<OperatingHours[]>([]);
  React.useEffect(() => {
    if (!data) return;
    setRows(
      DAYS.map((_, weekday) => data.find((d) => d.weekday === weekday) ?? { weekday, opens_at: "", closes_at: "", is_closed: true }),
    );
  }, [data]);
  const save = useMutation({
    mutationFn: (body: OperatingHours[]) => api.put<OperatingHours[]>(`/branches/${branch.id}/operating-hours/`, body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["branches", "hours", branch.id] });
      toast.success("Operating hours saved");
      onDone();
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.summary : "Could not save hours"),
  });
  const update = (i: number, patch: Partial<OperatingHours>) => setRows((r) => r.map((row, j) => (j === i ? { ...row, ...patch } : row)));

  if (isLoading) return <Skeleton className="h-64 w-full" />;
  return (
    <div className="space-y-3">
      {rows.map((row, i) => (
        <div key={row.weekday} className="grid grid-cols-[100px_1fr_1fr_auto] items-center gap-2 text-sm">
          <span className="font-medium">{DAYS[row.weekday]}</span>
          <Input type="time" value={row.opens_at?.slice(0, 5) ?? ""} disabled={row.is_closed || !editable} onChange={(e) => update(i, { opens_at: e.target.value })} aria-label={`${DAYS[row.weekday]} opens`} />
          <Input type="time" value={row.closes_at?.slice(0, 5) ?? ""} disabled={row.is_closed || !editable} onChange={(e) => update(i, { closes_at: e.target.value })} aria-label={`${DAYS[row.weekday]} closes`} />
          <label className="flex items-center gap-1.5 text-xs">
            <input type="checkbox" checked={row.is_closed} disabled={!editable} onChange={(e) => update(i, { is_closed: e.target.checked })} /> Closed
          </label>
        </div>
      ))}
      {editable ? (
        <DialogFooter>
          <Button
            disabled={save.isPending}
            onClick={() =>
              save.mutate(
                rows.map((r) => (r.is_closed ? { weekday: r.weekday, is_closed: true, opens_at: null, closes_at: null } : { ...r, is_closed: false })),
              )
            }
          >
            Save hours
          </Button>
        </DialogFooter>
      ) : null}
    </div>
  );
}

export function BranchesPage() {
  const user = useAuth((s) => s.user);
  const t = useTableState({ ordering: "name" });
  const orgs = useOptions<Organization>("organizations");
  const list = useList<Branch>("branches", t.query);
  const remove = useRemove("branches", { label: "Branch" });
  const [editing, setEditing] = React.useState<Branch | null | undefined>(undefined);
  const [hours, setHours] = React.useState<Branch | null>(null);
  const [deleting, setDeleting] = React.useState<Branch | null>(null);
  const canCreate = canOrgWide(user, "branches.create");

  return (
    <>
      <PageHeader
        title="Branches"
        description="Study center locations, their addresses, facilities and opening hours."
        crumbs={[{ label: "Admin", to: "/admin" }, { label: "Branches" }]}
        actions={canCreate ? <Button onClick={() => setEditing(null)}><Plus /> New branch</Button> : null}
      />
      <Toolbar>
        <SearchInput value={t.search} onChange={t.setSearch} />
        {(orgs.data?.length ?? 0) > 1 ? (
          <Select className="sm:w-56" value={t.filters.organization ?? ""} onChange={(e) => t.setFilter("organization", e.target.value)} aria-label="Filter by organization">
            <option value="">All organizations</option>
            {orgs.data?.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </Select>
        ) : null}
        <Select className="sm:w-40" value={t.filters.status ?? ""} onChange={(e) => t.setFilter("status", e.target.value)} aria-label="Filter by status">
          <option value="">Any status</option>
          <option value="active">Active</option>
          <option value="draft">Draft</option>
          <option value="inactive">Inactive</option>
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
          title: "No branches yet",
          description: "Create the first branch to start adding floors, rooms and seats.",
          action: canCreate ? <Button size="sm" onClick={() => setEditing(null)}><Plus /> New branch</Button> : undefined,
        }}
        columns={[
          { key: "name", header: "Branch", sortKey: "name", cell: (b) => <div><div className="font-medium">{b.name}</div><div className="text-xs text-muted-foreground">{b.organization_name}</div></div> },
          { key: "city", header: "City", sortKey: "city", cell: (b) => b.city || "—" },
          { key: "floors", header: "Floors", cell: (b) => b.floor_count },
          { key: "rooms", header: "Rooms", cell: (b) => b.room_count },
          { key: "status", header: "Status", cell: (b) => <StatusBadge status={b.status} /> },
          { key: "public", header: "Website", cell: (b) => (b.is_public ? "Listed" : "Hidden") },
        ]}
        rowActions={(b) => (
          <>
            <Button variant="ghost" size="icon" onClick={() => setHours(b)} aria-label={`Hours for ${b.name}`}><Clock /></Button>
            {can(user, "branches.manage", { branchId: b.id, orgId: b.organization }) ? (
              <Button variant="ghost" size="icon" onClick={() => setEditing(b)} aria-label={`Edit ${b.name}`}><Pencil /></Button>
            ) : null}
            {canOrgWide(user, "branches.create", b.organization) ? (
              <Button variant="ghost" size="icon" onClick={() => setDeleting(b)} aria-label={`Delete ${b.name}`}><Trash2 /></Button>
            ) : null}
          </>
        )}
      />
      <Dialog open={editing !== undefined} onOpenChange={(o) => !o && setEditing(undefined)}>
        <DialogContent size="lg">
          <DialogHeader><DialogTitle>{editing ? "Edit branch" : "New branch"}</DialogTitle></DialogHeader>
          {editing !== undefined ? <BranchForm initial={editing ?? undefined} onDone={() => setEditing(undefined)} /> : null}
        </DialogContent>
      </Dialog>
      <Dialog open={!!hours} onOpenChange={(o) => !o && setHours(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Operating hours</DialogTitle>
            <DialogDescription>{hours?.name} · times in {hours?.timezone}</DialogDescription>
          </DialogHeader>
          {hours ? <HoursEditor branch={hours} onDone={() => setHours(null)} /> : null}
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Delete ${deleting?.name}?`}
        description="Its floors, rooms and seats will be archived and disappear from the website."
        pending={remove.isPending}
        onConfirm={() => deleting && remove.mutate(deleting.id, { onSuccess: () => setDeleting(null) })}
      />
    </>
  );
}
