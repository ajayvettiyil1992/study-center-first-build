import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Building2, Check, Globe, Loader2, Users, X } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { SearchInput } from "@/components/data-table";
import { Field, FormError } from "@/components/forms";
import { Avatar, FilterPills, InfoRow, PageHeader, Toolbar } from "@/components/page";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/dialog";
import { Select, Textarea } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useOptions } from "@/hooks/useResource";
import { api, ApiError } from "@/services/api";
import type { Branch } from "@/types/api";
import { cn } from "@/utils/cn";
import { formatDateTime, titleCase } from "@/utils/format";
import type { OrgRequest } from "./api";

type StatusFilter = "pending" | "approved" | "rejected" | "cancelled" | "all";
const ROLES = [
  { value: "receptionist", label: "Receptionist", branch: true },
  { value: "branch_manager", label: "Branch Manager", branch: true },
  { value: "event_manager", label: "Event Manager", branch: false },
  { value: "org_admin", label: "Organization Admin", branch: false },
];
const TONE: Record<OrgRequest["status"], "warning" | "success" | "destructive" | "secondary"> = {
  pending: "warning", approved: "success", rejected: "destructive", cancelled: "secondary",
};

function Decision({ r, onDone }: { r: OrgRequest; onDone: () => void }) {
  const [role, setRole] = React.useState("receptionist");
  const [branch, setBranch] = React.useState("");
  const [note, setNote] = React.useState("");
  const [err, setErr] = React.useState<string>();
  const [busy, setBusy] = React.useState<"approve" | "reject" | null>(null);
  const branches = useOptions<Branch>("branches", { organization: r.target_organization ?? undefined }, r.kind === "join" && !!r.target_organization);
  const needsBranch = ROLES.find((x) => x.value === role)?.branch;

  const decide = async (action: "approve" | "reject") => {
    setBusy(action);
    setErr(undefined);
    try {
      await api.post(`/onboarding/admin/requests/${r.id}/${action}/`, action === "approve" ? { role: r.kind === "join" ? role : undefined, branch: needsBranch ? branch : undefined, note } : { note });
      toast.success(action === "approve" ? "Request approved" : "Request rejected");
      onDone();
    } catch (x) {
      setErr(x instanceof ApiError ? x.summary : "Could not save the decision");
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="space-y-3">
      <FormError message={err} />
      {r.kind === "join" ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Role to grant"><Select value={role} onChange={(e) => setRole(e.target.value)}>{ROLES.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}</Select></Field>
          <Field label="Branch" hint={needsBranch ? "This role works in one branch" : "Not needed for this role"}>
            <Select value={branch} onChange={(e) => setBranch(e.target.value)} disabled={!needsBranch} aria-label="Branch">
              <option value="">Choose…</option>
              {branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          </Field>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">Approving creates <span className="font-medium text-foreground">{r.name}</span> at <span className="font-medium text-foreground">{r.domain}</span> and makes the applicant its Organization Admin.</p>
      )}
      <Field label="Note to the applicant" hint="Required when rejecting"><Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={500} /></Field>
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={() => decide("reject")} disabled={!!busy || !note.trim()}>{busy === "reject" ? <Loader2 className="animate-spin" /> : <X />} Reject</Button>
        <Button onClick={() => decide("approve")} disabled={!!busy || (r.kind === "join" && needsBranch && !branch)}>{busy === "approve" ? <Loader2 className="animate-spin" /> : <Check />} Approve</Button>
      </div>
    </div>
  );
}

/** Platform administrators: individuals asking to register or join an organisation. */
export function OrganisationRequestsPage() {
  const qc = useQueryClient();
  const [status, setStatus] = React.useState<StatusFilter>("pending");
  const [search, setSearch] = React.useState("");
  const [open, setOpen] = React.useState<OrgRequest | null>(null);
  const q = useQuery({
    queryKey: ["onboarding", "admin", status, search],
    queryFn: () => api.get<{ counts: Record<string, number>; results: OrgRequest[] }>("/onboarding/admin/requests/", { ...(status !== "all" ? { status } : {}), ...(search ? { search } : {}) }),
  });
  const counts = q.data?.counts ?? {};
  const done = () => {
    setOpen(null);
    void qc.invalidateQueries({ queryKey: ["onboarding"] });
  };
  return (
    <>
      <PageHeader title="Organisation requests" description="Individuals asking to register their own organisation, or to join one. Approve or reject each request." crumbs={[{ label: "Admin", to: "/admin" }, { label: "Organisation requests" }]} />
      <Toolbar>
        <FilterPills<StatusFilter> value={status} onChange={setStatus} items={[
          { value: "pending", label: "Pending", count: counts.pending }, { value: "approved", label: "Approved", count: counts.approved },
          { value: "rejected", label: "Rejected", count: counts.rejected }, { value: "cancelled", label: "Withdrawn", count: counts.cancelled }, { value: "all", label: "All" },
        ]} />
        <SearchInput value={search} onChange={setSearch} />
      </Toolbar>
      {q.isLoading ? <Skeleton className="h-60 rounded-3xl" /> : !q.data?.results.length ? (
        <div className="rounded-3xl border bg-card p-10 text-center text-sm text-muted-foreground">No {status === "all" ? "" : `${status} `}requests.</div>
      ) : (
        <ul className="space-y-3" data-testid="org-requests">
          {q.data.results.map((r) => (
            <li key={r.id}>
              <button type="button" onClick={() => setOpen(r)} className={cn("lift flex w-full flex-wrap items-center gap-4 rounded-3xl border bg-card p-5 text-left shadow-tier1", open?.id === r.id && "border-primary")}>
                <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-primary/10 text-primary">{r.kind === "create" ? <Building2 className="h-5 w-5" /> : <Users className="h-5 w-5" />}</span>
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{r.kind === "create" ? `Register ${r.name}` : `Join ${r.target_organization_name}`}</p>
                  <p className="text-sm text-muted-foreground">{r.applicant.full_name} · {r.applicant.email}{r.domain ? ` · ${r.domain}` : ""}</p>
                </div>
                <span className="text-xs text-muted-foreground">{formatDateTime(r.created_at)}</span>
                <Badge variant={TONE[r.status]}>{r.status_label}</Badge>
              </button>
            </li>
          ))}
        </ul>
      )}
      <Sheet open={!!open} onOpenChange={(o) => !o && setOpen(null)} eyebrow={open?.kind_label} title={open ? (open.kind === "create" ? open.name : open.target_organization_name ?? "") : ""}
        badge={open ? <Badge variant={TONE[open.status]}>{open.status_label}</Badge> : null}>
        {open ? (
          <div className="space-y-6">
            <div className="flex items-center gap-3">
              <Avatar name={open.applicant.full_name} className="h-11 w-11" />
              <div><p className="font-medium">{open.applicant.full_name}</p><p className="text-sm text-muted-foreground">{open.applicant.email}{open.applicant.phone ? ` · ${open.applicant.phone}` : ""}</p></div>
            </div>
            <div className="divide-y rounded-2xl border px-4">
              {open.kind === "create" ? (
                <>
                  <InfoRow label="Web address"><span className="flex items-center gap-1"><Globe className="h-3.5 w-3.5" />{open.domain}</span></InfoRow>
                  <InfoRow label="Business type">{titleCase(open.business_type || "other")}</InfoRow>
                  {open.legal_name ? <InfoRow label="Legal name">{open.legal_name}</InfoRow> : null}
                  {open.tax_id ? <InfoRow label="GSTIN">{open.tax_id}</InfoRow> : null}
                  <InfoRow label="Contact">{[open.email, open.phone].filter(Boolean).join(" · ")}</InfoRow>
                </>
              ) : <InfoRow label="Organisation">{open.target_organization_name}</InfoRow>}
              <InfoRow label="Applicant's account">{titleCase(open.applicant.account_type)}</InfoRow>
              <InfoRow label="Sent">{formatDateTime(open.created_at)}</InfoRow>
              {open.decided_at ? <InfoRow label="Decided">{formatDateTime(open.decided_at)}</InfoRow> : null}
              {open.granted_role_name ? <InfoRow label="Role granted">{open.granted_role_name}</InfoRow> : null}
            </div>
            {open.message ? <div><p className="mb-1 text-sm font-medium">Message</p><p className="whitespace-pre-wrap rounded-2xl bg-muted/60 p-3 text-sm">{open.message}</p></div> : null}
            {open.decision_note && open.status !== "pending" ? <div><p className="mb-1 text-sm font-medium">Decision note</p><p className="rounded-2xl bg-muted/60 p-3 text-sm">{open.decision_note}</p></div> : null}
            {open.status === "pending" ? <Decision key={open.id} r={open} onDone={done} /> : null}
          </div>
        ) : null}
      </Sheet>
    </>
  );
}

export default OrganisationRequestsPage;
