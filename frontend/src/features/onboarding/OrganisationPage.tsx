import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Building2, CheckCircle2, Clock, Globe, Loader2, Store, UserRound, Users, XCircle } from "lucide-react";
import * as React from "react";
import { Link, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { Field, FormError } from "@/components/forms";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input, Select, Textarea } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { AccountHeading } from "@/layouts/AccountLayout";
import { api, ApiError } from "@/services/api";
import { useAuth } from "@/stores/auth";
import { cn } from "@/utils/cn";
import { formatDateTime } from "@/utils/format";
import { ACCOUNT_TYPE_LABEL, type OrgRequest, useMyOnboarding } from "./api";

const BUSINESS = [
  { value: "study_center", label: "Study center" },
  { value: "parking", label: "Parking" },
  { value: "event_venue", label: "Function hall / events" },
  { value: "other", label: "Other" },
];

const errorText = (e: unknown) => (e instanceof ApiError ? e.summary : "Something went wrong");

function useRefresh() {
  const qc = useQueryClient();
  const reloadMe = useAuth((s) => s.reloadMe);
  return async () => {
    await qc.invalidateQueries({ queryKey: ["onboarding"] });
    await reloadMe();
  };
}

/** A live "is this address free?" check for the subdomain field. */
function useSubdomainCheck(label: string) {
  const [debounced, setDebounced] = React.useState(label);
  React.useEffect(() => {
    const t = setTimeout(() => setDebounced(label), 350);
    return () => clearTimeout(t);
  }, [label]);
  return useQuery({
    queryKey: ["onboarding", "subdomain", debounced],
    queryFn: () => api.get<{ available: boolean; reason: string | null; domain: string }>("/onboarding/subdomain-check/", { label: debounced }),
    enabled: debounced.length >= 3,
    staleTime: 10_000,
  });
}

function RegisterForm({ domain, onDone }: { domain: string; onDone: () => void }) {
  const user = useAuth((s) => s.user);
  const [v, setV] = React.useState({ name: "", legal_name: "", tax_id: "", business_type: "study_center", subdomain: "", email: user?.email ?? "", phone: user?.phone ?? "", message: "" });
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setV((c) => ({ ...c, [k]: k === "subdomain" ? e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "") : e.target.value }));
  const check = useSubdomainCheck(v.subdomain);
  const [err, setErr] = React.useState<string>();
  const [busy, setBusy] = React.useState(false);
  // suggest an address from the name until the person types their own
  const [touched, setTouched] = React.useState(false);
  React.useEffect(() => {
    if (!touched) setV((c) => ({ ...c, subdomain: c.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) }));
  }, [v.name, touched]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(undefined);
    try {
      await api.post("/onboarding/requests/", { kind: "create", ...v });
      toast.success("Request sent. You'll be notified when it's reviewed.");
      onDone();
    } catch (x) {
      setErr(errorText(x));
    } finally {
      setBusy(false);
    }
  };
  const status = v.subdomain.length < 3 ? null : check.isFetching ? "checking" : check.data?.available ? "free" : check.data ? "taken" : null;
  return (
    <form onSubmit={submit} className="space-y-4" data-testid="register-org-form">
      <FormError message={err} />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Organisation name"><Input value={v.name} onChange={set("name")} placeholder="Bright Minds Study Hub" required /></Field>
        <Field label="Business type"><Select value={v.business_type} onChange={set("business_type")}>{BUSINESS.map((b) => <option key={b.value} value={b.value}>{b.label}</option>)}</Select></Field>
        <Field label="Legal name" hint="As registered, if different"><Input value={v.legal_name} onChange={set("legal_name")} /></Field>
        <Field label="GSTIN" hint="Optional"><Input value={v.tax_id} onChange={set("tax_id")} maxLength={32} /></Field>
        <Field label="Contact email"><Input type="email" value={v.email} onChange={set("email")} required /></Field>
        <Field label="Contact phone"><Input value={v.phone} onChange={set("phone")} maxLength={20} /></Field>
      </div>
      <Field label="Your web address" hint="Your organisation's own booking site will live here">
        <div className="flex items-center gap-2">
          <Input value={v.subdomain} onChange={(e) => { setTouched(true); set("subdomain")(e); }} placeholder="bright-minds" required aria-label="Subdomain" className="sm:max-w-xs" />
          <span className="whitespace-nowrap text-sm text-muted-foreground">.{domain}</span>
        </div>
        <p className={cn("mt-1.5 text-xs", status === "free" ? "text-emerald-700" : status === "taken" ? "text-destructive" : "text-muted-foreground")} data-testid="subdomain-status">
          {status === "checking" ? "Checking…" : status === "free" ? `${check.data?.domain} is available` : status === "taken" ? check.data?.reason : "3–40 letters, digits or hyphens"}
        </p>
      </Field>
      <Field label="Anything the reviewer should know?" hint="Optional"><Textarea value={v.message} onChange={set("message")} rows={3} maxLength={1000} /></Field>
      <div className="flex justify-end"><Button type="submit" disabled={busy || status === "taken"}>{busy ? <Loader2 className="animate-spin" /> : null} Send request</Button></div>
    </form>
  );
}

