import { Copy, Pencil } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { DataTable, SearchInput, useTableState } from "@/components/data-table";
import { Field, FormError } from "@/components/forms";
import { PageHeader, StatusBadge, Toolbar } from "@/components/page";
import { Tabs } from "@/components/tabs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input, Select, Textarea } from "@/components/ui/input";
import { useList, useOptions, useSave } from "@/hooks/useResource";
import { ApiError } from "@/services/api";
import type { Organization } from "@/types/api";
import type { NotificationTemplate } from "@/types/domain";
import { formatDateTime, titleCase } from "@/utils/format";

interface LogRow {
  id: string;
  user_email: string;
  code: string;
  channel: string;
  title: string;
  status: string;
  attempts: number;
  sent_at: string | null;
  created_at: string;
  logs: { attempt: number; status: string; provider: string; error: string; at: string }[];
}

const VARIABLES = "Variables: {{ user.full_name }}, {{ reference }}, {{ branch }}, {{ seats }}, {{ start }}, {{ end }}, {{ total }}, {{ plan }}, {{ event }}, {{ seat }}, {{ refund_percent }}…";

function TemplateForm({ source, onDone }: { source: NotificationTemplate; onDone: () => void }) {
  const orgs = useOptions<Organization>("organizations");
  const save = useSave<NotificationTemplate>("notification-templates");
  const override = source.is_system;
  const [v, setV] = React.useState({ organization: source.organization ?? "", subject: source.subject, body: source.body, is_active: source.is_active });
  const onlyOrg = orgs.data?.length === 1 ? orgs.data[0].id : "";
  React.useEffect(() => { if (onlyOrg && override) setV((c) => (c.organization ? c : { ...c, organization: onlyOrg })); }, [onlyOrg, override]);
  const [err, setErr] = React.useState<string>();
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (override) await save.mutateAsync({ data: { organization: v.organization, code: source.code, channel: source.channel, subject: v.subject, body: v.body, is_active: v.is_active } });
      else await save.mutateAsync({ id: source.id, data: { subject: v.subject, body: v.body, is_active: v.is_active } });
      toast.success("Template saved");
      onDone();
    } catch (x) {
      setErr(x instanceof ApiError ? x.summary : "Could not save");
    }
  };
  return (
    <form onSubmit={submit} className="space-y-3">
      <FormError message={err} />
      {override ? <Field label="Organization"><Select value={v.organization} onChange={(e) => setV({ ...v, organization: e.target.value })}><option value="">Select…</option>{orgs.data?.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</Select></Field> : null}
      <Field label="Subject / title"><Input value={v.subject} onChange={(e) => setV({ ...v, subject: e.target.value })} /></Field>
      <Field label="Body" hint={VARIABLES}><Textarea rows={8} value={v.body} onChange={(e) => setV({ ...v, body: e.target.value })} className="font-mono text-xs" /></Field>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={v.is_active} onChange={(e) => setV({ ...v, is_active: e.target.checked })} /> Active</label>
      <DialogFooter><Button type="submit">{override ? "Create organization version" : "Save"}</Button></DialogFooter>
    </form>
  );
}

