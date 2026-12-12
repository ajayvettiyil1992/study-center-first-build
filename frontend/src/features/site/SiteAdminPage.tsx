import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Copy, ExternalLink, Globe, Loader2, Plus, RefreshCw, ShieldCheck, Star, Trash2, Upload } from "lucide-react";
import * as React from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { Field, FormError } from "@/components/forms";
import { PageHeader } from "@/components/page";
import { Tabs } from "@/components/tabs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/dialog";
import { Input, Select, Textarea } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useOptions } from "@/hooks/useResource";
import { api, ApiError, sendForm } from "@/services/api";
import { canOrgWide, useAuth } from "@/stores/auth";
import { hexToHslTriplet, useSite } from "@/stores/site";
import type { Organization } from "@/types/api";
import { formatDateTime } from "@/utils/format";

interface Domain {
  id: string;
  domain: string;
  kind: "subdomain" | "custom";
  is_primary: boolean;
  is_verified: boolean;
  verified_at: string | null;
  last_checked_at: string | null;
  last_check_error: string;
  url: string;
  dns: null | {
    verification: { type: string; name: string; value: string };
    routing: { type: string; name: string; value: string; note: string };
  };
}

interface SiteSettingsDTO {
  display_name: string;
  tagline: string;
  hero_title: string;
  hero_subtitle: string;
  logo_url: string | null;
  signin_photo_url: string | null;
  primary_color: string;
  support_email: string;
  support_phone: string;
  default_timezone: string;
  default_currency: string;
  list_on_platform: boolean;
}

interface PaymentSettingsDTO {
  configured: boolean;
  mode: "test" | "live";
  key_id: string;
  has_key_secret: boolean;
  has_webhook_secret: boolean;
  is_active: boolean;
  webhook_url: string;
  webhook_events: string[];
  last_test_at: string | null;
  last_test_ok: boolean | null;
  last_test_message: string;
}

function errorText(e: unknown) {
  return e instanceof ApiError ? e.summary : "Something went wrong";
}

function CopyValue({ value }: { value: string }) {
  return (
    <span className="inline-flex max-w-full items-center gap-1">
      <code className="truncate rounded bg-muted px-1.5 py-0.5 text-xs">{value}</code>
      <button type="button" className="text-muted-foreground hover:text-foreground" aria-label="Copy" onClick={() => navigator.clipboard?.writeText(value).then(() => toast.success("Copied"))}>
        <Copy className="h-3.5 w-3.5" />
      </button>
    </span>
  );
}

