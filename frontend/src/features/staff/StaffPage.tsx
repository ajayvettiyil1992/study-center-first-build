import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery } from "@tanstack/react-query";
import { Plus, Trash2, UserCheck, UserX } from "lucide-react";
import * as React from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { DataTable, SearchInput, useTableState } from "@/components/data-table";
import { applyServerErrors, Field, FormError } from "@/components/forms";
import { PageHeader, Toolbar } from "@/components/page";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input, Select } from "@/components/ui/input";
import { useList, useOptions, useRemove, useSave } from "@/hooks/useResource";
import { api, ApiError } from "@/services/api";
import { canOrgWide, useAuth } from "@/stores/auth";
import type { Branch, Organization, Role, StaffAssignment } from "@/types/api";
import { formatDate } from "@/utils/format";

const schema = z.object({
  user_email: z.string().email("Enter the person's account email"),
  organization: z.string().uuid("Select an organization"),
  role: z.string().min(1, "Select a role"),
  branch: z.string(),
});
type Values = z.infer<typeof schema>;

function useRoles() {
  return useQuery({ queryKey: ["roles"], queryFn: () => api.get<Role[]>("/roles/"), staleTime: 300_000 });
}

function AssignForm({ onDone }: { onDone: () => void }) {
  const user = useAuth((s) => s.user);
  const orgs = useOptions<Organization>("organizations");
  const roles = useRoles();
  const save = useSave<StaffAssignment>("staff-assignments");
  const [formError, setFormError] = React.useState<string>();
  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: { user_email: "", organization: "", role: "", branch: "" } });
  const org = form.watch("organization");
  const roleCode = form.watch("role");
  const branches = useOptions<Branch>("branches", { organization: org }, !!org);
  const role = roles.data?.find((r) => r.code === roleCode);
  React.useEffect(() => {
    const manageable = orgs.data?.filter((o) => canOrgWide(user, "staff.manage", o.id));
    if (manageable?.length === 1) form.setValue("organization", manageable[0].id);
  }, [orgs.data, user, form]);
  const e = form.formState.errors;
  const submit = form.handleSubmit(async (v) => {
    if (role?.scope === "branch" && !v.branch) {
      form.setError("branch", { message: "This role must be assigned to a branch" });
      return;
    }
    try {
      await save.mutateAsync({ data: { ...v, branch: v.branch || null } as never });
      toast.success("Role assigned");
      onDone();
    } catch (err) {
      setFormError(applyServerErrors(form, err, ["user_email", "organization", "role", "branch"]));
    }
  });
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <FormError message={formError} />
      <Field label="Account email" error={e.user_email?.message} hint="The person must already have registered an account.">
        <Input type="email" {...form.register("user_email")} />
      </Field>
      <Field label="Organization" error={e.organization?.message}>
        <Select {...form.register("organization")}>
          <option value="">Select…</option>
          {orgs.data?.filter((o) => canOrgWide(user, "staff.manage", o.id)).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </Select>
      </Field>
      <Field label="Role" error={e.role?.message}>
        <Select {...form.register("role")}>
          <option value="">Select…</option>
          {roles.data?.map((r) => <option key={r.code} value={r.code}>{r.name}</option>)}
        </Select>
      </Field>
      {role && role.scope !== "organization" ? (
        <Field label={role.scope === "any" ? "Branch (leave empty for all branches)" : "Branch"} error={e.branch?.message}>
          <Select {...form.register("branch")}>
            <option value="">{role.scope === "any" ? "All branches" : "Select…"}</option>
            {branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        </Field>
      ) : null}
      {role ? (
        <p className="text-xs text-muted-foreground">Grants: {role.permissions.join(", ")}</p>
      ) : null}
      <DialogFooter><Button type="submit" disabled={form.formState.isSubmitting}>Assign role</Button></DialogFooter>
    </form>
  );
}

export function StaffPage() {
  const user = useAuth((s) => s.user);
  const t = useTableState({ ordering: "-created_at" });
  const list = useList<StaffAssignment>("staff-assignments", t.query);
  const save = useSave<StaffAssignment>("staff-assignments");
  const remove = useRemove("staff-assignments", { label: "Assignment" });
  const [open, setOpen] = React.useState(false);
  const [deleting, setDeleting] = React.useState<StaffAssignment | null>(null);
  const canManage = canOrgWide(user, "staff.manage");

  return (
    <>
      <PageHeader
        title="Staff"
        description="Role assignments. Organization admins manage all branches; other roles are limited to their branch."
        crumbs={[{ label: "Admin", to: "/admin" }, { label: "Staff" }]}
        actions={canManage ? <Button onClick={() => setOpen(true)}><Plus /> Assign role</Button> : null}
      />
      <Toolbar>
        <SearchInput value={t.search} onChange={t.setSearch} placeholder="Name or email…" />
        <Select className="sm:w-48" value={t.filters.role__code ?? ""} onChange={(e) => t.setFilter("role__code", e.target.value)} aria-label="Filter by role">
          <option value="">All roles</option>
          <option value="org_admin">Organization Admin</option>
          <option value="branch_manager">Branch Manager</option>
          <option value="receptionist">Receptionist</option>
          <option value="event_manager">Event Manager</option>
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
        empty={{ title: "No staff assignments" }}
        columns={[
          { key: "user", header: "Person", sortKey: "user__full_name", cell: (a) => <div><div className="font-medium">{a.user_detail.full_name}</div><div className="text-xs text-muted-foreground">{a.user_detail.email}</div></div> },
          { key: "role", header: "Role", cell: (a) => <Badge variant="secondary">{a.role_name}</Badge> },
          { key: "scope", header: "Scope", cell: (a) => <div className="text-sm">{a.organization_name}<div className="text-xs text-muted-foreground">{a.branch_name ?? "All branches"}</div></div> },
          { key: "active", header: "Status", cell: (a) => (a.is_active ? <Badge variant="success">Active</Badge> : <Badge variant="secondary">Suspended</Badge>) },
          { key: "since", header: "Since", sortKey: "created_at", cell: (a) => formatDate(a.created_at) },
        ]}
        rowActions={(a) =>
          canOrgWide(user, "staff.manage", a.organization) && a.user !== user?.id ? (
            <>
              <Button
                variant="ghost"
                size="icon"
                aria-label={a.is_active ? "Suspend" : "Reactivate"}
                onClick={() =>
                  save.mutate(
                    { id: a.id, data: { is_active: !a.is_active } },
                    { onSuccess: () => toast.success(a.is_active ? "Suspended" : "Reactivated"), onError: (e) => toast.error(e instanceof ApiError ? e.summary : "Failed") },
                  )
                }
              >
                {a.is_active ? <UserX /> : <UserCheck />}
              </Button>
              <Button variant="ghost" size="icon" onClick={() => setDeleting(a)} aria-label="Revoke"><Trash2 /></Button>
            </>
          ) : null
        }
      />
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Assign a role</DialogTitle>
            <DialogDescription>Permissions are enforced by the server for the selected organization or branch.</DialogDescription>
          </DialogHeader>
          {open ? <AssignForm onDone={() => setOpen(false)} /> : null}
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title="Revoke this role?"
        description={`${deleting?.user_detail.full_name} will lose ${deleting?.role_name} access to ${deleting?.branch_name ?? deleting?.organization_name}.`}
        confirmLabel="Revoke"
        pending={remove.isPending}
        onConfirm={() => deleting && remove.mutate(deleting.id, { onSuccess: () => setDeleting(null) })}
      />
    </>
  );
}
