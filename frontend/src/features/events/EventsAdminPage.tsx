import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Banknote, Copy, Lock, LockOpen, Pencil, Plus, Rocket, Users, XCircle } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { CustomerPicker } from "@/components/customer-picker";
import { DataTable, SearchInput, useTableState } from "@/components/data-table";
import { Field, FormError } from "@/components/forms";
import { PageHeader, StatusBadge, Toolbar } from "@/components/page";
import { Tabs } from "@/components/tabs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input, Select, Textarea } from "@/components/ui/input";
import { OfflinePaymentDialog } from "@/features/admin-bookings/BookingsPage";
import { useList, useOptions, useSave } from "@/hooks/useResource";
import { api, ApiError } from "@/services/api";
import { can, useAuth } from "@/stores/auth";
import type { Branch, Organization, Paginated, Room } from "@/types/api";
import type { Customer, EventCategory, EventRegistration, EventTemplate, StudyEvent } from "@/types/domain";
import { formatMoney, formatRange, titleCase, zonedIso } from "@/utils/format";

const SEATING = [
  { value: "none", label: "General admission (no seat numbers)" },
  { value: "choose", label: "Attendees choose a seat" },
  { value: "auto", label: "Assign seats automatically" },
];

/** ISO instant → value for <input type="datetime-local"> in the branch timezone. */
function toLocalInput(iso: string | null | undefined, tz: string): string {
  if (!iso) return "";
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const p = Object.fromEntries(f.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}
function fromLocalInput(v: string, tz: string): string | null {
  if (!v) return null;
  const [d, t] = v.split("T");
  return zonedIso(d, t, tz);
}

function useBranchTz(roomId: string) {
  const rooms = useOptions<Room>("rooms");
  const branches = useOptions<Branch>("branches");
  const room = rooms.data?.find((r) => r.id === roomId);
  return { rooms: rooms.data ?? [], tz: branches.data?.find((b) => b.id === room?.branch)?.timezone ?? "Asia/Kolkata" };
}

function EventForm({ initial, onDone }: { initial?: StudyEvent; onDone: () => void }) {
  const qc = useQueryClient();
  const cats = useOptions<EventCategory>("event-categories");
  const [roomId, setRoomId] = React.useState(initial?.room ?? "");
  const { rooms, tz } = useBranchTz(roomId);
  const draft = !initial || initial.status === "draft";
  const [v, setV] = React.useState({
    title: initial?.title ?? "", description: initial?.description ?? "", category: initial?.category ?? "",
    starts_at: "", ends_at: "", capacity: String(initial?.capacity ?? 30), price: initial?.price ?? "0", tax_percent: initial?.tax_percent ?? "0",
    seat_selection: initial?.seat_selection ?? "none", registration_opens_at: "", registration_closes_at: "", is_public: initial?.is_public ?? true,
  });
  React.useEffect(() => {
    if (initial) setV((c) => ({ ...c, starts_at: toLocalInput(initial.starts_at, tz), ends_at: toLocalInput(initial.ends_at, tz), registration_opens_at: toLocalInput(initial.registration_opens_at, tz), registration_closes_at: toLocalInput(initial.registration_closes_at, tz) }));
  }, [initial, tz]);
  const [err, setErr] = React.useState<string>();
  const [busy, setBusy] = React.useState(false);
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setV({ ...v, [k]: e.target.type === "checkbox" ? (e.target as HTMLInputElement).checked : e.target.value });
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const data: Record<string, unknown> = {
      title: v.title, description: v.description, category: v.category || null, capacity: Number(v.capacity), price: v.price,
      tax_percent: v.tax_percent, is_public: v.is_public,
      registration_opens_at: fromLocalInput(v.registration_opens_at, tz), registration_closes_at: fromLocalInput(v.registration_closes_at, tz),
    };
    if (draft) Object.assign(data, { room: roomId, starts_at: fromLocalInput(v.starts_at, tz), ends_at: fromLocalInput(v.ends_at, tz), seat_selection: v.seat_selection });
    try {
      if (initial) await api.patch(`/events/${initial.id}/`, data);
      else await api.post("/events/", data);
      qc.invalidateQueries({ queryKey: ["events"] });
      toast.success("Event saved");
      onDone();
    } catch (x) {
      setErr(x instanceof ApiError ? x.summary : "Could not save");
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="space-y-3">
      <FormError message={err} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Title" className="sm:col-span-2"><Input value={v.title} onChange={set("title")} required /></Field>
        <Field label="Room"><Select value={roomId} onChange={(e) => setRoomId(e.target.value)} disabled={!draft}><option value="">Select…</option>{rooms.map((r) => <option key={r.id} value={r.id}>{r.branch_name} · {r.number} {r.name}{r.layout_version ? "" : " (no seat plan)"}</option>)}</Select></Field>
        <Field label="Category"><Select value={v.category} onChange={set("category")}><option value="">None</option>{cats.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
        <Field label={`Starts (${tz})`}><Input type="datetime-local" value={v.starts_at} onChange={set("starts_at")} disabled={!draft} required /></Field>
        <Field label={`Ends (${tz})`}><Input type="datetime-local" value={v.ends_at} onChange={set("ends_at")} disabled={!draft} required /></Field>
        <Field label="Capacity"><Input type="number" min={1} value={v.capacity} onChange={set("capacity")} /></Field>
        <Field label="Seating"><Select value={v.seat_selection} onChange={set("seat_selection")} disabled={!draft}>{SEATING.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}</Select></Field>
        <Field label="Price"><Input type="number" step="0.01" min="0" value={v.price} onChange={set("price")} /></Field>
        <Field label="Tax %"><Input type="number" step="0.01" min="0" value={v.tax_percent} onChange={set("tax_percent")} /></Field>
        <Field label="Registration opens" hint="Empty = as soon as published"><Input type="datetime-local" value={v.registration_opens_at} onChange={set("registration_opens_at")} /></Field>
        <Field label="Registration closes" hint="Empty = at the start"><Input type="datetime-local" value={v.registration_closes_at} onChange={set("registration_closes_at")} /></Field>
      </div>
      <Field label="Description"><Textarea value={v.description} onChange={set("description")} /></Field>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={v.is_public} onChange={set("is_public")} /> Listed on the website</label>
      {!draft ? <p className="text-xs text-muted-foreground">Time, room and seating are fixed once published. Cancel and recreate the event to change them.</p> : null}
      <DialogFooter><Button type="submit" disabled={busy}>Save</Button></DialogFooter>
    </form>
  );
}

function FromTemplateForm({ onDone }: { onDone: () => void }) {
  const qc = useQueryClient();
  const templates = useOptions<EventTemplate>("event-templates", { is_active: true });
  const [template, setTemplate] = React.useState("");
  const [roomId, setRoomId] = React.useState("");
  const { rooms, tz } = useBranchTz(roomId);
  const [start, setStart] = React.useState("");
  const [err, setErr] = React.useState<string>();
  const t = templates.data?.find((x) => x.id === template);
  const submit = async () => {
    try {
      await api.post("/events/from-template/", { template, room: roomId, starts_at: fromLocalInput(start, tz) });
      qc.invalidateQueries({ queryKey: ["events"] });
      toast.success("Draft event created from the template");
      onDone();
    } catch (x) {
      setErr(x instanceof ApiError ? x.summary : "Could not create");
    }
  };
  return (
    <div className="space-y-3">
      <FormError message={err} />
      <Field label="Template"><Select value={template} onChange={(e) => setTemplate(e.target.value)}><option value="">Select…</option>{templates.data?.map((x) => <option key={x.id} value={x.id}>{x.name} (v{x.current?.version_number})</option>)}</Select></Field>
      {t?.current ? <p className="rounded-md bg-muted p-2 text-xs">{t.current.title} · {t.current.duration_minutes} min · {t.current.capacity} places · {Number(t.current.price) ? formatMoney(t.current.price, t.current.currency) : "free"} · {titleCase(t.current.seat_selection)}{t.current.seating_template_name ? ` · seating: ${t.current.seating_template_name}` : ""}</p> : null}
      <Field label="Room"><Select value={roomId} onChange={(e) => setRoomId(e.target.value)}><option value="">Select…</option>{rooms.map((r) => <option key={r.id} value={r.id}>{r.branch_name} · {r.number} {r.name}</option>)}</Select></Field>
      <Field label={`Starts (${tz})`}><Input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
      <DialogFooter><Button disabled={!template || !roomId || !start} onClick={submit}>Create draft</Button></DialogFooter>
    </div>
  );
}

function Registrations({ event }: { event: StudyEvent }) {
  const qc = useQueryClient();
  const user = useAuth((s) => s.user);
  const q = useQuery({ queryKey: ["events", "registrations", event.id], queryFn: () => api.get<EventRegistration[]>(`/events/${event.id}/registrations/`) });
  const [customer, setCustomer] = React.useState<Customer | null>(null);
  const [paying, setPaying] = React.useState<EventRegistration | null>(null);
  const refresh = () => { qc.invalidateQueries({ queryKey: ["events"] }); };
  const add = async () => {
    try {
      await api.post(`/events/${event.id}/registrations/`, { customer: customer!.id });
      toast.success("Registered");
      setCustomer(null);
      refresh();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.summary : "Could not register");
    }
  };
  const cancel = async (r: EventRegistration) => {
    if (!window.confirm(`Cancel ${r.reference}? Paid amounts are refunded in full.`)) return;
    try {
      await api.post(`/event-registrations/${r.id}/cancel/`, { refund_percent: 100 });
      toast.success("Registration cancelled");
      refresh();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.summary : "Failed");
    }
  };
  const manage = can(user, "events.manage", { branchId: event.branch });
  return (
    <div className="space-y-3 text-sm">
      <p className="text-muted-foreground">{event.registered} of {event.capacity_effective} places taken.</p>
      <div className="max-h-80 divide-y overflow-y-auto rounded-2xl border">
        {!q.data?.length ? <p className="p-3 text-muted-foreground">No registrations yet.</p> : q.data.map((r) => (
          <div key={r.id} className="flex items-center justify-between gap-2 px-3 py-2">
            <div><div className="font-medium">{r.customer.full_name} {r.seat_number ? <Badge variant="secondary">Seat {r.seat_number}</Badge> : null}</div><div className="text-xs text-muted-foreground">{r.customer.email} · {r.reference}</div></div>
            <div className="flex items-center gap-1">
              <StatusBadge status={r.status} />
              {manage && r.status === "pending_payment" ? <Button size="icon" variant="ghost" aria-label="Record payment" onClick={() => setPaying(r)}><Banknote /></Button> : null}
              {manage && ["confirmed", "pending_payment"].includes(r.status) ? <Button size="icon" variant="ghost" aria-label="Cancel registration" onClick={() => cancel(r)}><XCircle /></Button> : null}
            </div>
          </div>
        ))}
      </div>
      {manage && event.status === "published" ? (
        <div className="space-y-2 rounded-2xl border p-3"><div className="font-medium">Register a customer</div><CustomerPicker value={customer} onChange={setCustomer} /><Button size="sm" disabled={!customer} onClick={add}>Register</Button></div>
      ) : null}
      {paying ? <OfflinePaymentDialog open onOpenChange={(o) => !o && setPaying(null)} kind="event_registration" id={paying.id} amount={paying.total} currency={paying.currency} onDone={refresh} /> : null}
    </div>
  );
}

