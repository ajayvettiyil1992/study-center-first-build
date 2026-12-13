import { useQueryClient } from "@tanstack/react-query";
import { Banknote, CalendarPlus, Pause, Pencil, Play, Plus, RefreshCw, XCircle } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { CustomerPicker } from "@/components/customer-picker";
import { DataTable, SearchInput, useTableState } from "@/components/data-table";
import { Field, FormError } from "@/components/forms";
import { PageHeader, StatusBadge, Toolbar } from "@/components/page";
import { Tabs } from "@/components/tabs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input, Select, Textarea } from "@/components/ui/input";
import { OfflinePaymentDialog } from "@/features/admin-bookings/BookingsPage";
import { useList, useOptions, useSave } from "@/hooks/useResource";
import { api, ApiError } from "@/services/api";
import type { Branch, Organization, SeatCategory } from "@/types/api";
import type { Customer, Membership, MembershipPlan } from "@/types/domain";
import { formatDate, formatMoney, titleCase, todayIn } from "@/utils/format";

function PlanForm({ initial, onDone }: { initial?: MembershipPlan; onDone: () => void }) {
  const orgs = useOptions<Organization>("organizations");
  const [v, setV] = React.useState({
    organization: initial?.organization ?? "", branch: initial?.branch ?? "", name: initial?.name ?? "", description: initial?.description ?? "",
    seat_mode: initial?.seat_mode ?? "flexible", seat_category: initial?.seat_category ?? "", duration_unit: initial?.duration_unit ?? "month",
    duration_count: String(initial?.duration_count ?? 1), price: initial?.price ?? "", tax_percent: initial?.tax_percent ?? "0",
    hours_quota: initial?.hours_quota?.toString() ?? "", daily_hours_limit: initial?.daily_hours_limit?.toString() ?? "",
    max_pause_days: String(initial?.max_pause_days ?? 0), is_active: initial?.is_active ?? true, is_public: initial?.is_public ?? true,
  });
  const onlyOrg = orgs.data?.length === 1 ? orgs.data[0].id : "";
  React.useEffect(() => { if (onlyOrg) setV((c) => (c.organization ? c : { ...c, organization: onlyOrg })); }, [onlyOrg]);
  const branches = useOptions<Branch>("branches", { organization: v.organization || undefined }, !!v.organization);
  const cats = useOptions<SeatCategory>("seat-categories");
  const save = useSave<MembershipPlan>("membership-plans");
  const [err, setErr] = React.useState<string>();
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setV({ ...v, [k]: e.target.type === "checkbox" ? (e.target as HTMLInputElement).checked : e.target.value });
  const num = (s: string) => (s === "" ? null : Number(s));
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await save.mutateAsync({ id: initial?.id, data: {
        ...v, branch: v.branch || null, seat_category: v.seat_category || null, duration_count: Number(v.duration_count),
        hours_quota: v.seat_mode === "flexible" ? num(v.hours_quota) : null, daily_hours_limit: v.seat_mode === "flexible" ? num(v.daily_hours_limit) : null,
        max_pause_days: Number(v.max_pause_days),
      } as never });
      toast.success("Plan saved");
      onDone();
    } catch (x) {
      setErr(x instanceof ApiError ? x.summary : "Could not save");
    }
  };
  return (
    <form onSubmit={submit} className="space-y-3">
      <FormError message={err} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Name"><Input value={v.name} onChange={set("name")} required /></Field>
        <Field label="Organization"><Select value={v.organization} onChange={set("organization")} disabled={!!initial}><option value="">Select…</option>{orgs.data?.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</Select></Field>
        <Field label="Branch"><Select value={v.branch} onChange={set("branch")}><option value="">All branches</option>{branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>
        <Field label="Seat"><Select value={v.seat_mode} onChange={set("seat_mode")}><option value="flexible">Flexible (book any seat)</option><option value="assigned">Assigned (reserved seat)</option></Select></Field>
        <Field label="Seat category"><Select value={v.seat_category} onChange={set("seat_category")}><option value="">Any</option>{cats.data?.filter((c) => !c.organization || c.organization === v.organization).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Length"><Input type="number" min={1} value={v.duration_count} onChange={set("duration_count")} /></Field>
          <Field label="Unit"><Select value={v.duration_unit} onChange={set("duration_unit")}><option value="day">Days</option><option value="week">Weeks</option><option value="month">Months</option><option value="quarter">Quarters</option><option value="halfyear">Half years</option></Select></Field>
        </div>
        <Field label="Price"><Input type="number" step="0.01" min="0" value={v.price} onChange={set("price")} required /></Field>
        <Field label="Tax %"><Input type="number" step="0.01" min="0" value={v.tax_percent} onChange={set("tax_percent")} /></Field>
        {v.seat_mode === "flexible" ? (
          <>
            <Field label="Hours per period" hint="Empty = unlimited"><Input type="number" min={1} value={v.hours_quota} onChange={set("hours_quota")} /></Field>
            <Field label="Hours per day" hint="Empty = unlimited"><Input type="number" min={1} max={24} value={v.daily_hours_limit} onChange={set("daily_hours_limit")} /></Field>
          </>
        ) : null}
        <Field label="Pause allowance (days)"><Input type="number" min={0} value={v.max_pause_days} onChange={set("max_pause_days")} /></Field>
      </div>
      <Field label="Description"><Textarea value={v.description} onChange={set("description")} /></Field>
      <div className="flex gap-4 text-sm">
        <label className="flex items-center gap-2"><input type="checkbox" checked={v.is_active} onChange={set("is_active")} /> Active</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={v.is_public} onChange={set("is_public")} /> Offered online</label>
      </div>
      <DialogFooter><Button type="submit" disabled={save.isPending}>Save plan</Button></DialogFooter>
    </form>
  );
}

function SellDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const branches = useOptions<Branch>("branches");
  const plans = useOptions<MembershipPlan>("membership-plans", { is_active: true });
  const [customer, setCustomer] = React.useState<Customer | null>(null);
  const [branch, setBranch] = React.useState("");
  const [plan, setPlan] = React.useState("");
  const [start, setStart] = React.useState(todayIn("Asia/Kolkata"));
  const [busy, setBusy] = React.useState(false);
  const [created, setCreated] = React.useState<Membership | null>(null);
  const b = branches.data?.find((x) => x.id === branch);
  const offered = plans.data?.filter((p) => b && p.organization === b.organization && (!p.branch || p.branch === b.id));
  const submit = async () => {
    setBusy(true);
    try {
      const m = await api.post<Membership>("/memberships/", { customer: customer!.id, branch, plan, start_date: start });
      qc.invalidateQueries({ queryKey: ["memberships"] });
      setCreated(m);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.summary : "Could not create the membership");
    } finally {
      setBusy(false);
    }
  };
  const close = () => {
    setCreated(null);
    setCustomer(null);
    onOpenChange(false);
  };
  return (
    <Dialog open={open} onOpenChange={(o) => (o ? onOpenChange(o) : close())}>
      <DialogContent>
        <DialogHeader><DialogTitle>Sell a membership</DialogTitle></DialogHeader>
        {created ? (
          <div className="space-y-3 text-sm">
            <p>{created.reference}: {created.plan_detail.name} for {created.customer.full_name}{created.seat_number ? `, seat ${created.seat_number}` : ""}. Total {formatMoney(created.total, created.currency)}.</p>
            {created.status === "pending_payment" ? <OfflinePaymentDialog open onOpenChange={(o) => !o && close()} kind="membership" id={created.id} amount={created.total} currency={created.currency} onDone={() => { qc.invalidateQueries({ queryKey: ["memberships"] }); close(); }} /> : <Button onClick={close}>Done</Button>}
          </div>
        ) : (
          <div className="space-y-3">
            <Field label="Customer"><CustomerPicker value={customer} onChange={setCustomer} /></Field>
            <Field label="Branch"><Select value={branch} onChange={(e) => { setBranch(e.target.value); setPlan(""); }}><option value="">Select…</option>{branches.data?.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select></Field>
            <Field label="Plan"><Select value={plan} onChange={(e) => setPlan(e.target.value)} disabled={!branch}><option value="">Select…</option>{offered?.map((p) => <option key={p.id} value={p.id}>{p.name} · {formatMoney(p.total, p.currency)}</option>)}</Select></Field>
            <Field label="Start date"><Input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
            <DialogFooter><Button disabled={!customer || !plan || busy} onClick={submit}>Create membership</Button></DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function MembershipsAdminPage() {
  const qc = useQueryClient();
  const [tab, setTab] = React.useState<"members" | "plans">("members");
  const mt = useTableState({ ordering: "-starts_at" });
  const pt = useTableState({});
  const members = useList<Membership>("memberships", mt.query, tab === "members");
  const plans = useList<MembershipPlan>("membership-plans", pt.query, tab === "plans");
  const [editing, setEditing] = React.useState<MembershipPlan | null | undefined>();
  const [selling, setSelling] = React.useState(false);
  const [paying, setPaying] = React.useState<Membership | null>(null);
  const [extending, setExtending] = React.useState<Membership | null>(null);
  const [days, setDays] = React.useState(7);
  const [reason, setReason] = React.useState("");
  const act = async (m: Membership, path: string, ok: string, body: object = {}) => {
    try {
      await api.post(`/memberships/${m.id}/${path}/`, body);
      toast.success(ok);
      qc.invalidateQueries({ queryKey: ["memberships"] });
    } catch (e) {
      toast.error(e instanceof ApiError ? e.summary : "Failed");
    }
  };
  return (
    <>
      <PageHeader title="Memberships" crumbs={[{ label: "Admin", to: "/admin" }, { label: "Memberships" }]}
        actions={tab === "members" ? <Button onClick={() => setSelling(true)}><Plus /> Sell membership</Button> : <Button onClick={() => setEditing(null)}><Plus /> New plan</Button>} />
      <Tabs value={tab} onChange={setTab} items={[{ value: "members", label: "Members" }, { value: "plans", label: "Plans" }]} />
      {tab === "members" ? (
        <>
          <Toolbar>
            <SearchInput value={mt.search} onChange={mt.setSearch} placeholder="Reference, customer, seat…" />
            <Select className="sm:w-44" value={mt.filters.status ?? ""} onChange={(e) => mt.setFilter("status", e.target.value)} aria-label="Status"><option value="">Any status</option>{["pending_payment", "active", "paused", "expired", "cancelled"].map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}</Select>
          </Toolbar>
          <DataTable data={members.data} isLoading={members.isLoading} error={members.error} page={mt.page} pageSize={mt.pageSize} onPageChange={mt.setPage} ordering={mt.ordering} onOrderingChange={mt.setOrdering}
            empty={{ title: "No members yet" }}
            columns={[
              { key: "who", header: "Member", cell: (m) => <div><div className="font-medium">{m.customer.full_name}</div><div className="text-xs text-muted-foreground">{m.reference} · {m.customer.email}</div></div> },
              { key: "plan", header: "Plan", cell: (m) => <div>{m.plan_detail.name}<div className="text-xs text-muted-foreground">{m.seat_number ? `Seat ${m.seat_number} (room ${m.seat_room})` : "Flexible"}{m.usage?.hours_quota ? ` · ${m.usage.hours_used}/${m.usage.hours_quota} h` : ""}</div></div> },
              { key: "period", header: "Period", sortKey: "starts_at", cell: (m) => `${formatDate(m.starts_at)} – ${formatDate(m.ends_at)}` },
              { key: "total", header: "Total", cell: (m) => formatMoney(m.total, m.currency) },
              { key: "status", header: "Status", cell: (m) => <StatusBadge status={m.status} /> },
            ]}
            rowActions={(m) => (
              <div className="flex justify-end gap-0.5">
                {m.status === "pending_payment" ? <Button variant="ghost" size="icon" title="Record payment" aria-label="Record payment" onClick={() => setPaying(m)}><Banknote /></Button> : null}
                {m.status === "active" ? <Button variant="ghost" size="icon" title="Pause" aria-label="Pause" onClick={() => act(m, "pause", "Paused")}><Pause /></Button> : null}
                {m.status === "paused" ? <Button variant="ghost" size="icon" title="Resume" aria-label="Resume" onClick={() => act(m, "resume", "Resumed")}><Play /></Button> : null}
                {["active", "paused"].includes(m.status) ? <Button variant="ghost" size="icon" title="Extend (no charge)" aria-label="Extend" onClick={() => setExtending(m)}><CalendarPlus /></Button> : null}
                {["active", "paused", "expired"].includes(m.status) ? <Button variant="ghost" size="icon" title="Renew" aria-label="Renew" onClick={() => act(m, "renew", "Renewal created (awaiting payment)")}><RefreshCw /></Button> : null}
                {["pending_payment", "active", "paused"].includes(m.status) ? <Button variant="ghost" size="icon" title="Cancel" aria-label="Cancel" onClick={() => window.confirm(`Cancel ${m.reference}? Any reserved seat is released from now.`) && act(m, "cancel", "Cancelled")}><XCircle /></Button> : null}
              </div>
            )}
          />
        </>
      ) : (
        <DataTable data={plans.data} isLoading={plans.isLoading} error={plans.error} page={pt.page} pageSize={pt.pageSize} onPageChange={pt.setPage}
          empty={{ title: "No plans", description: "Create a flexible or reserved-seat plan to offer memberships." }}
          columns={[
            { key: "name", header: "Plan", cell: (p) => <div><div className="font-medium">{p.name}</div><div className="text-xs text-muted-foreground">{p.branch_name ?? "All branches"}</div></div> },
            { key: "mode", header: "Seat", cell: (p) => (p.seat_mode === "assigned" ? <Badge>Reserved seat</Badge> : <Badge variant="secondary">Flexible</Badge>) },
            { key: "len", header: "Length", cell: (p) => `${p.duration_count} ${p.duration_unit}${p.duration_count > 1 ? "s" : ""}` },
            { key: "price", header: "Price", cell: (p) => formatMoney(p.total, p.currency) },
            { key: "limits", header: "Limits", cell: (p) => [p.hours_quota && `${p.hours_quota} h`, p.daily_hours_limit && `${p.daily_hours_limit} h/day`, p.max_pause_days && `pause ${p.max_pause_days} d`].filter(Boolean).join(" · ") || "—" },
            { key: "state", header: "", cell: (p) => <div className="flex gap-1">{p.is_active ? <Badge variant="success">Active</Badge> : <Badge variant="secondary">Off</Badge>}{p.is_public ? null : <Badge variant="outline">Desk only</Badge>}</div> },
          ]}
          rowActions={(p) => <Button variant="ghost" size="icon" onClick={() => setEditing(p)} aria-label={`Edit ${p.name}`}><Pencil /></Button>}
        />
      )}
      <Dialog open={editing !== undefined} onOpenChange={(o) => !o && setEditing(undefined)}>
        <DialogContent size="lg"><DialogHeader><DialogTitle>{editing ? "Edit plan" : "New plan"}</DialogTitle></DialogHeader>{editing !== undefined ? <PlanForm initial={editing ?? undefined} onDone={() => setEditing(undefined)} /> : null}</DialogContent>
      </Dialog>
      <SellDialog open={selling} onOpenChange={setSelling} />
      {paying ? <OfflinePaymentDialog open onOpenChange={(o) => !o && setPaying(null)} kind="membership" id={paying.id} amount={paying.total} currency={paying.currency} onDone={() => qc.invalidateQueries({ queryKey: ["memberships"] })} /> : null}
      <Dialog open={!!extending} onOpenChange={(o) => !o && setExtending(null)}>
        <DialogContent size="sm">
          <DialogHeader><DialogTitle>Extend {extending?.reference}</DialogTitle></DialogHeader>
          <Field label="Days to add"><Input type="number" min={1} value={days} onChange={(e) => setDays(Number(e.target.value))} /></Field>
          <Field label="Reason"><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          <DialogFooter><Button disabled={!reason} onClick={() => extending && act(extending, "extend", "Extended", { days, reason }).then(() => setExtending(null))}>Extend</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