// ── branding ─────────────────────────────────────────────────────────────
function BrandingTab({ orgId }: { orgId: string }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["site-settings", orgId], queryFn: () => api.get<SiteSettingsDTO>(`/organizations/${orgId}/site-settings/`) });
  const [v, setV] = React.useState<SiteSettingsDTO | null>(null);
  const [logo, setLogo] = React.useState<File | null>(null);
  const [photo, setPhoto] = React.useState<File | null>(null);
  const [err, setErr] = React.useState<string>();
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => { if (q.data) setV(q.data); }, [q.data]);
  if (!v) return <Skeleton className="h-80" />;
  const set = (k: keyof SiteSettingsDTO) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setV({ ...v, [k]: e.target.type === "checkbox" ? (e.target as HTMLInputElement).checked : e.target.value });
  const save = async (extra: Record<string, string | boolean> = {}) => {
    setBusy(true);
    setErr(undefined);
    try {
      const form = new FormData();
      const fields = { display_name: v.display_name, tagline: v.tagline, hero_title: v.hero_title, hero_subtitle: v.hero_subtitle, primary_color: v.primary_color, support_email: v.support_email, support_phone: v.support_phone, list_on_platform: String(v.list_on_platform), ...extra };
      Object.entries(fields).forEach(([k, val]) => form.append(k, String(val)));
      if (logo) form.append("logo", logo);
      if (photo) form.append("signin_photo", photo);
      await sendForm(`PATCH`, `/organizations/${orgId}/site-settings/`, form);
      setLogo(null);
      setPhoto(null);
      toast.success("Branding saved. Customers see it the next time they open the site.");
      qc.invalidateQueries({ queryKey: ["site-settings", orgId] });
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const preview = hexToHslTriplet(v.primary_color) ? v.primary_color : "#2b36ff";
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_320px]">
      <Card>
        <CardContent className="space-y-4 p-5">
          <FormError message={err} />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Name shown to customers" hint="Leave empty to use the organization name"><Input value={v.display_name} onChange={set("display_name")} /></Field>
            <Field label="Tagline"><Input value={v.tagline} onChange={set("tagline")} /></Field>
            <Field label="Home page headline" className="sm:col-span-2"><Input value={v.hero_title} onChange={set("hero_title")} placeholder="Choose your desk before you leave home" /></Field>
            <Field label="Home page text" className="sm:col-span-2"><Textarea value={v.hero_subtitle} onChange={set("hero_subtitle")} /></Field>
            <Field label="Brand colour"><div className="flex gap-2"><input type="color" value={preview} onChange={(e) => setV({ ...v, primary_color: e.target.value })} className="h-9 w-12 cursor-pointer rounded border" aria-label="Pick colour" /><Input value={v.primary_color} onChange={set("primary_color")} /></div></Field>
            <Field label="Logo" hint="PNG, JPG or SVG under 1 MB">
              <label className="flex h-9 cursor-pointer items-center gap-2 rounded-2xl border px-3 text-sm hover:bg-muted">
                <Upload className="h-4 w-4" /> {logo ? logo.name : "Choose file…"}
                <input type="file" accept="image/*" className="hidden" onChange={(e) => setLogo(e.target.files?.[0] ?? null)} />
              </label>
            </Field>
            <Field label="Sign-in photo" hint="A photo of your study hall, shown beside the sign-in form. JPG or PNG under 5 MB, landscape or tall.">
              <label className="flex h-9 cursor-pointer items-center gap-2 rounded-2xl border px-3 text-sm hover:bg-muted">
                <Upload className="h-4 w-4" /> <span className="truncate">{photo ? photo.name : v.signin_photo_url ? "Replace photo…" : "Choose file…"}</span>
                <input type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={(e) => setPhoto(e.target.files?.[0] ?? null)} />
              </label>
            </Field>
            <Field label="Support email"><Input type="email" value={v.support_email} onChange={set("support_email")} /></Field>
            <Field label="Support phone"><Input value={v.support_phone} onChange={set("support_phone")} /></Field>
          </div>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={v.list_on_platform} onChange={set("list_on_platform")} /> Also list our centers on the platform's main site</label>
          <div className="flex gap-2">
            <Button onClick={() => save()} disabled={busy}>{busy ? <Loader2 className="animate-spin" /> : null} Save branding</Button>
            {v.logo_url ? <Button variant="ghost" onClick={() => save({ remove_logo: true })} disabled={busy}>Remove logo</Button> : null}
            {v.signin_photo_url ? <Button variant="ghost" onClick={() => save({ remove_signin_photo: true })} disabled={busy}>Remove sign-in photo</Button> : null}
          </div>
        </CardContent>
      </Card>
      <Card className="h-fit overflow-hidden">
        <div className="flex items-center gap-2 border-b px-4 py-3">
          {logo ? <img src={URL.createObjectURL(logo)} alt="" className="h-7 w-7 rounded object-contain" /> : v.logo_url ? <img src={v.logo_url} alt="" className="h-7 w-7 rounded object-contain" /> : <Globe className="h-6 w-6" style={{ color: preview }} />}
          <span className="font-semibold">{v.display_name || "Your organization"}</span>
        </div>
        <div className="space-y-2 p-4">
          <div className="text-lg font-semibold leading-tight">{v.hero_title || "Choose your desk before you leave home"}</div>
          <p className="text-sm text-muted-foreground">{v.hero_subtitle || "Choose your seat on the floor plan and reserve it."}</p>
          <span className="inline-block rounded-md px-3 py-1.5 text-sm font-medium text-white" style={{ background: preview }}>See our centers</span>
        </div>
        <p className="border-t px-4 py-2 text-xs text-muted-foreground">Preview</p>
      </Card>
    </div>
  );
}