export function NotificationsAdminPage() {
  const [tab, setTab] = React.useState<"templates" | "log">("templates");
  const tt = useTableState({});
  const lt = useTableState({});
  const templates = useList<NotificationTemplate>("notification-templates", { ...tt.query, page_size: 100 }, tab === "templates");
  const logs = useList<LogRow>("notification-logs", lt.query, tab === "log");
  const [editing, setEditing] = React.useState<NotificationTemplate | null>(null);
  const [viewing, setViewing] = React.useState<LogRow | null>(null);
  return (
    <>
      <PageHeader title="Notifications" description="Emails and in-app messages sent after bookings, payments, memberships and events. WhatsApp delivery needs a provider to be configured." crumbs={[{ label: "Admin", to: "/admin" }, { label: "Notifications" }]} />
      <Tabs value={tab} onChange={setTab} items={[{ value: "templates", label: "Templates" }, { value: "log", label: "Delivery log" }]} />
      {tab === "templates" ? (
        <>
          <Toolbar><SearchInput value={tt.search} onChange={tt.setSearch} /></Toolbar>
          <DataTable data={templates.data} isLoading={templates.isLoading} error={templates.error} page={1} pageSize={100} onPageChange={() => undefined}
            empty={{ title: "No templates" }}
            columns={[
              { key: "code", header: "Message", cell: (t) => <div><div className="font-medium">{titleCase(t.code)}</div><div className="text-xs text-muted-foreground">{t.subject}</div></div> },
              { key: "channel", header: "Channel", cell: (t) => <Badge variant="secondary">{titleCase(t.channel)}</Badge> },
              { key: "owner", header: "Owner", cell: (t) => (t.is_system ? "Platform default" : "Your organization") },
              { key: "active", header: "", cell: (t) => (t.is_active ? <Badge variant="success">Active</Badge> : <Badge variant="secondary">Off</Badge>) },
            ]}
            rowActions={(t) => <Button variant="ghost" size="icon" onClick={() => setEditing(t)} title={t.is_system ? "Customise for your organization" : "Edit"} aria-label={`Edit ${t.code} ${t.channel}`}>{t.is_system ? <Copy /> : <Pencil />}</Button>}
          />
        </>
      ) : (
        <>
          <Toolbar>
            <Select className="sm:w-40" value={lt.filters.status ?? ""} onChange={(e) => lt.setFilter("status", e.target.value)} aria-label="Status"><option value="">Any status</option>{["queued", "sent", "failed", "skipped"].map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}</Select>
            <Select className="sm:w-40" value={lt.filters.channel ?? ""} onChange={(e) => lt.setFilter("channel", e.target.value)} aria-label="Channel"><option value="">Any channel</option><option value="email">Email</option><option value="whatsapp">WhatsApp</option></Select>
          </Toolbar>
          <DataTable data={logs.data} isLoading={logs.isLoading} error={logs.error} page={lt.page} pageSize={lt.pageSize} onPageChange={lt.setPage}
            empty={{ title: "Nothing sent yet" }}
            columns={[
              { key: "to", header: "To", cell: (l) => l.user_email },
              { key: "msg", header: "Message", cell: (l) => <button className="text-left text-primary hover:underline" onClick={() => setViewing(l)}>{l.title}</button> },
              { key: "channel", header: "Channel", cell: (l) => titleCase(l.channel) },
              { key: "when", header: "Created", cell: (l) => formatDateTime(l.created_at) },
              { key: "status", header: "Status", cell: (l) => <div className="flex items-center gap-1"><StatusBadge status={l.status} />{l.attempts > 1 ? <span className="text-xs text-muted-foreground">×{l.attempts}</span> : null}</div> },
            ]}
          />
        </>
      )}
      <Dialog open={!!editing} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent size="lg">
          <DialogHeader><DialogTitle>{editing ? `${titleCase(editing.code)} · ${titleCase(editing.channel)}` : ""}</DialogTitle><DialogDescription>{editing?.is_system ? "Platform defaults are read-only. Saving creates your organization's own version, which is used instead." : "Uses Django template syntax."}</DialogDescription></DialogHeader>
          {editing ? <TemplateForm source={editing} onDone={() => setEditing(null)} /> : null}
        </DialogContent>
      </Dialog>
      <Dialog open={!!viewing} onOpenChange={(o) => !o && setViewing(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>{viewing?.title}</DialogTitle></DialogHeader>
          <ul className="space-y-1 text-sm">{viewing?.logs.map((x) => <li key={x.attempt}>#{x.attempt} · {formatDateTime(x.at)} · {x.provider} · <StatusBadge status={x.status} /> {x.error ? <span className="text-destructive">{x.error}</span> : null}</li>)}</ul>
        </DialogContent>
      </Dialog>
    </>
  );
}
