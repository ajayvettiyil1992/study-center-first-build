import { zodResolver } from "@hookform/resolvers/zod";
import { Pencil, Plus, Receipt, Trash2 } from "lucide-react";
import * as React from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { DataTable, SearchInput, useTableState } from "@/components/data-table";
import { applyServerErrors, Field, FormError } from "@/components/forms";
import { PageHeader, StatusBadge, Toolbar } from "@/components/page";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input, Select } from "@/components/ui/input";
import { useList, useRemove, useSave } from "@/hooks/useResource";
import { can, useAuth } from "@/stores/auth";
import { TermsDialog } from "@/features/billing/TermsDialog";
import type { Organization } from "@/types/api";
import { formatDate } from "@/utils/format";

const schema = z.object({
  name: z.string().min(2).max(200),
  slug: z.string().regex(/^[a-z0-9-]*$/, "Lowercase letters, numbers and hyphens").max(80).optional().or(z.literal("")),
  legal_name: z.string().max(255),
  email: z.string().email().or(z.literal("")),
  phone: z.string().max(20),
  website: z.string().url().or(z.literal("")),
  tax_id: z.string().max(32),
  status: z.enum(["active", "suspended"]),
  business_type: z.enum(["study_center", "parking", "event_venue", "other"]),
  tenant_kind: z.enum(["organization", "individual"]),
});
type Values = z.infer<typeof schema>;
const BUSINESS_LABEL: Record<string, string> = { study_center: "Study center", parking: "Parking", event_venue: "Function hall / events", other: "Other" };
const FIELDS = ["name", "slug", "legal_name", "email", "phone", "website", "tax_id", "status", "business_type", "tenant_kind"] as const;

function OrganizationForm({ initial, onDone }: { initial?: Organization; onDone: () => void }) {
  const superuser = !!useAuth((s) => s.user?.is_superuser);
  const save = useSave<Organization>("organizations");
  const [formError, setFormError] = React.useState<string>();
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      name: initial?.name ?? "", slug: initial?.slug ?? "", legal_name: initial?.legal_name ?? "",
      email: initial?.email ?? "", phone: initial?.phone ?? "", website: initial?.website ?? "",
      tax_id: initial?.tax_id ?? "", status: initial?.status ?? "active", business_type: initial?.business_type ?? "other",
      tenant_kind: initial?.tenant_kind ?? "organization",
    },
  });
  const e = form.formState.errors;
  const submit = form.handleSubmit(async (values) => {
    try {
      const data = { ...values, slug: values.slug || undefined };
      await save.mutateAsync({ id: initial?.id, data });
      toast.success(initial ? "Organization updated" : "Organization created");
      onDone();
    } catch (err) {
      setFormError(applyServerErrors(form, err, FIELDS));
    }
  });
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <FormError message={formError} />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Name" error={e.name?.message}><Input {...form.register("name")} /></Field>
        <Field label="Slug" error={e.slug?.message} hint="Generated from the name if empty"><Input {...form.register("slug")} /></Field>
        <Field label="Legal name" error={e.legal_name?.message}><Input {...form.register("legal_name")} /></Field>
        <Field label="Tax ID (GSTIN)" error={e.tax_id?.message}><Input {...form.register("tax_id")} /></Field>
        <Field label="Email" error={e.email?.message}><Input type="email" {...form.register("email")} /></Field>
        <Field label="Phone" error={e.phone?.message}><Input {...form.register("phone")} /></Field>
        <Field label="Website" error={e.website?.message}><Input placeholder="https://" {...form.register("website")} /></Field>
        <Field label="Business type" error={e.business_type?.message} hint="Picks the illustrations and wording on the organization's site">
          <Select {...form.register("business_type")}>
            <option value="study_center">Study center</option>
            <option value="parking">Parking</option>
            <option value="event_venue">Function hall / events</option>
            <option value="other">Other</option>
          </Select>
        </Field>
        <Field label="Tenant" error={e.tenant_kind?.message} hint={superuser ? "A private individual prices each spot and pays a share of revenue" : "Set by the platform"}>
          <Select {...form.register("tenant_kind")} disabled={!superuser}>
            <option value="organization">Organisation</option>
            <option value="individual">Private individual</option>
          </Select>
        </Field>
        <Field label="Status" error={e.status?.message}>
          <Select {...form.register("status")}>
            <option value="active">Active</option>
            <option value="suspended">Suspended</option>
          </Select>
        </Field>
      </div>
      <DialogFooter>
        <Button type="submit" disabled={form.formState.isSubmitting}>{initial ? "Save changes" : "Create organization"}</Button>
      </DialogFooter>
    </form>
  );
}

