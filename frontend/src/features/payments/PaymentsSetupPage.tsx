import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Banknote, Building2, CheckCircle2, Landmark, Loader2, Plus, Search, Trash2, Wallet } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { Field, FormError } from "@/components/forms";
import { PageHeader } from "@/components/page";
import { Tabs } from "@/components/tabs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input, Select } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { PaymentsTab } from "@/features/site/SiteAdminPage";
import { useOptions } from "@/hooks/useResource";
import { api, ApiError } from "@/services/api";
import { canOrgWide, useAuth } from "@/stores/auth";
import { useSite } from "@/stores/site";
import type { Organization } from "@/types/api";
import { cn } from "@/utils/cn";

type Mode = "platform" | "own";

interface PayoutAccount {
  id: string;
  nickname: string;
  holder_name: string;
  account_masked: string;
  account_last4: string;
  account_type: "savings" | "current";
  ifsc: string;
  bank_name: string;
  branch_name: string;
  city: string;
  state: string;
  is_active: boolean;
  created_at: string;
}

interface Profile {
  organization: string;
  tenant_kind: "organization" | "individual";
  collection_mode: Mode;
  chosen: boolean;
  can_use_own_gateway: boolean;
  own_gateway_ready: boolean;
  has_active_account: boolean;
  active_account: PayoutAccount | null;
  rates: { platform: string; own: string };
}

interface IfscInfo {
  ifsc: string;
  bank: string;
  branch: string;
  address: string;
  city: string;
  state: string;
}

interface OverviewRow {
  id: string;
  name: string;
  tenant_kind: string;
  collection_mode: Mode;
  chosen: boolean;
  own_gateway_ready: boolean;
  active_account: PayoutAccount | null;
}

const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;

function errorText(e: unknown) {
  return e instanceof ApiError ? e.summary : "Something went wrong";
}

/** Rates arrive as percentages ("5.00" means 5%). */
const pct = (rate: string) => `${Number(rate)}%`;

// ── collection mode ──────────────────────────────────────────────────────
function ModeCard({ active, disabled, onClick, icon: Icon, title, text, fee, note }: {
  active: boolean; disabled?: boolean; onClick: () => void; icon: typeof Wallet; title: string; text: string; fee: string; note?: string;
}) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} aria-pressed={active}
      className={cn("flex h-full flex-col gap-2 rounded-xl border p-4 text-left transition-colors",
        active ? "border-primary bg-primary/5 ring-1 ring-primary" : "hover:border-primary/50",
        disabled && "cursor-not-allowed opacity-60 hover:border-border")}>
      <div className="flex items-center gap-2 font-medium"><Icon className="h-4 w-4 text-primary" /> {title}
        {active ? <CheckCircle2 className="ml-auto h-4 w-4 text-primary" /> : null}</div>
      <p className="text-sm text-muted-foreground">{text}</p>
      <p className="mt-auto text-xs">Platform fee: <span className="font-medium">{fee}</span> per payment</p>
      {note ? <p className="text-xs text-amber-700">{note}</p> : null}
    </button>
  );
}

