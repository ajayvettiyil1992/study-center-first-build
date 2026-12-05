import { FileText, Loader2, Undo2 } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { DataTable, SearchInput, useTableState } from "@/components/data-table";
import { Field } from "@/components/forms";
import { PageHeader, StatusBadge, Toolbar } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input, Select } from "@/components/ui/input";
import { useList, useOptions } from "@/hooks/useResource";
import { api, ApiError, downloadFile } from "@/services/api";
import { can, useAuth } from "@/stores/auth";
import { useQueryClient } from "@tanstack/react-query";
import type { Branch } from "@/types/api";
import type { Payment } from "@/types/domain";
import { formatDateTime, formatMoney, titleCase } from "@/utils/format";

function RefundDialog({ payment, onClose }: { payment: Payment; onClose: () => void }) {
  const qc = useQueryClient();
  const max = (Number(payment.amount) - Number(payment.refunded_amount)).toFixed(2);
  const [amount, setAmount] = React.useState(max);
  const [reason, setReason] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      await api.post(`/payments/${payment.id}/refund/`, { amount, reason });
      toast.success("Refund issued");
      qc.invalidateQueries({ queryKey: ["payments"] });
      qc.invalidateQueries({ queryKey: ["bookings"] });
      onClose();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.summary : "Refund failed");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="sm">
        <DialogHeader><DialogTitle>Refund {payment.reference}</DialogTitle><DialogDescription>Up to {formatMoney(max, payment.currency)} can be refunded. {payment.gateway === "offline" ? "Hand the money back at the desk; this records it." : "The refund is sent through the payment gateway."}</DialogDescription></DialogHeader>
        <Field label="Amount"><Input type="number" step="0.01" min="0.01" max={max} value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
        <Field label="Reason"><Input value={reason} onChange={(e) => setReason(e.target.value)} required /></Field>
        <DialogFooter><Button variant="destructive" disabled={busy || !reason || !Number(amount)} onClick={submit}>{busy ? <Loader2 className="animate-spin" /> : <Undo2 />} Refund {formatMoney(amount, payment.currency)}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function PaymentsPage() {
  const user = useAuth((s) => s.user);
  const t = useTableState({ ordering: "-created_at" });
  const branches = useOptions<Branch>("branches");
  const list = useList<Payment>("payments", t.query);
  const [refunding, setRefunding] = React.useState<Payment | null>(null);
  return (
    <>
      <PageHeader title="Payments" description="Online payments are confirmed only after the gateway's signature is verified on the server." crumbs={[{ label: "Admin", to: "/admin" }, { label: "Payments" }]} />
      <Toolbar>
        <SearchInput value={t.search} onChange={t.setSearch} placeholder="Reference, order id, customer…" />
        <Select className="sm:w-48" value={t.filters.branch ?? ""} onChange={(e) => t.setFilter("branch", e.target.value)} aria-label="Branch"><option value="">All branches</option>{branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>
        <Select className="sm:w-44" value={t.filters.status ?? ""} onChange={(e) => t.setFilter("status", e.target.value)} aria-label="Status"><option value="">Any status</option>{["pending", "captured", "failed", "partially_refunded", "refunded"].map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}</Select>
        <Select className="sm:w-44" value={t.filters.payable_type ?? ""} onChange={(e) => t.setFilter("payable_type", e.target.value)} aria-label="Type"><option value="">Any purpose</option><option value="booking">Bookings</option><option value="membership">Memberships</option><option value="event_registration">Events</option></Select>
      </Toolbar>
      <DataTable data={list.data} isLoading={list.isLoading} error={list.error} page={t.page} pageSize={t.pageSize} onPageChange={t.setPage} ordering={t.ordering} onOrderingChange={t.setOrdering}
        empty={{ title: "No payments" }}
        columns={[
          { key: "ref", header: "Reference", cell: (p) => <div><div className="font-mono text-[13px]">{p.reference}</div><div className="text-xs text-muted-foreground">{p.gateway_payment_id ?? p.gateway_order_id ?? p.gateway}</div></div> },
          { key: "customer", header: "Customer", cell: (p) => <div><div>{p.customer.full_name}</div><div className="text-xs text-muted-foreground">{p.customer.email}</div></div> },
          { key: "for", header: "For", cell: (p) => <div className="max-w-xs truncate" title={p.description}>{p.description}</div> },
          { key: "amount", header: "Amount", sortKey: "amount", cell: (p) => <div>{formatMoney(p.amount, p.currency)}{Number(p.refunded_amount) ? <div className="text-xs text-muted-foreground">−{formatMoney(p.refunded_amount, p.currency)} refunded</div> : null}</div> },
          { key: "method", header: "Method", cell: (p) => <div>{titleCase(p.method)}{p.verified_by_email ? <div className="text-xs text-muted-foreground">by {p.verified_by_email}</div> : null}</div> },
          { key: "when", header: "Date", sortKey: "created_at", cell: (p) => formatDateTime(p.captured_at ?? p.created_at) },
          { key: "status", header: "Status", cell: (p) => <div><StatusBadge status={p.status} />{p.failure_reason ? <div className="text-xs text-destructive">{p.failure_reason}</div> : null}</div> },
        ]}
        rowActions={(p) => (
          <>
            {p.invoice ? <Button variant="ghost" size="icon" aria-label={`Invoice ${p.invoice.number}`} title={p.invoice.number} onClick={() => downloadFile(`/invoices/${p.invoice!.id}/pdf/`, `${p.invoice!.number}.pdf`, { download: 1 }).catch(() => toast.error("Download failed"))}><FileText /></Button> : null}
            {["captured", "partially_refunded"].includes(p.status) && can(user, "payments.refund", { branchId: p.branch }) ? <Button variant="ghost" size="icon" aria-label={`Refund ${p.reference}`} title="Refund" onClick={() => setRefunding(p)}><Undo2 /></Button> : null}
          </>
        )}
      />
      {refunding ? <RefundDialog payment={refunding} onClose={() => setRefunding(null)} /> : null}
    </>
  );
}