function JoinForm({ onDone }: { onDone: () => void }) {
  const [search, setSearch] = React.useState("");
  const orgs = useQuery({ queryKey: ["onboarding", "orgs", search], queryFn: () => api.get<{ id: string; name: string }[]>("/onboarding/organizations/", search ? { search } : {}) });
  const [target, setTarget] = React.useState("");
  const [message, setMessage] = React.useState("");
  const [err, setErr] = React.useState<string>();
  const [busy, setBusy] = React.useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(undefined);
    try {
      await api.post("/onboarding/requests/", { kind: "join", target_organization: target, message });
      toast.success("Request sent. You'll be notified when it's reviewed.");
      onDone();
    } catch (x) {
      setErr(errorText(x));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="space-y-4" data-testid="join-org-form">
      <FormError message={err} />
      <Field label="Find the organisation"><Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name" /></Field>
      <Field label="Organisation">
        <Select value={target} onChange={(e) => setTarget(e.target.value)} required aria-label="Organisation to join">
          <option value="">{orgs.isLoading ? "Loading…" : orgs.data?.length ? "Choose…" : "No organisations found"}</option>
          {orgs.data?.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </Select>
      </Field>
      <Field label="Your role there" hint="e.g. I manage the front desk at their Kakkanad branch"><Textarea value={message} onChange={(e) => setMessage(e.target.value)} rows={3} maxLength={1000} /></Field>
      <div className="flex justify-end"><Button type="submit" disabled={busy || !target}>{busy ? <Loader2 className="animate-spin" /> : null} Send request</Button></div>
    </form>
  );
}

const STATUS_ICON = { pending: Clock, approved: CheckCircle2, rejected: XCircle, cancelled: XCircle };
const STATUS_TONE = { pending: "bg-amber-50 text-amber-800 border-amber-200", approved: "bg-emerald-50 text-emerald-800 border-emerald-200", rejected: "bg-rose-50 text-rose-800 border-rose-200", cancelled: "bg-muted text-muted-foreground" };

function RequestCard({ r, onChanged }: { r: OrgRequest; onChanged: () => void }) {
  const Icon = STATUS_ICON[r.status];
  const [busy, setBusy] = React.useState(false);
  const cancel = async () => {
    setBusy(true);
    try {
      await api.post(`/onboarding/requests/${r.id}/cancel/`);
      toast.success("Request withdrawn");
      onChanged();
    } catch (x) {
      toast.error(errorText(x));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={cn("rounded-2xl border p-4 text-sm", STATUS_TONE[r.status])} data-testid="org-request">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-2 font-medium"><Icon className="h-4 w-4" /> {r.status_label}: {r.kind === "create" ? `register ${r.name}` : `join ${r.target_organization_name}`}</span>
        <span className="text-xs opacity-80">{formatDateTime(r.created_at)}</span>
      </div>
      {r.kind === "create" && r.domain ? <p className="mt-1 flex items-center gap-1.5 opacity-90"><Globe className="h-3.5 w-3.5" /> {r.domain}</p> : null}
      {r.status === "pending" ? <p className="mt-2 opacity-90">A platform administrator will review it. You'll get a notification and an email with the decision.</p> : null}
      {r.status === "rejected" && r.decision_note ? <p className="mt-2"><span className="font-medium">Reason:</span> {r.decision_note}</p> : null}
      {r.status === "approved" ? <p className="mt-2">You're now part of <span className="font-medium">{r.organization_name}</span>{r.granted_role_name ? ` as ${r.granted_role_name}` : ""}. {r.decision_note}</p> : null}
      <div className="mt-3 flex gap-2">
        {r.status === "pending" ? <Button size="sm" variant="outline" className="bg-card" onClick={cancel} disabled={busy}>Withdraw request</Button> : null}
        {r.status === "approved" ? <Button size="sm" asChild><Link to="/admin">Open the admin dashboard <ArrowRight /></Link></Button> : null}
      </div>
    </div>
  );
}

/** Account → Organisation: the account type, listing spaces as an individual, and organisation requests. */
export function OrganisationPage() {
  const q = useMyOnboarding();
  const refresh = useRefresh();
  const navigate = useNavigate();
  const [mode, setMode] = React.useState<"register" | "join" | null>(null);
  const [starting, setStarting] = React.useState(false);
  const d = q.data;
  const pending = d?.requests.find((r) => r.status === "pending");

  const startIndividual = async () => {
    setStarting(true);
    try {
      await api.post("/onboarding/individual-workspace/");
      await refresh();
      toast.success("Your workspace is ready. Add your first space.");
      navigate("/admin");
    } catch (x) {
      toast.error(errorText(x));
    } finally {
      setStarting(false);
    }
  };

  if (q.isLoading || !d) return <div className="space-y-4"><Skeleton className="h-10 w-64" /><Skeleton className="h-48 rounded-3xl" /></div>;
  const done = () => { setMode(null); void refresh(); };

  return (
    <div className="space-y-6">
      <AccountHeading title="Organisation" description="Book as an individual, list your own spaces, or work as part of an organisation." />

      <Card>
        <CardContent className="flex flex-wrap items-center gap-4 p-6">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">{d.account_type === "organization" ? <Building2 /> : <UserRound />}</span>
          <div className="min-w-0 flex-1">
            <p className="text-sm text-muted-foreground">Your account</p>
            <p className="text-xl font-medium" data-testid="account-type">{ACCOUNT_TYPE_LABEL[d.account_type]}</p>
            {d.organizations.length ? <p className="text-sm text-muted-foreground">Member of {d.organizations.map((o) => o.name).join(", ")}</p> : null}
          </div>
          {d.account_type === "individual" ? <Badge variant="secondary">No own web address</Badge> : d.account_type === "organization" ? <Badge variant="success">Own web address</Badge> : null}
        </CardContent>
      </Card>

      {!d.platform_account ? (
        <p className="rounded-2xl border bg-card p-5 text-sm text-muted-foreground">This account belongs to one venue's own site. To list spaces or register an organisation, sign up on the main platform.</p>
      ) : d.account_type === "platform_admin" ? (
        <p className="rounded-2xl border bg-card p-5 text-sm text-muted-foreground">Platform administrators review requests in <Link className="font-medium text-primary hover:underline" to="/admin/organisation-requests">Organisation requests</Link>.</p>
      ) : (
        <>
          {d.requests.length ? (
            <section className="space-y-3">
              <h2 className="font-semibold">Your requests</h2>
              {d.requests.slice(0, 5).map((r) => <RequestCard key={r.id} r={r} onChanged={() => void refresh()} />)}
            </section>
          ) : null}

          {!pending ? (
            <section className="grid gap-4 md:grid-cols-3">
              <OptionCard icon={Store} title="List your spaces as an individual" text="Rent out your own seats, rooms or parking on the platform marketplace. No approval needed; payments go through the platform."
                active={false}
                action={d.individual_workspace
                  ? <Button variant="outline" asChild><Link to="/admin">Manage my spaces <ArrowRight /></Link></Button>
                  : <Button variant="outline" onClick={startIndividual} disabled={starting}>{starting ? <Loader2 className="animate-spin" /> : null} Start listing</Button>} />
              <OptionCard icon={Building2} title="Register as an organisation" text="Get your own booking site on your own web address, your own payment gateway if you want, and a team. Reviewed by the platform."
                active={mode === "register"} action={<Button onClick={() => setMode(mode === "register" ? null : "register")} data-testid="start-register">Register organisation</Button>} />
              <OptionCard icon={Users} title="Join an organisation" text="Work at a venue that already uses the platform? Ask to join its team. The platform approves it and grants your role."
                active={mode === "join"} action={<Button variant="outline" onClick={() => setMode(mode === "join" ? null : "join")} data-testid="start-join">Request to join</Button>} />
            </section>
          ) : null}

          {mode === "register" && !pending ? <Card><CardContent className="p-6"><h2 className="mb-4 font-semibold">Register your organisation</h2><RegisterForm domain={d.platform_domain} onDone={done} /></CardContent></Card> : null}
          {mode === "join" && !pending ? <Card><CardContent className="p-6"><h2 className="mb-4 font-semibold">Join an organisation</h2><JoinForm onDone={done} /></CardContent></Card> : null}
          {d.individual_workspace && !pending ? <p className="text-xs text-muted-foreground">If you register an organisation, the spaces you list as an individual move into it once it's approved.</p> : null}
        </>
      )}
    </div>
  );
}

function OptionCard({ icon: Icon, title, text, action, active }: { icon: typeof Store; title: string; text: string; action: React.ReactNode; active: boolean }) {
  return (
    <div className={cn("lift flex flex-col rounded-3xl border bg-card p-5 shadow-tier1", active && "border-primary ring-2 ring-primary/15")}>
      <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary"><Icon className="h-5 w-5" /></span>
      <h3 className="mt-3 font-semibold">{title}</h3>
      <p className="mt-1 flex-1 text-sm text-muted-foreground">{text}</p>
      <div className="mt-4">{action}</div>
    </div>
  );
}

export default OrganisationPage;