export function EventsAdminPage() {
  const qc = useQueryClient();
  const user = useAuth((s) => s.user);
  const t = useTableState({ ordering: "starts_at" });
  const list = useList<StudyEvent>("events", t.query);
  const [editing, setEditing] = React.useState<StudyEvent | null | undefined>();
  const [fromTemplate, setFromTemplate] = React.useState(false);
  const [regs, setRegs] = React.useState<StudyEvent | null>(null);
  const act = async (e: StudyEvent, path: string, ok: string, body: object = {}) => {
    try {
      await api.post(`/events/${e.id}/${path}/`, body);
      toast.success(ok);
      qc.invalidateQueries({ queryKey: ["events"] });
    } catch (x) {
      if (x instanceof ApiError && x.code === "room_unavailable") toast.error(`${x.message}`, { duration: 10_000 });
      else toast.error(x instanceof ApiError ? x.summary : "Failed");
    }
  };
  return (
    <>
      <PageHeader title="Events" description="Publishing an event reserves its whole room for the event period." crumbs={[{ label: "Admin", to: "/admin" }, { label: "Events" }]}
        actions={can(user, "events.manage") ? <><Button variant="outline" onClick={() => setFromTemplate(true)}><Copy /> From template</Button><Button onClick={() => setEditing(null)}><Plus /> New event</Button></> : null} />
      <Toolbar>
        <SearchInput value={t.search} onChange={t.setSearch} />
        <Select className="sm:w-48" value={t.filters.status ?? ""} onChange={(e) => t.setFilter("status", e.target.value)} aria-label="Status"><option value="">Any status</option>{["draft", "published", "registration_closed", "ongoing", "completed", "cancelled"].map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}</Select>
      </Toolbar>
      <DataTable data={list.data} isLoading={list.isLoading} error={list.error} page={t.page} pageSize={t.pageSize} onPageChange={t.setPage} ordering={t.ordering} onOrderingChange={t.setOrdering}
        empty={{ title: "No events", description: "Create one from scratch or from a template." }}
        columns={[
          { key: "title", header: "Event", sortKey: "title", cell: (e) => <div><div className="font-medium">{e.title}</div><div className="text-xs text-muted-foreground">{e.reference}{e.template ? ` · ${e.template.name} v${e.template.version_number}` : ""}</div></div> },
          { key: "when", header: "When", sortKey: "starts_at", cell: (e) => <span className="whitespace-nowrap">{formatRange(e.starts_at, e.ends_at)}</span> },
          { key: "where", header: "Room", cell: (e) => <div>{e.room_label}<div className="text-xs text-muted-foreground">{e.branch_name}</div></div> },
          { key: "regs", header: "Registered", cell: (e) => <button className="text-primary hover:underline" onClick={() => setRegs(e)}>{e.registered} / {e.capacity_effective}</button> },
          { key: "price", header: "Price", cell: (e) => (Number(e.total_price) ? formatMoney(e.total_price, e.currency) : "Free") },
          { key: "status", header: "Status", cell: (e) => <StatusBadge status={e.status} /> },
        ]}
        rowActions={(e) => can(user, "events.manage", { branchId: e.branch }) ? (
          <div className="flex justify-end gap-0.5">
            {e.status === "draft" ? <Button variant="ghost" size="icon" title="Publish" aria-label={`Publish ${e.title}`} onClick={() => act(e, "publish", "Published: the room is reserved")}><Rocket /></Button> : null}
            {e.status === "published" ? <Button variant="ghost" size="icon" title="Close registration" aria-label="Close registration" onClick={() => act(e, "close-registration", "Registration closed")}><Lock /></Button> : null}
            {e.status === "registration_closed" ? <Button variant="ghost" size="icon" title="Reopen registration" aria-label="Reopen registration" onClick={() => act(e, "reopen-registration", "Registration reopened")}><LockOpen /></Button> : null}
            <Button variant="ghost" size="icon" title="Registrations" aria-label="Registrations" onClick={() => setRegs(e)}><Users /></Button>
            {!["completed", "cancelled"].includes(e.status) ? <Button variant="ghost" size="icon" title="Edit" aria-label={`Edit ${e.title}`} onClick={() => setEditing(e)}><Pencil /></Button> : null}
            {!["completed", "cancelled"].includes(e.status) ? <Button variant="ghost" size="icon" title="Cancel event" aria-label={`Cancel ${e.title}`} onClick={() => { const reason = window.prompt("Reason for cancelling (sent to attendees):"); if (reason) act(e, "cancel", "Event cancelled; attendees refunded", { reason }); }}><XCircle /></Button> : null}
          </div>
        ) : null}
      />
      <Dialog open={editing !== undefined} onOpenChange={(o) => !o && setEditing(undefined)}>
        <DialogContent size="lg"><DialogHeader><DialogTitle>{editing ? "Edit event" : "New event"}</DialogTitle><DialogDescription>Events start as drafts. Publish to open registration and reserve the room.</DialogDescription></DialogHeader>{editing !== undefined ? <EventForm initial={editing ?? undefined} onDone={() => setEditing(undefined)} /> : null}</DialogContent>
      </Dialog>
      <Dialog open={fromTemplate} onOpenChange={setFromTemplate}>
        <DialogContent><DialogHeader><DialogTitle>Event from template</DialogTitle><DialogDescription>The template version is pinned: later template changes won't alter this event.</DialogDescription></DialogHeader>{fromTemplate ? <FromTemplateForm onDone={() => setFromTemplate(false)} /> : null}</DialogContent>
      </Dialog>
      <Dialog open={!!regs} onOpenChange={(o) => !o && setRegs(null)}>
        <DialogContent size="lg"><DialogHeader><DialogTitle>Registrations · {regs?.title}</DialogTitle></DialogHeader>{regs ? <Registrations event={regs} /> : null}</DialogContent>
      </Dialog>
    </>
  );
}

