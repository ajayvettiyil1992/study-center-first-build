import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Loader2, Trash2, Upload } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { CustomerPicker } from "@/components/customer-picker";
import { SearchInput } from "@/components/data-table";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { api, ApiError, downloadFile, sendForm } from "@/services/api";
import type { PromoCode } from "@/types/domain";

interface Recipient { id: string; email: string; name: string; created_at: string }
interface ImportReport { added: number; existing: number; removed?: number; invalid: { row: number; email: string; reason: string }[]; total: number }

/** Who a "selected customers" voucher is for: customers picked from the list, or a spreadsheet of emails. */
export function VoucherCustomersDialog({ promo, onOpenChange }: { promo: PromoCode | null; onOpenChange: (o: boolean) => void }) {
  return (
    <Dialog open={!!promo} onOpenChange={onOpenChange}>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>Customers for {promo?.code}</DialogTitle>
          <DialogDescription>Matched by email, so people on the list who sign up later can use it too.</DialogDescription>
        </DialogHeader>
        {promo ? <Recipients promo={promo} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function Recipients({ promo }: { promo: PromoCode }) {
  const qc = useQueryClient();
  const base = `/promo-codes/${promo.id}/recipients/`;
  const [search, setSearch] = React.useState("");
  const list = useQuery({ queryKey: ["promo-codes", promo.id, "recipients", search], queryFn: () => api.get<Recipient[]>(base, { search: search || undefined }) });
  const refresh = () => qc.invalidateQueries({ queryKey: ["promo-codes"] });
  const [mode, setMode] = React.useState<"add" | "replace">("add");
  const [busy, setBusy] = React.useState(false);
  const [report, setReport] = React.useState<ImportReport | null>(null);
  const file = React.useRef<HTMLInputElement>(null);

  const add = async (c: { email: string; full_name: string }) => {
    try {
      const r = await api.post<ImportReport>(base, { recipients: [{ email: c.email, name: c.full_name }] });
      toast.success(r.added ? `${c.full_name || c.email} added` : `${c.full_name || c.email} is already on the list`);
      refresh();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.summary : "Could not add the customer");
    }
  };
  const remove = async (r: Recipient) => {
    try {
      await api.delete(`${base}${r.id}/`);
      refresh();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.summary : "Could not remove the customer");
    }
  };
  const upload = async (f: File) => {
    setBusy(true);
    setReport(null);
    const form = new FormData();
    form.append("file", f);
    form.append("mode", mode);
    try {
      const r = await sendForm<ImportReport>("POST", `${base}upload/`, form);
      setReport(r);
      refresh();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.summary : "Could not read the file");
    } finally {
      setBusy(false);
      if (file.current) file.current.value = "";
    }
  };

  const rows = list.data ?? [];
  return (
    <div className="space-y-5">
      <section className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div className="space-y-2">
          <h3 className="text-sm font-medium">Add a customer</h3>
          <CustomerPicker value={null} onChange={(c) => c && add(c)} />
        </div>
        <div className="space-y-2">
          <h3 className="text-sm font-medium">Upload a list</h3>
          <p className="text-xs text-muted-foreground">Excel (.xlsx) or CSV with Email and Name columns.</p>
          <div className="flex flex-wrap gap-2">
            <Select className="w-auto" value={mode} onChange={(e) => setMode(e.target.value as "add" | "replace")} aria-label="Upload mode">
              <option value="add">Add to the list</option>
              <option value="replace">Replace the list</option>
            </Select>
            <input ref={file} type="file" accept=".xlsx,.csv" className="hidden" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
            <Button type="button" variant="outline" disabled={busy} onClick={() => file.current?.click()}>{busy ? <Loader2 className="animate-spin" /> : <Upload />} Choose file</Button>
            <Button type="button" variant="ghost" onClick={() => downloadFile(`${base}template/`, `voucher-${promo.code.toLowerCase()}-customers.csv`).catch(() => toast.error("Could not download"))}><Download /> {rows.length ? "Download list" : "Template"}</Button>
          </div>
          {report ? (
            <div className="rounded-2xl border bg-muted/40 p-3 text-sm">
              <p>{report.added} added{report.existing ? `, ${report.existing} already on the list` : ""}{report.removed ? `, ${report.removed} removed` : ""}.</p>
              {report.invalid.length ? (
                <ul className="mt-1 list-disc pl-5 text-xs text-destructive">
                  {report.invalid.slice(0, 5).map((i) => <li key={i.row}>Row {i.row}: {i.email || "empty"}: {i.reason}</li>)}
                  {report.invalid.length > 5 ? <li>and {report.invalid.length - 5} more</li> : null}
                </ul>
              ) : null}
            </div>
          ) : null}
        </div>
      </section>

      <section className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-medium">On the list{list.data && !search ? ` (${rows.length})` : ""}</h3>
          <div className="w-full sm:w-64"><SearchInput value={search} onChange={setSearch} placeholder="Email or name" /></div>
        </div>
        {list.isLoading ? <Skeleton className="h-24 rounded-2xl" /> : rows.length ? (
          <ul className="max-h-72 divide-y overflow-y-auto rounded-2xl border">
            {rows.map((r) => (
              <li key={r.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                <div className="min-w-0 flex-1"><div className="truncate">{r.name || r.email}</div>{r.name ? <div className="truncate text-xs text-muted-foreground">{r.email}</div> : null}</div>
                <Button variant="ghost" size="icon" onClick={() => remove(r)} aria-label={`Remove ${r.email}`}><Trash2 /></Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="rounded-2xl border border-dashed px-3 py-6 text-center text-sm text-muted-foreground">
            {search ? "No one matches." : promo.segment_new_customers || promo.segment_min_bookings || promo.segment_plans.length ? "No one added by name. The voucher's segments still apply." : "No one yet. Add customers or upload a list."}
          </p>
        )}
      </section>
    </div>
  );
}