function CollectionMode({ orgId, profile }: { orgId: string; profile: Profile }) {
  const qc = useQueryClient();
  const [busy, setBusy] = React.useState(false);
  const choose = async (mode: Mode) => {
    if (mode === profile.collection_mode && profile.chosen) return;
    setBusy(true);
    try {
      await api.put(`/organizations/${orgId}/payment-profile/`, { collection_mode: mode });
      toast.success(mode === "own" ? "Customers now pay into your Razorpay account" : "Customers now pay through the platform");
      qc.invalidateQueries({ queryKey: ["payment-profile", orgId] });
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const individual = profile.tenant_kind === "individual";
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">How customers pay {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}</CardTitle>
        <CardDescription>
          {profile.chosen ? "Payments already taken keep the account they were paid into, so refunds still work after you switch." : "You have not chosen yet. Until you do, your own keys are used when they are switched on, otherwise the platform's gateway."}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <ModeCard active={profile.collection_mode === "platform"} onClick={() => choose("platform")} disabled={busy}
          icon={Wallet} title="Our payment gateway" fee={pct(profile.rates.platform)}
          text="We collect the money and settle it to your active bank account below. Nothing to set up with Razorpay."
          note={!profile.has_active_account ? "Add a bank account first." : undefined} />
        <ModeCard active={profile.collection_mode === "own"} onClick={() => choose("own")} disabled={busy || !profile.can_use_own_gateway}
          icon={Building2} title="Your own Razorpay account" fee={pct(profile.rates.own)}
          text="Money goes straight into your own Razorpay account. You handle settlement with Razorpay."
          note={individual ? "Available to organisations only. Register one from your account." : !profile.own_gateway_ready ? "Save and switch on your Razorpay keys below first." : undefined} />
      </CardContent>
    </Card>
  );
}

// ── bank accounts ────────────────────────────────────────────────────────
const EMPTY = { holder_name: "", account_number: "", confirm_account_number: "", ifsc: "", account_type: "savings", nickname: "", bank_name: "", branch_name: "" };

function AddAccountDialog({ orgId, open, onOpenChange }: { orgId: string; open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const [v, setV] = React.useState(EMPTY);
  const [fields, setFields] = React.useState<Record<string, string[]>>({});
  const [err, setErr] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [bank, setBank] = React.useState<{ state: "idle" | "loading" | "ok" | "missing" | "down"; info?: IfscInfo }>({ state: "idle" });

  React.useEffect(() => { if (open) { setV(EMPTY); setFields({}); setErr(""); setBank({ state: "idle" }); } }, [open]);

  const ifsc = v.ifsc.trim().toUpperCase();
  React.useEffect(() => {
    if (!IFSC_RE.test(ifsc)) { setBank({ state: "idle" }); return; }
    let live = true;
    setBank({ state: "loading" });
    const t = setTimeout(async () => {
      try {
        const info = await api.get<IfscInfo>(`/payments/ifsc/${ifsc}/`);
        if (!live) return;
        setBank({ state: "ok", info });
        setV((cur) => ({ ...cur, bank_name: info.bank, branch_name: info.branch }));
      } catch (e) {
        if (!live) return;
        setBank({ state: e instanceof ApiError && e.status === 404 ? "missing" : "down" });
      }
    }, 350);
    return () => { live = false; clearTimeout(t); };
  }, [ifsc]);

  const save = async () => {
    setBusy(true); setErr(""); setFields({});
    try {
      await api.post(`/organizations/${orgId}/payout-accounts/`, { ...v, ifsc });
      toast.success("Bank account added");
      qc.invalidateQueries({ queryKey: ["payout-accounts", orgId] });
      qc.invalidateQueries({ queryKey: ["payment-profile", orgId] });
      onOpenChange(false);
    } catch (e) {
      if (e instanceof ApiError) { setFields(e.fields); setErr(e.summary); } else setErr("Something went wrong");
    } finally {
      setBusy(false);
    }
  };
  const set = (k: keyof typeof EMPTY) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV({ ...v, [k]: e.target.value });
  const fe = (k: string) => fields[k]?.[0];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>Add a bank account</DialogTitle>
          <DialogDescription>Payments collected through the platform are settled to the active account. The account number is stored encrypted and only the last 4 digits are shown.</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2"><FormError message={err} /></div>
          <Field label="Account holder name" error={fe("holder_name")} className="sm:col-span-2"><Input value={v.holder_name} onChange={set("holder_name")} autoComplete="off" /></Field>
          <Field label="Account number" error={fe("account_number")}><Input value={v.account_number} onChange={set("account_number")} inputMode="numeric" autoComplete="off" /></Field>
          <Field label="Confirm account number" error={fe("confirm_account_number")}><Input value={v.confirm_account_number} onChange={set("confirm_account_number")} inputMode="numeric" autoComplete="off" onPaste={(e) => e.preventDefault()} /></Field>
          <Field label="IFSC code" error={fe("ifsc")} hint="11 characters, printed on your cheque book">
            <Input value={v.ifsc} onChange={(e) => setV({ ...v, ifsc: e.target.value.toUpperCase() })} maxLength={11} placeholder="SBIN0001234" className="uppercase" />
          </Field>
          <Field label="Account type"><Select value={v.account_type} onChange={set("account_type")}><option value="savings">Savings</option><option value="current">Current</option></Select></Field>
          <div className="sm:col-span-2 rounded-lg border bg-muted/40 p-3 text-sm" data-testid="ifsc-result">
            {bank.state === "idle" ? <span className="text-muted-foreground"><Search className="mr-1 inline h-3.5 w-3.5" />Enter the IFSC to look up the bank and branch.</span> : null}
            {bank.state === "loading" ? <span className="text-muted-foreground"><Loader2 className="mr-1 inline h-3.5 w-3.5 animate-spin" />Looking up {ifsc}…</span> : null}
            {bank.state === "ok" && bank.info ? (
              <div><div className="flex items-center gap-1 font-medium"><CheckCircle2 className="h-4 w-4 text-emerald-600" /> {bank.info.bank}</div>
                <div className="text-muted-foreground">{bank.info.branch}{bank.info.city ? `, ${bank.info.city}` : ""}{bank.info.state ? `, ${bank.info.state}` : ""}</div>
                {bank.info.address ? <div className="text-xs text-muted-foreground">{bank.info.address}</div> : null}</div>
            ) : null}
            {bank.state === "missing" ? <span className="text-destructive">No bank branch has this IFSC. Check the code.</span> : null}
            {bank.state === "down" ? (
              <div className="space-y-2"><span className="text-amber-700">The IFSC lookup is not available right now. Enter the bank details yourself.</span>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <Input placeholder="Bank name" value={v.bank_name} onChange={set("bank_name")} />
                  <Input placeholder="Branch" value={v.branch_name} onChange={set("branch_name")} />
                </div></div>
            ) : null}
          </div>
          <Field label="Nickname (optional)" hint="To tell accounts apart, like “Main current account”" className="sm:col-span-2"><Input value={v.nickname} onChange={set("nickname")} maxLength={60} /></Field>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={save} disabled={busy || !v.holder_name || !v.account_number || !v.confirm_account_number || !IFSC_RE.test(ifsc) || bank.state === "missing" || bank.state === "loading"}>
            {busy ? <Loader2 className="animate-spin" /> : null} Add account
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function BankAccounts({ orgId }: { orgId: string }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["payout-accounts", orgId], queryFn: () => api.get<PayoutAccount[]>(`/organizations/${orgId}/payout-accounts/`) });
  const [adding, setAdding] = React.useState(false);
  const [removing, setRemoving] = React.useState<PayoutAccount | null>(null);
  const [busy, setBusy] = React.useState("");
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["payout-accounts", orgId] });
    qc.invalidateQueries({ queryKey: ["payment-profile", orgId] });
  };
  const activate = async (a: PayoutAccount) => {
    setBusy(a.id);
    try {
      await api.post(`/organizations/${orgId}/payout-accounts/${a.id}/activate/`);
      toast.success(`Payments will now be settled to ${a.account_masked}`);
      refresh();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy("");
    }
  };
  const accounts = q.data ?? [];
  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0">
        <div>
          <CardTitle className="flex items-center gap-2 text-base"><Landmark className="h-4 w-4" /> Bank accounts</CardTitle>
          <CardDescription>You can save several accounts. Only the active one receives settlements at a time.</CardDescription>
        </div>
        <Button size="sm" onClick={() => setAdding(true)} disabled={accounts.length >= 10}><Plus /> Add account</Button>
      </CardHeader>
      <CardContent>
        {q.isLoading ? <Skeleton className="h-24" /> : accounts.length === 0 ? (
          <div className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
            <Banknote className="mx-auto mb-2 h-6 w-6" />No bank account yet. Add one to be paid through the platform.
          </div>
        ) : (
          <ul className="divide-y" data-testid="payout-accounts">
            {accounts.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 font-medium">
                    {a.nickname || a.bank_name || "Bank account"} <span className="font-mono text-sm text-muted-foreground">{a.account_masked}</span>
                    {a.is_active ? <Badge variant="success">Active</Badge> : null}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {a.holder_name} · {a.account_type === "current" ? "Current" : "Savings"} · {a.ifsc}{a.bank_name ? ` · ${a.bank_name}` : ""}{a.branch_name ? `, ${a.branch_name}` : ""}
                  </div>
                </div>
                {!a.is_active ? <Button size="sm" variant="outline" onClick={() => activate(a)} disabled={!!busy}>{busy === a.id ? <Loader2 className="animate-spin" /> : null} Make active</Button> : null}
                <Button size="sm" variant="ghost" aria-label={`Remove ${a.account_masked}`} onClick={() => setRemoving(a)}><Trash2 className="h-4 w-4" /></Button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
      <AddAccountDialog orgId={orgId} open={adding} onOpenChange={setAdding} />
      <ConfirmDialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)} title="Remove this bank account?"
        description={removing ? `${removing.bank_name || "Account"} ${removing.account_masked} will be deleted.` : ""} pending={busy === "remove"}
        onConfirm={async () => {
          if (!removing) return;
          setBusy("remove");
          try {
            await api.delete(`/organizations/${orgId}/payout-accounts/${removing.id}/`);
            toast.success("Bank account removed");
            setRemoving(null);
            refresh();
          } catch (e) {
            toast.error(errorText(e));
          } finally {
            setBusy("");
          }
        }} />
    </Card>
  );
}