// ── domains ──────────────────────────────────────────────────────────────
function DomainsTab({ orgId }: { orgId: string }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["domains", orgId], queryFn: () => api.get<Domain[]>(`/organizations/${orgId}/domains/`) });
  const [domain, setDomain] = React.useState("");
  const [busy, setBusy] = React.useState<string | null>(null);
  const [removing, setRemoving] = React.useState<Domain | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ["domains", orgId] });
  const act = async (key: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(key);
    try {
      await fn();
      if (ok) toast.success(ok);
      refresh();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader><CardTitle className="text-base">Addresses</CardTitle><CardDescription>Customers can reach your site on any verified address. The main address is used in emails and links.</CardDescription></CardHeader>
        <CardContent className="space-y-3">
          {q.isLoading ? <Skeleton className="h-24" /> : q.data?.map((d) => (
            <div key={d.id} className="space-y-2 rounded-2xl border p-3" data-testid="domain-row">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <a href={d.url} target="_blank" rel="noreferrer" className="font-medium hover:underline">{d.domain}</a>
                  <Badge variant="secondary">{d.kind === "subdomain" ? "Platform address" : "Custom domain"}</Badge>
                  {d.is_primary ? <Badge><Star className="mr-1 h-3 w-3" />Main address</Badge> : null}
                  {d.is_verified ? <Badge variant="success"><CheckCircle2 className="mr-1 h-3 w-3" />Verified</Badge> : <Badge variant="warning">Waiting for DNS</Badge>}
                </div>
                <div className="flex gap-1">
                  {d.is_verified ? <Button size="sm" variant="ghost" asChild><a href={d.url} target="_blank" rel="noreferrer"><ExternalLink /> Open</a></Button> : null}
                  {!d.is_verified ? <Button size="sm" variant="outline" disabled={busy === d.id} onClick={() => act(d.id, () => api.post(`/domains/${d.id}/verify/`))}><RefreshCw className={busy === d.id ? "animate-spin" : ""} /> Check DNS</Button> : null}
                  {d.is_verified && !d.is_primary ? <Button size="sm" variant="outline" onClick={() => act(d.id, () => api.post(`/domains/${d.id}/make-primary/`), `${d.domain} is now the main address`)}><Star /> Make main</Button> : null}
                  {d.kind === "custom" ? <Button size="sm" variant="ghost" aria-label={`Remove ${d.domain}`} onClick={() => setRemoving(d)}><Trash2 /></Button> : null}
                </div>
              </div>
              {d.dns && !d.is_verified ? (
                <div className="space-y-2 rounded-md bg-muted/40 p-3 text-sm">
                  <p className="font-medium">Add these DNS records at your domain provider:</p>
                  <table className="w-full text-left text-xs">
                    <thead className="text-muted-foreground"><tr><th className="pb-1 pr-3">Type</th><th className="pb-1 pr-3">Name / host</th><th className="pb-1">Value</th></tr></thead>
                    <tbody>
                      <tr><td className="py-1 pr-3">{d.dns.verification.type}</td><td className="py-1 pr-3"><CopyValue value={d.dns.verification.name} /></td><td className="py-1"><CopyValue value={d.dns.verification.value} /></td></tr>
                      <tr><td className="py-1 pr-3">{d.dns.routing.type}</td><td className="py-1 pr-3"><CopyValue value={d.dns.routing.name} /></td><td className="py-1"><CopyValue value={d.dns.routing.value} /></td></tr>
                    </tbody>
                  </table>
                  <p className="text-xs text-muted-foreground">{d.dns.routing.note} After adding them, click “Check DNS”. Changes can take minutes to hours to appear.</p>
                  {d.last_check_error ? <p className="text-xs text-amber-700">Last check {formatDateTime(d.last_checked_at)}: {d.last_check_error}</p> : null}
                </div>
              ) : null}
            </div>
          ))}
          <form className="flex flex-col gap-2 sm:flex-row" onSubmit={(e) => { e.preventDefault(); act("add", () => api.post(`/organizations/${orgId}/domains/`, { domain }), "Domain added. Add the DNS records shown to verify it.").then(() => setDomain("")); }}>
            <Input value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="study.yourlibrary.com" aria-label="Custom domain" />
            <Button type="submit" disabled={!domain.trim() || busy === "add"}><Plus /> Add custom domain</Button>
          </form>
        </CardContent>
      </Card>
      <ConfirmDialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)} title={`Remove ${removing?.domain}?`} description="Customers will no longer reach your site on this address."
        pending={busy === "remove"} onConfirm={() => removing && act("remove", () => api.delete(`/domains/${removing.id}/`), "Domain removed").then(() => setRemoving(null))} />
    </div>
  );
}

