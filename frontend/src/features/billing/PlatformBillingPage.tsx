import { useQueryClient } from "@tanstack/react-query";
import { CalendarCheck, Loader2 } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { DataTable, useTableState } from "@/components/data-table";
import { FilterPills, PageHeader, StatusBadge, Toolbar } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { useList, useOptions } from "@/hooks/useResource";
import { ApiError } from "@/services/api";
import type { Organization } from "@/types/api";
import { formatDate, formatMoney } from "@/utils/format";
import { billingApi, type FeeStatement, monthLabel } from "./api";
import { StatementDialog } from "./BillingPage";

const lastMonth = () => {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};

/**
 * The platform's side: every tenant's monthly statement. A month is closed (built from the ledger) on the 1st
 * by a scheduled job, or here by hand; an open statement can be rebuilt, then issued and marked paid.
 */
export function PlatformBillingPage() {
  const qc = useQueryClient();
  const t = useTableState({ ordering: "-month" });
  const list = useList<FeeStatement>("billing/statements", t.query);
  const orgs = useOptions<Organization>("organizations");
  const [month, setMonth] = React.useState(lastMonth);
  const [closeOrg, setCloseOrg] = React.useState("");
  const [closing, setClosing] = React.useState(false);
  const [open, setOpen] = React.useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ["billing/statements"] }).then(() => qc.invalidateQueries({ queryKey: ["billing"] }));

  const close = async () => {
    setClosing(true);
    try {
      const r = await billingApi.close(`${month}-01`, closeOrg || undefined);
      toast.success(`${r.length} statement${r.length === 1 ? "" : "s"} for ${monthLabel(`${month}-01`)} built`);
      refresh();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.summary : "Could not close the month");
    } finally {
      setClosing(false);
    }
  };

  const act = async (id: string, action: "issue" | "mark-paid" | "void" | "reopen") => {
    const note = action === "mark-paid" ? window.prompt("Payment reference (optional)") ?? "" : "";
    try {
      await billingApi.setStatus(id, action, note);
      toast.success(action === "mark-paid" ? "Marked paid" : action === "issue" ? "Issued" : action === "void" ? "Voided" : "Reopened");
      refresh();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.summary : "Could not update the statement");
    }
  };

  return (
    <>
      <PageHeader
        title="Platform billing"
        description="What each organisation and individual owes the platform, month by month."
        crumbs={[{ label: "Admin", to: "/admin" }, { label: "Platform billing" }]}
      />
      <div className="mb-6 flex flex-wrap items-end gap-3 rounded-3xl border bg-card p-5 shadow-tier1">
        <div className="space-y-1"><label className="text-xs text-muted-foreground" htmlFor="pb-month">Month</label><Input id="pb-month" type="month" className="w-44" value={month} onChange={(e) => setMonth(e.target.value)} /></div>
        <div className="space-y-1">
          <label className="text-xs text-muted-foreground" htmlFor="pb-org">Tenant</label>
          <Select id="pb-org" className="w-56" value={closeOrg} onChange={(e) => setCloseOrg(e.target.value)}>
            <option value="">All tenants</option>
            {orgs.data?.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </Select>
        </div>
        <Button onClick={close} disabled={closing || !month}>{closing ? <Loader2 className="animate-spin" /> : <CalendarCheck />} Build statements</Button>
        <p className="basis-full text-xs text-muted-foreground">Open statements are rebuilt from the ledger; issued and paid ones are kept as they are.</p>
      </div>
      <Toolbar>
        <Select className="sm:w-56" value={t.filters.organization ?? ""} onChange={(e) => t.setFilter("organization", e.target.value)} aria-label="Tenant">
          <option value="">All tenants</option>
          {orgs.data?.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </Select>
        <FilterPills className="w-full pt-1" value={t.filters.status ?? ""} onChange={(v) => t.setFilter("status", v)}
          items={[{ value: "", label: "All" }, { value: "open", label: "Open" }, { value: "issued", label: "Issued" }, { value: "paid", label: "Paid" }, { value: "void", label: "Void" }]} />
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
        onRowClick={(s) => setOpen(s.id)}
        empty={{ title: "No statements yet", description: "Build a month's statements above, or wait for the 1st." }}
        columns={[
          { key: "org", header: "Tenant", cell: (s) => <span className="font-medium">{s.organization_name}</span> },
          { key: "month", header: "Month", sortKey: "month", cell: (s) => monthLabel(s.month) },
          { key: "total", header: "Total", sortKey: "total", cell: (s) => <span className="tabular-nums">{formatMoney(s.total, s.currency)}</span> },
          { key: "status", header: "Status", cell: (s) => <StatusBadge status={s.status} /> },
          { key: "paid", header: "Paid", cell: (s) => (s.paid_at ? formatDate(s.paid_at) : "—") },
        ]}
      />
      <StatementDialog id={open} onOpenChange={(o) => !o && setOpen(null)} actions={(s) => (
        <>
          {s.status === "open" ? <Button variant="outline" onClick={() => act(s.id, "issue")}>Issue</Button> : null}
          {s.status === "open" || s.status === "issued" ? <Button onClick={() => act(s.id, "mark-paid")}>Mark paid</Button> : null}
          {s.status !== "void" && s.status !== "paid" ? <Button variant="ghost" onClick={() => act(s.id, "void")}>Void</Button> : null}
          {s.status === "issued" || s.status === "void" ? <Button variant="ghost" onClick={() => act(s.id, "reopen")}>Reopen</Button> : null}
        </>
      )} />
    </>
  );
}