// ── templates ────────────────────────────────────────────────────────────
function TemplateForm({ initial, onDone }: { initial?: EventTemplate; onDone: () => void }) {
  const qc = useQueryClient();
  const orgs = useOptions<Organization>("organizations");
  const cats = useOptions<EventCategory>("event-categories");
  const seating = useQuery({ queryKey: ["seating-templates", "options"], queryFn: () => api.get<Paginated<{ id: string; name: string; current: { id: string; version_number: number; seat_count: number } | null }>>("/seating-templates/", { page_size: 100 }) });
  const c = initial?.current;
  const [v, setV] = React.useState({
    organization: initial?.organization ?? "", name: initial?.name ?? "", description: initial?.description ?? "",
    title: c?.title ?? "", category: c?.category ?? "", duration_minutes: String(c?.duration_minutes ?? 120), capacity: String(c?.capacity ?? 30),
    price: c?.price ?? "0", tax_percent: c?.tax_percent ?? "0", seat_selection: c?.seat_selection ?? "none", seating_template_version: c?.seating_template_version ?? "",
    registration_opens_days_before: String(c?.registration_opens_days_before ?? 30), registration_closes_minutes_before: String(c?.registration_closes_minutes_before ?? 0), notes: "",
  });
  const onlyOrg = orgs.data?.length === 1 ? orgs.data[0].id : "";
  React.useEffect(() => { if (onlyOrg) setV((x) => (x.organization ? x : { ...x, organization: onlyOrg })); }, [onlyOrg]);
  const [err, setErr] = React.useState<string>();
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setV({ ...v, [k]: e.target.value });
  const version = {
    title: v.title, category: v.category || null, description: v.description, duration_minutes: Number(v.duration_minutes), capacity: Number(v.capacity),
    price: v.price, tax_percent: v.tax_percent, seat_selection: v.seat_selection, seating_template_version: v.seating_template_version || null,
    registration_opens_days_before: Number(v.registration_opens_days_before), registration_closes_minutes_before: Number(v.registration_closes_minutes_before), notes: v.notes,
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (initial) {
        await api.patch(`/event-templates/${initial.id}/`, { name: v.name, description: v.description });
        await api.post(`/event-templates/${initial.id}/versions/`, version);
        toast.success("New template version saved. Existing events keep their version.");
      } else {
        await api.post("/event-templates/", { organization: v.organization, name: v.name, description: v.description, version });
        toast.success("Template created");
      }
      qc.invalidateQueries({ queryKey: ["event-templates"] });
      onDone();
    } catch (x) {
      setErr(x instanceof ApiError ? x.summary : "Could not save");
    }
  };
  return (
    <form onSubmit={submit} className="space-y-3">
      <FormError message={err} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Template name"><Input value={v.name} onChange={set("name")} required /></Field>
        <Field label="Organization"><Select value={v.organization} onChange={set("organization")} disabled={!!initial}><option value="">Select…</option>{orgs.data?.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</Select></Field>
        <Field label="Event title"><Input value={v.title} onChange={set("title")} required /></Field>
        <Field label="Category"><Select value={v.category} onChange={set("category")}><option value="">None</option>{cats.data?.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select></Field>
        <Field label="Duration (minutes)"><Input type="number" min={15} value={v.duration_minutes} onChange={set("duration_minutes")} /></Field>
        <Field label="Capacity"><Input type="number" min={1} value={v.capacity} onChange={set("capacity")} /></Field>
        <Field label="Price"><Input type="number" step="0.01" min="0" value={v.price} onChange={set("price")} /></Field>
        <Field label="Tax %"><Input type="number" step="0.01" min="0" value={v.tax_percent} onChange={set("tax_percent")} /></Field>
        <Field label="Seating"><Select value={v.seat_selection} onChange={set("seat_selection")}>{SEATING.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}</Select></Field>
        <Field label="Seating plan" hint="Copied into each event; otherwise the room's own plan is used"><Select value={v.seating_template_version} onChange={set("seating_template_version")}><option value="">Use the room's layout</option>{seating.data?.results.filter((s) => s.current).map((s) => <option key={s.id} value={s.current!.id}>{s.name} v{s.current!.version_number} ({s.current!.seat_count} seats)</option>)}</Select></Field>
        <Field label="Registration opens (days before)"><Input type="number" min={0} value={v.registration_opens_days_before} onChange={set("registration_opens_days_before")} /></Field>
        <Field label="Registration closes (minutes before)"><Input type="number" min={0} value={v.registration_closes_minutes_before} onChange={set("registration_closes_minutes_before")} /></Field>
      </div>
      <Field label="Description"><Textarea value={v.description} onChange={set("description")} /></Field>
      {initial ? <Field label="Version note"><Input value={v.notes} onChange={set("notes")} placeholder="What changed?" /></Field> : null}
      <DialogFooter><Button type="submit">{initial ? "Save as new version" : "Create template"}</Button></DialogFooter>
    </form>
  );
}

export function EventTemplatesPage() {
  const t = useTableState({});
  const list = useList<EventTemplate>("event-templates", t.query);
  const save = useSave<EventTemplate>("event-templates");
  const [editing, setEditing] = React.useState<EventTemplate | null | undefined>();
  const [tab, setTab] = React.useState<"active" | "all">("active");
  const rows = list.data && tab === "active" ? { ...list.data, results: list.data.results.filter((x) => x.is_active) } : list.data;
  return (
    <>
      <PageHeader title="Event templates" description="Reusable, versioned event settings. Each event pins the version it was created from." crumbs={[{ label: "Admin", to: "/admin" }, { label: "Event templates" }]}
        actions={<Button onClick={() => setEditing(null)}><Plus /> New template</Button>} />
      <Tabs value={tab} onChange={setTab} items={[{ value: "active", label: "Active" }, { value: "all", label: "All" }]} />
      <DataTable data={rows} isLoading={list.isLoading} error={list.error} page={t.page} pageSize={t.pageSize} onPageChange={t.setPage}
        empty={{ title: "No templates" }}
        columns={[
          { key: "name", header: "Template", cell: (x) => <div><div className="font-medium">{x.name}</div><div className="text-xs text-muted-foreground">{x.branch_name ?? "All branches"}</div></div> },
          { key: "v", header: "Version", cell: (x) => `v${x.current?.version_number ?? "–"}` },
          { key: "what", header: "Settings", cell: (x) => x.current ? `${x.current.title} · ${x.current.duration_minutes} min · ${x.current.capacity} places · ${Number(x.current.price) ? formatMoney(x.current.price, x.current.currency) : "free"}` : "—" },
          { key: "used", header: "Used", cell: (x) => `${x.usage_count}×` },
          { key: "active", header: "", cell: (x) => <button className="text-xs text-primary hover:underline" onClick={() => save.mutate({ id: x.id, data: { is_active: !x.is_active } })}>{x.is_active ? "Deactivate" : "Activate"}</button> },
        ]}
        rowActions={(x) => <Button variant="ghost" size="icon" onClick={() => setEditing(x)} aria-label={`Edit ${x.name}`}><Pencil /></Button>}
      />
      <Dialog open={editing !== undefined} onOpenChange={(o) => !o && setEditing(undefined)}>
        <DialogContent size="lg"><DialogHeader><DialogTitle>{editing ? `Edit ${editing.name}` : "New event template"}</DialogTitle></DialogHeader>{editing !== undefined ? <TemplateForm initial={editing ?? undefined} onDone={() => setEditing(undefined)} /> : null}</DialogContent>
      </Dialog>
    </>
  );
}