// ── payments ─────────────────────────────────────────────────────────────
export function PaymentsTab({ orgId }: { orgId: string }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["payment-settings", orgId], queryFn: () => api.get<PaymentSettingsDTO>(`/organizations/${orgId}/payment-settings/`) });
  const [v, setV] = React.useState({ mode: "test", key_id: "", key_secret: "", webhook_secret: "", is_active: true });
  const [err, setErr] = React.useState<string>();
  const [busy, setBusy] = React.useState(false);
  const [removing, setRemoving] = React.useState(false);
  React.useEffect(() => { if (q.data) setV((c) => ({ ...c, mode: q.data.mode, key_id: q.data.key_id, is_active: q.data.configured ? q.data.is_active : true })); }, [q.data]);
  const d = q.data;
  const save = async () => {
    setBusy(true);
    setErr(undefined);
    try {
      await api.put(`/organizations/${orgId}/payment-settings/`, v);
      setV((c) => ({ ...c, key_secret: "", webhook_secret: "" }));
      toast.success("Payment settings saved");
      qc.invalidateQueries({ queryKey: ["payment-settings", orgId] });
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const test = async () => {
    setBusy(true);
    try {
      const r = await api.post<PaymentSettingsDTO>(`/organizations/${orgId}/payment-settings/test/`);
      if (r.last_test_ok) toast.success(r.last_test_message);
      else toast.error(r.last_test_message);
      qc.invalidateQueries({ queryKey: ["payment-settings", orgId] });
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  if (!d) return <Skeleton className="h-80" />;
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base"><ShieldCheck className="h-4 w-4" /> Razorpay account</CardTitle>
          <CardDescription>Online payments go straight to your own Razorpay account. Secrets are stored encrypted and never shown again.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <FormError message={err} />
          <div className="flex items-center gap-2 text-sm">
            Status: {d.configured ? (d.is_active ? <Badge variant="success">Connected ({d.mode})</Badge> : <Badge variant="secondary">Turned off</Badge>) : <Badge variant="warning">Not set up: customers can only pay at the desk</Badge>}
          </div>
          <Field label="Mode"><Select value={v.mode} onChange={(e) => setV({ ...v, mode: e.target.value })}><option value="test">Test mode (rzp_test_…)</option><option value="live">Live (rzp_live_…)</option></Select></Field>
          <Field label="Key id"><Input value={v.key_id} onChange={(e) => setV({ ...v, key_id: e.target.value })} placeholder="rzp_test_…" /></Field>
          <Field label="Key secret" hint={d.has_key_secret ? "Saved. Leave empty to keep it." : undefined}><Input type="password" autoComplete="new-password" value={v.key_secret} onChange={(e) => setV({ ...v, key_secret: e.target.value })} placeholder={d.has_key_secret ? "••••••••" : ""} /></Field>
          <Field label="Webhook secret" hint={d.has_webhook_secret ? "Saved. Leave empty to keep it." : "From the webhook you create in Razorpay (see right)."}><Input type="password" autoComplete="new-password" value={v.webhook_secret} onChange={(e) => setV({ ...v, webhook_secret: e.target.value })} placeholder={d.has_webhook_secret ? "••••••••" : ""} /></Field>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={v.is_active} onChange={(e) => setV({ ...v, is_active: e.target.checked })} /> Accept online payments</label>
          <div className="flex flex-wrap gap-2">
            <Button onClick={save} disabled={busy || !v.key_id}>{busy ? <Loader2 className="animate-spin" /> : null} Save</Button>
            {d.configured ? <Button variant="outline" onClick={test} disabled={busy}>Test connection</Button> : null}
            {d.configured ? <Button variant="ghost" onClick={() => setRemoving(true)}>Disconnect</Button> : null}
          </div>
          {d.last_test_at ? <p className={`text-xs ${d.last_test_ok ? "text-emerald-700" : "text-destructive"}`}>Last test {formatDateTime(d.last_test_at)}: {d.last_test_message}</p> : null}
        </CardContent>
      </Card>
      <Card className="h-fit">
        <CardHeader><CardTitle className="text-base">Webhook</CardTitle><CardDescription>In the Razorpay dashboard → Settings → Webhooks, add:</CardDescription></CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div><div className="text-muted-foreground">URL</div><CopyValue value={d.webhook_url} /></div>
          <div><div className="text-muted-foreground">Events</div><div className="flex flex-wrap gap-1">{d.webhook_events.map((e) => <Badge key={e} variant="secondary">{e}</Badge>)}</div></div>
          <p className="text-xs text-muted-foreground">The webhook lets payments complete even if a customer closes the browser during checkout. Copy the secret Razorpay shows into “Webhook secret”.</p>
        </CardContent>
      </Card>
      <ConfirmDialog open={removing} onOpenChange={setRemoving} title="Disconnect Razorpay?" description="Customers will no longer be able to pay online. Existing payments and refunds are not affected in Razorpay."
        pending={busy} onConfirm={async () => { await api.delete(`/organizations/${orgId}/payment-settings/`); setRemoving(false); qc.invalidateQueries({ queryKey: ["payment-settings", orgId] }); toast.success("Disconnected"); }} />
    </div>
  );
}

// ── defaults ─────────────────────────────────────────────────────────────
const POLICY_FIELDS: { key: string; label: string; unit: string }[] = [
  { key: "hold_minutes", label: "Checkout hold", unit: "minutes" },
  { key: "slot_minutes", label: "Start-time step", unit: "minutes" },
  { key: "min_duration_minutes", label: "Minimum booking", unit: "minutes" },
  { key: "max_advance_days", label: "Book ahead", unit: "days" },
  { key: "free_cancellation_hours", label: "Free cancellation", unit: "hours" },
  { key: "late_cancellation_refund_percent", label: "Late cancellation refund", unit: "%" },
  { key: "max_seats_per_booking", label: "Seats per booking", unit: "seats" },
  { key: "max_recurrence", label: "Repeat limit", unit: "times" },
  { key: "checkin_early_minutes", label: "Early check-in", unit: "minutes" },
];

function DefaultsTab({ orgId }: { orgId: string }) {
  const qc = useQueryClient();
  const site = useQuery({ queryKey: ["site-settings", orgId], queryFn: () => api.get<SiteSettingsDTO>(`/organizations/${orgId}/site-settings/`) });
  const policy = useQuery({ queryKey: ["org-policy", orgId], queryFn: () => api.get<{ policy: Record<string, number>; defaults: Record<string, number> }>(`/organizations/${orgId}/booking-policy/`) });
  const [tz, setTz] = React.useState("");
  const [cur, setCur] = React.useState("");
  const [draft, setDraft] = React.useState<Record<string, number>>({});
  React.useEffect(() => { if (site.data) { setTz(site.data.default_timezone); setCur(site.data.default_currency); } }, [site.data]);
  React.useEffect(() => { if (policy.data) setDraft(policy.data.policy); }, [policy.data]);
  const save = async () => {
    try {
      await api.patch(`/organizations/${orgId}/site-settings/`, { default_timezone: tz, default_currency: cur });
      await api.put(`/organizations/${orgId}/booking-policy/`, { policy: draft });
      toast.success("Defaults saved. Branches without their own settings use them.");
      qc.invalidateQueries({ queryKey: ["org-policy", orgId] });
      qc.invalidateQueries({ queryKey: ["site-settings", orgId] });
      qc.invalidateQueries({ queryKey: ["booking-policy"] });
    } catch (e) {
      toast.error(errorText(e));
    }
  };
  if (!site.data || !policy.data) return <Skeleton className="h-80" />;
  return (
    <Card className="max-w-3xl">
      <CardHeader><CardTitle className="text-base">Organization defaults</CardTitle><CardDescription>New branches, prices, plans and events start with these. Each branch can override the booking rules in Settings.</CardDescription></CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Default timezone" hint="IANA name, e.g. Asia/Kolkata"><Input value={tz} onChange={(e) => setTz(e.target.value)} /></Field>
          <Field label="Default currency"><Input value={cur} maxLength={3} onChange={(e) => setCur(e.target.value.toUpperCase())} /></Field>
        </div>
        <h3 className="pt-2 text-sm font-semibold">Booking rules for all branches</h3>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          {POLICY_FIELDS.map((f) => (
            <Field key={f.key} label={`${f.label} (${f.unit})`}><Input type="number" min={0} value={draft[f.key] ?? ""} onChange={(e) => setDraft({ ...draft, [f.key]: Math.max(0, Math.round(Number(e.target.value))) })} /></Field>
          ))}
        </div>
        <Button onClick={save}>Save defaults</Button>
      </CardContent>
    </Card>
  );
}

// ── page ─────────────────────────────────────────────────────────────────
export function SiteAdminPage() {
  const user = useAuth((s) => s.user);
  const site = useSite((s) => s.site);
  const orgs = useOptions<Organization>("organizations");
  const manageable = (orgs.data ?? []).filter((o) => canOrgWide(user, "organization.manage", o.id));
  const [orgId, setOrgId] = React.useState("");
  const [tab, setTab] = React.useState<"branding" | "domains" | "payments" | "defaults">("branding");
  const individual = (orgs.data ?? []).find((o) => o.id === orgId)?.tenant_kind === "individual";
  React.useEffect(() => {
    if (orgId) return;
    if (site?.organization) setOrgId(site.organization.id);
    else if (manageable[0]) setOrgId(manageable[0].id);
  }, [site, manageable, orgId]);
  return (
    <>
      <PageHeader title="Site & domains" description="Your organization's own booking website: its address, look, payment account and defaults." crumbs={[{ label: "Admin", to: "/admin" }, { label: "Site & domains" }]}
        actions={!site?.organization && manageable.length > 1 ? (
          <Select className="w-64" value={orgId} onChange={(e) => setOrgId(e.target.value)} aria-label="Organization">{manageable.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</Select>
        ) : null} />
      {!orgId ? (orgs.isLoading ? <Skeleton className="h-60" /> : <Card><CardContent className="p-6 text-sm text-muted-foreground">You need organization administrator access to manage a site.</CardContent></Card>) : (
        <>
          <Tabs value={tab} onChange={setTab} items={[{ value: "branding", label: "Branding" }, { value: "domains", label: "Domains" }, { value: "payments", label: "Payments" }, { value: "defaults", label: "Defaults" }]} />
          {tab === "branding" ? <BrandingTab key={orgId} orgId={orgId} /> : null}
          {tab === "domains" ? (individual ? (
            <Card><CardContent className="space-y-3 p-6 text-sm">
              <p className="font-medium">Subdomains and custom domains are for organisations.</p>
              <p className="text-muted-foreground">As a private individual your spaces are listed on the main marketplace. Register an organisation to get your own subdomain and booking site.</p>
              <Button asChild size="sm"><Link to="/account/organisation">Register an organisation</Link></Button>
            </CardContent></Card>
          ) : <DomainsTab key={orgId} orgId={orgId} />) : null}
          {tab === "payments" ? (
            <Card><CardContent className="flex flex-wrap items-center justify-between gap-3 p-6 text-sm">
              <div><p className="font-medium">Payments have moved to Payments setup</p><p className="text-muted-foreground">Choose our gateway or your own Razorpay account, and add the bank accounts you are paid into.</p></div>
              <Button asChild size="sm"><Link to="/admin/payments-setup">Open Payments setup</Link></Button>
            </CardContent></Card>
          ) : null}
          {tab === "defaults" ? <DefaultsTab key={orgId} orgId={orgId} /> : null}
        </>
      )}
    </>
  );
}