export function OrganizationsPage() {
  const user = useAuth((s) => s.user);
  const t = useTableState({ ordering: "name" });
  const list = useList<Organization>("organizations", t.query);
  const remove = useRemove("organizations", { label: "Organization" });
  const [editing, setEditing] = React.useState<Organization | null | undefined>(undefined);
  const [deleting, setDeleting] = React.useState<Organization | null>(null);
  const [terms, setTerms] = React.useState<Organization | null>(null);

  return (
    <>
      <PageHeader
        title="Organizations"
        description="Businesses operating venues on the platform."
        crumbs={[{ label: "Admin", to: "/admin" }, { label: "Organizations" }]}
        actions={user?.is_superuser ? <Button onClick={() => setEditing(null)}><Plus /> New organization</Button> : null}
      />
      <Toolbar>
        <SearchInput value={t.search} onChange={t.setSearch} />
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
        empty={{ title: "No organizations", description: "Organizations are provisioned by platform administrators." }}
        columns={[
          { key: "name", header: "Name", sortKey: "name", cell: (o) => <div><div className="font-medium">{o.name}</div><div className="text-xs text-muted-foreground">{o.slug}</div></div> },
          { key: "business", header: "Business", cell: (o) => BUSINESS_LABEL[o.business_type] ?? "Other" },
          { key: "tenant", header: "Tenant", cell: (o) => (o.tenant_kind === "individual" ? "Private individual" : "Organisation") },
          { key: "branches", header: "Branches", cell: (o) => o.branch_count },
          { key: "email", header: "Contact", cell: (o) => o.email || "—" },
          { key: "status", header: "Status", cell: (o) => <StatusBadge status={o.status} /> },
          { key: "created", header: "Created", sortKey: "created_at", cell: (o) => formatDate(o.created_at) },
        ]}
        rowActions={(o) => (
          <>
            {can(user, "organization.manage", { orgId: o.id }) ? (
              <Button variant="ghost" size="icon" onClick={() => setEditing(o)} aria-label={`Edit ${o.name}`}><Pencil /></Button>
            ) : null}
            {user?.is_superuser ? (
              <Button variant="ghost" size="icon" onClick={() => setTerms(o)} aria-label={`Billing terms of ${o.name}`} title="Billing terms"><Receipt /></Button>
            ) : null}
            {user?.is_superuser ? (
              <Button variant="ghost" size="icon" onClick={() => setDeleting(o)} aria-label={`Delete ${o.name}`}><Trash2 /></Button>
            ) : null}
          </>
        )}
      />
      <Dialog open={editing !== undefined} onOpenChange={(open) => !open && setEditing(undefined)}>
        <DialogContent size="lg">
          <DialogHeader><DialogTitle>{editing ? "Edit organization" : "New organization"}</DialogTitle></DialogHeader>
          {editing !== undefined ? <OrganizationForm initial={editing ?? undefined} onDone={() => setEditing(undefined)} /> : null}
        </DialogContent>
      </Dialog>
      <TermsDialog org={terms} onOpenChange={(o) => !o && setTerms(null)} />
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Delete ${deleting?.name}?`}
        description="All branches, floors, rooms and seats in this organization will be archived."
        pending={remove.isPending}
        onConfirm={() => deleting && remove.mutate(deleting.id, { onSuccess: () => setDeleting(null) })}
      />
    </>
  );
}
