import { Pencil, Plus } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { DataTable, SearchInput, useTableState } from "@/components/data-table";
import { Field, FormError } from "@/components/forms";
import { Avatar, PageHeader, StatusBadge, Toolbar } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Sheet } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs } from "@/components/tabs";
import { can, useAuth } from "@/stores/auth";
import { Input, Select } from "@/components/ui/input";
import { useList, useOptions, useSave } from "@/hooks/useResource";
import { useSite } from "@/stores/site";
import type { Organization } from "@/types/api";
import { ApiError } from "@/services/api";
import type { Booking, Customer, Payment } from "@/types/domain";
import { formatDate, formatMoney, formatRange } from "@/utils/format";

function CustomerForm({ initial, onDone }: { initial?: Customer; onDone: () => void }) {
  const save = useSave<Customer>("customers");
  const orgSite = useSite((s) => s.site?.organization);
  const orgs = useOptions<Organization>("organizations", {}, !orgSite && !initial);
  const [v, setV] = React.useState({ full_name: initial?.full_name ?? "", email: initial?.email ?? "", phone: initial?.phone ?? "", password: "", organization: "" });
  const [err, setErr] = React.useState<string>();
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const data = initial ? { full_name: v.full_name, phone: v.phone } : { ...v, password: v.password || undefined, organization: v.organization || undefined };
      await save.mutateAsync({ id: initial?.id, data });
      toast.success(initial ? "Customer updated" : "Customer registered");
      onDone();
    } catch (x) {
      setErr(x instanceof ApiError ? x.summary : "Could not save");
    }
  };
  return (
    <form onSubmit={submit} className="space-y-3">
      <FormError message={err} />
      {!initial && !orgSite && (orgs.data?.length ?? 0) > 1 ? (
        <Field label="Organization" hint="Customer accounts belong to one organization's site">
          <Select value={v.organization} onChange={(e) => setV({ ...v, organization: e.target.value })}><option value="">Choose…</option>{orgs.data?.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</Select>
        </Field>
      ) : null}
      <Field label="Full name"><Input value={v.full_name} onChange={(e) => setV({ ...v, full_name: e.target.value })} required /></Field>
      <Field label="Email"><Input type="email" value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} disabled={!!initial} required /></Field>
      <Field label="Phone"><Input value={v.phone} onChange={(e) => setV({ ...v, phone: e.target.value })} /></Field>
      {!initial ? <Field label="Temporary password" hint="Optional. Without one the customer cannot sign in online until a password is set."><Input type="password" minLength={8} value={v.password} onChange={(e) => setV({ ...v, password: e.target.value })} /></Field> : null}
      <DialogFooter><Button type="submit" disabled={save.isPending}>Save</Button></DialogFooter>
    </form>
  );
}

function CustomerPanel({ customer, onEdit }: { customer: Customer; onEdit: () => void }) {
  const [tab, setTab] = React.useState<"bookings" | "payments">("bookings");
  const user = useAuth((s) => s.user);
  const bookings = useList<Booking>("bookings", { user: customer.id, page_size: 20, ordering: "-starts_at" }, can(user, "bookings.view"));
  const payments = useList<Payment>("payments", { user: customer.id, page_size: 20, ordering: "-created_at" }, can(user, "payments.view"));
  const spent = (payments.data?.results ?? []).filter((p) => p.status === "captured" || p.status === "partially_refunded").reduce((t, p) => t + Number(p.amount), 0);
  return (
    <div className="space-y-5 text-sm">
      <div className="flex items-center gap-4">
        <Avatar name={customer.full_name} className="h-16 w-16 text-xl" />
        <div className="min-w-0">
          <div className="truncate text-xl font-medium tracking-headline">{customer.full_name}</div>
          <div className="truncate text-muted-foreground">{customer.email}</div>
          {customer.phone ? <div className="text-muted-foreground">{customer.phone}</div> : null}
        </div>
      </div>
      <div className="grid grid-cols-3 gap-3 text-center">
        <div className="rounded-3xl bg-primary/5 p-3"><div className="text-2xl font-medium text-primary tabular-nums">{customer.booking_count}</div><div className="text-xs text-muted-foreground">Bookings</div></div>
        <div className="rounded-3xl bg-primary/5 p-3"><div className="text-2xl font-medium text-primary tabular-nums">{payments.data?.count ?? "–"}</div><div className="text-xs text-muted-foreground">Payments</div></div>
        <div className="rounded-3xl bg-primary/5 p-3"><div className="truncate text-2xl font-medium text-primary tabular-nums">{formatMoney(spent).replace(/\.00$/, "")}</div><div className="text-xs text-muted-foreground">Spend</div></div>
      </div>
      <p className="text-xs text-muted-foreground">Customer since {formatDate(customer.date_joined)}</p>
      <Tabs value={tab} onChange={setTab} items={[{ value: "bookings", label: "Bookings" }, { value: "payments", label: "Payments" }]} />
      {tab === "bookings" ? (
        bookings.isLoading ? <Skeleton className="h-32" /> : !bookings.data?.results.length ? <p className="text-muted-foreground">No bookings.</p> : (
          <div className="space-y-2">
            {bookings.data.results.map((b) => (
              <div key={b.id} className="rounded-3xl bg-muted/50 px-4 py-3">
                <div className="flex items-center justify-between gap-2"><span className="flex items-center gap-2 font-mono text-[13px]">{b.reference} <StatusBadge status={b.status} /></span><span className="font-semibold">{formatMoney(b.total, b.currency)}</span></div>
                <div className="text-muted-foreground">{b.branch_name} · Seat {Array.from(new Set(b.items.map((i) => i.seat_number))).join(", ")}</div>
                <div className="text-xs text-muted-foreground">{formatRange(b.starts_at, b.ends_at, b.branch_timezone)}</div>
              </div>
            ))}
          </div>
        )
      ) : payments.isLoading ? <Skeleton className="h-32" /> : !payments.data?.results.length ? <p className="text-muted-foreground">No payments.</p> : (
        <div className="space-y-2">
          {payments.data.results.map((p) => (
            <div key={p.id} className="flex items-center justify-between gap-2 rounded-3xl bg-muted/50 px-4 py-3">
              <div className="min-w-0"><div className="truncate font-semibold">{p.description || p.reference}</div><div className="text-xs text-muted-foreground">{formatDate(p.captured_at ?? p.created_at)} · {p.method}</div></div>
              <div className="text-right"><div className="font-semibold">{formatMoney(p.amount, p.currency)}</div><StatusBadge status={p.status} /></div>
            </div>
          ))}
        </div>
      )}
      <div className="sticky bottom-0 -mx-6 -mb-5 flex justify-end gap-2 border-t bg-card px-6 py-4">
        <Button variant="outline" onClick={onEdit}><Pencil /> Edit details</Button>
      </div>
    </div>
  );
}