// ── one organisation ─────────────────────────────────────────────────────
function OrgSetup({ orgId }: { orgId: string }) {
  const q = useQuery({ queryKey: ["payment-profile", orgId], queryFn: () => api.get<Profile>(`/organizations/${orgId}/payment-profile/`) });
  if (!q.data) return <Skeleton className="h-80" />;
  const p = q.data;
  return (
    <div className="space-y-6">
      <CollectionMode orgId={orgId} profile={p} />
      <BankAccounts orgId={orgId} />
      {p.can_use_own_gateway ? (
        <div className="space-y-3">
          <h2 className="text-base font-semibold">Your own Razorpay account</h2>
          <PaymentsTab orgId={orgId} />
        </div>
      ) : null}
    </div>
  );
}

// ── platform overview ────────────────────────────────────────────────────
function Overview() {
  const q = useQuery({ queryKey: ["payout-overview"], queryFn: () => api.get<OverviewRow[]>("/payments/payout-overview/") });
  if (!q.data) return <Skeleton className="h-60" />;
  return (
    <Card>
      <CardContent className="overflow-x-auto p-0">
        <table className="w-full text-left text-sm">
          <thead className="border-b text-xs text-muted-foreground"><tr><th className="p-3">Organisation</th><th className="p-3">Type</th><th className="p-3">Payments go to</th><th className="p-3">Settles to</th></tr></thead>
          <tbody className="divide-y">
            {q.data.map((r) => (
              <tr key={r.id}>
                <td className="p-3 font-medium">{r.name}</td>
                <td className="p-3">{r.tenant_kind === "individual" ? "Individual" : "Organisation"}</td>
                <td className="p-3">{r.collection_mode === "own" ? <Badge variant={r.own_gateway_ready ? "secondary" : "warning"}>Own Razorpay{r.own_gateway_ready ? "" : " (not ready)"}</Badge> : <Badge>Platform</Badge>}{!r.chosen ? <span className="ml-1 text-xs text-muted-foreground">(default)</span> : null}</td>
                <td className="p-3">{r.active_account ? <span>{r.active_account.holder_name} <span className="font-mono text-muted-foreground">{r.active_account.account_masked}</span> · {r.active_account.ifsc}</span> : r.collection_mode === "platform" ? <span className="text-amber-700">No bank account</span> : <span className="text-muted-foreground">-</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}

// ── page ─────────────────────────────────────────────────────────────────
export function PaymentsSetupPage() {
  const user = useAuth((s) => s.user);
  const site = useSite((s) => s.site);
  const orgs = useOptions<Organization>("organizations");
  const manageable = (orgs.data ?? []).filter((o) => canOrgWide(user, "organization.manage", o.id));
  const [orgId, setOrgId] = React.useState("");
  const [tab, setTab] = React.useState<"setup" | "all">("setup");
  React.useEffect(() => {
    if (orgId) return;
    if (site?.organization) setOrgId(site.organization.id);
    else if (manageable[0]) setOrgId(manageable[0].id);
  }, [site, manageable, orgId]);
  return (
    <>
      <PageHeader title="Payments setup" description="Choose who collects your customers' payments and where the money is settled."
        crumbs={[{ label: "Admin", to: "/admin" }, { label: "Payments setup" }]}
        actions={!site?.organization && manageable.length > 1 && tab === "setup" ? (
          <Select className="w-64" value={orgId} onChange={(e) => setOrgId(e.target.value)} aria-label="Organization">{manageable.map((o) => <option key={o.id} value={o.id}>{o.name}{o.tenant_kind === "individual" ? " (individual)" : ""}</option>)}</Select>
        ) : null} />
      {user?.is_superuser ? <Tabs value={tab} onChange={setTab} items={[{ value: "setup", label: "Setup" }, { value: "all", label: "All organisations" }]} /> : null}
      {tab === "all" && user?.is_superuser ? <Overview /> : !orgId ? (
        orgs.isLoading ? <Skeleton className="h-60" /> : <Card><CardContent className="p-6 text-sm text-muted-foreground">You need organisation administrator access to set up payments.</CardContent></Card>
      ) : <OrgSetup key={orgId} orgId={orgId} />}
    </>
  );
}

export default PaymentsSetupPage;
