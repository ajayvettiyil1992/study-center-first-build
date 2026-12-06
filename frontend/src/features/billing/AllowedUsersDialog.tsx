import { useQuery } from "@tanstack/react-query";
import { Download, FileSpreadsheet, Loader2, Search, Trash2, Upload, UserPlus } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { Field } from "@/components/forms";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ApiError, downloadFile } from "@/services/api";
import { billingApi, type BillingSpace, type ImportResult, useInvalidateBilling } from "./api";

/**
 * The people who may see and book a space whose subscription is open to a list only. Matched on email: someone
 * can be listed before they have an account, and sees the space as soon as they sign in with that address.
 */
export function AllowedUsersDialog({ space, canManage, onOpenChange }: { space: BillingSpace | null; canManage: boolean; onOpenChange: (open: boolean) => void }) {
  const plan = space?.plan ?? "";
  const [search, setSearch] = React.useState("");
  const list = useQuery({ queryKey: ["billing", "allowed", plan, search], queryFn: () => billingApi.allowed(plan, search), enabled: !!plan });
  const invalidate = useInvalidateBilling();
  const [email, setEmail] = React.useState("");
  const [name, setName] = React.useState("");
  const [adding, setAdding] = React.useState(false);
  const [addError, setAddError] = React.useState("");
  const [mode, setMode] = React.useState<"add" | "replace">("add");
  const [uploading, setUploading] = React.useState(false);
  const [result, setResult] = React.useState<ImportResult | null>(null);
  const fileRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => { setResult(null); setSearch(""); setAddError(""); }, [plan]);

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    setAdding(true);
    setAddError("");
    try {
      await billingApi.addAllowed(plan, { email: email.trim(), name: name.trim() });
      setEmail("");
      setName("");
      invalidate();
    } catch (err) {
      setAddError(err instanceof ApiError ? err.fields.email?.[0] ?? err.summary : "Could not add this person");
    } finally {
      setAdding(false);
    }
  };

  const upload = async (file: File) => {
    if (mode === "replace" && !window.confirm("Replace the whole list with this file? People not in the file lose access.")) return;
    setUploading(true);
    try {
      const r = await billingApi.upload(plan, file, mode);
      setResult(r);
      invalidate();
      toast.success(`${r.added} added${r.removed ? `, ${r.removed} removed` : ""}`);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.summary : "The file could not be uploaded");
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const remove = async (id: string, who: string) => {
    if (!window.confirm(`Remove ${who} from the list? They will no longer see this space.`)) return;
    await billingApi.removeAllowed(plan, id);
    invalidate();
  };

  const title = space ? (space.room_name ? `${space.room_name}, ${space.branch_name}` : space.branch_name) : "";
  return (
    <Dialog open={!!space} onOpenChange={onOpenChange}>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>Who can book {title}</DialogTitle>
          <DialogDescription>Only people on this list see this {space?.kind === "parking" ? "parking area" : "branch"} and can book it. Everyone else will not find it.</DialogDescription>
        </DialogHeader>

        {canManage ? (
          <div className="space-y-4">
            <form onSubmit={add} className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
              <Field label="Email" htmlFor="au-email" error={addError || undefined}>
                <Input id="au-email" type="email" required value={email} onChange={(e) => { setEmail(e.target.value); setAddError(""); }} placeholder="name@company.com" />
              </Field>
              <Field label="Name" htmlFor="au-name"><Input id="au-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Optional" /></Field>
              <Button type="submit" disabled={adding || !email.trim()}>{adding ? <Loader2 className="animate-spin" /> : <UserPlus />} Add</Button>
            </form>

            <div className="rounded-xl border bg-muted/30 p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <FileSpreadsheet className="h-5 w-5 text-muted-foreground" />
                  <div>
                    <p className="text-sm font-medium">Upload from Excel</p>
                    <p className="text-xs text-muted-foreground">An .xlsx or .csv file with an Email column, and a Name column if you have one</p>
                  </div>
                </div>
                <Button variant="ghost" size="sm" onClick={() => downloadFile(`/billing/plans/${plan}/template/`, "allowed-users.csv")}><Download /> {list.data?.length ? "Download list" : "Download template"}</Button>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <div className="flex gap-1 rounded-full bg-muted p-1 text-xs font-medium" role="radiogroup" aria-label="Upload mode">
                  {(["add", "replace"] as const).map((m) => (
                    <button key={m} type="button" role="radio" aria-checked={mode === m} onClick={() => setMode(m)}
                      className={`rounded-full px-3 py-1.5 ${mode === m ? "bg-card text-foreground shadow-tier1" : "text-muted-foreground"}`}>
                      {m === "add" ? "Add to the list" : "Replace the list"}
                    </button>
                  ))}
                </div>
                <input ref={fileRef} type="file" accept=".xlsx,.csv" className="hidden" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} aria-label="Spreadsheet file" />
                <Button variant="outline" size="sm" disabled={uploading} onClick={() => fileRef.current?.click()}>
                  {uploading ? <Loader2 className="animate-spin" /> : <Upload />} Choose file
                </Button>
              </div>
              {result ? (
                <div className="mt-3 space-y-1 text-sm" role="status">
                  <p>{result.added} added · {result.existing} already listed{result.removed ? ` · ${result.removed} removed` : ""} · {result.total} on the list now</p>
                  {result.invalid.length ? (
                    <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                      <p className="font-medium">{result.invalid.length} row{result.invalid.length === 1 ? "" : "s"} skipped</p>
                      <ul className="mt-1 space-y-0.5">{result.invalid.slice(0, 8).map((r) => <li key={r.row}>Row {r.row}: {r.email || "no email"} ({r.reason.toLowerCase()})</li>)}</ul>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        ) : null}

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm font-medium">{list.data ? `${list.data.length} ${list.data.length === 1 ? "person" : "people"}` : "People"}</p>
            <div className="relative w-56">
              <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
              <Input className="pl-9" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search" aria-label="Search the list" />
            </div>
          </div>
          <div className="max-h-72 overflow-y-auto rounded-xl border">
            {list.isLoading ? <p className="p-4 text-sm text-muted-foreground">Loading…</p> : !list.data?.length ? (
              <p className="p-4 text-sm text-muted-foreground">{search ? "No one matches." : "No one yet. Add people above or upload a spreadsheet."}</p>
            ) : list.data.map((u) => (
              <div key={u.id} className="flex items-center justify-between gap-3 border-b px-4 py-2 text-sm last:border-0">
                <div className="min-w-0"><div className="truncate font-medium">{u.name || u.email}</div>{u.name ? <div className="truncate text-xs text-muted-foreground">{u.email}</div> : null}</div>
                {canManage ? <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => remove(u.id, u.name || u.email)} aria-label={`Remove ${u.email}`}><Trash2 /></Button> : null}
              </div>
            ))}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