export function CustomersPage() {
  const t = useTableState({});
  const [email, setEmail] = React.useState("");
  const list = useList<Customer>("customers", { ...t.query, email: email || undefined });
  const [editing, setEditing] = React.useState<Customer | null | undefined>();
  const [viewing, setViewing] = React.useState<Customer | null>(null);
  return (
    <>
      <PageHeader title="Customers" description="Customers with bookings, memberships or event registrations at your branches." crumbs={[{ label: "Admin", to: "/admin" }, { label: "Customers" }]}
        actions={<Button onClick={() => setEditing(null)}><Plus /> Add customer</Button>} />
      <Toolbar>
        <SearchInput value={t.search} onChange={t.setSearch} placeholder="Name or phone…" />
        <Input className="sm:w-72" type="email" placeholder="Find any account by exact email" value={email} onChange={(e) => setEmail(e.target.value.trim())} aria-label="Exact email" />
      </Toolbar>
      <DataTable onRowClick={setViewing} selectedId={viewing?.id} data={list.data} isLoading={list.isLoading} error={list.error} page={t.page} pageSize={t.pageSize} onPageChange={t.setPage}
        empty={{ title: "No customers yet", description: "Customers appear once they book at one of your branches." }}
        columns={[
          { key: "name", header: "Customer", cell: (c) => <div className="flex items-center gap-3"><Avatar name={c.full_name} /><div className="min-w-0"><div className="truncate font-semibold">{c.full_name}</div><div className="truncate text-xs text-muted-foreground">{c.email}</div></div></div> },
          { key: "phone", header: "Phone", cell: (c) => c.phone || "—" },
          { key: "bookings", header: "Total bookings", cell: (c) => <span className="font-semibold tabular-nums">{c.booking_count}</span> },
          { key: "joined", header: "Joined", cell: (c) => formatDate(c.date_joined) },
        ]}
        rowActions={(c) => <Button variant="ghost" size="icon" onClick={() => setEditing(c)} aria-label={`Edit ${c.full_name}`}><Pencil /></Button>}
      />
      <Sheet open={!!viewing} onOpenChange={(o) => !o && setViewing(null)} eyebrow="Customer" title={viewing?.full_name ?? ""}>
        {viewing ? <CustomerPanel customer={viewing} onEdit={() => { setEditing(viewing); setViewing(null); }} /> : null}
      </Sheet>
      <Dialog open={editing !== undefined} onOpenChange={(o) => !o && setEditing(undefined)}>
        <DialogContent>
          <DialogHeader><DialogTitle>{editing ? "Edit customer" : "Register customer"}</DialogTitle><DialogDescription>Email addresses identify accounts and cannot be changed here.</DialogDescription></DialogHeader>
          {editing !== undefined ? <CustomerForm initial={editing ?? undefined} onDone={() => setEditing(undefined)} /> : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
