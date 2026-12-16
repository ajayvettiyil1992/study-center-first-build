import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Eye, History, LayoutTemplate, Loader2, Rocket, RotateCcw, Save } from "lucide-react";
import * as React from "react";
import { useParams } from "react-router-dom";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input, Select, Textarea } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { EditorShell } from "@/editor/EditorShell";
import { LayoutPreview } from "@/editor/LayoutPreview";
import { useEditor } from "@/editor/store";
import type { LayoutDocument, ValidationReport } from "@/editor/types";
import { ApiError } from "@/services/api";
import { can, canOrgWide, useAuth } from "@/stores/auth";
import { formatDateTime } from "@/utils/format";
import { ARRANGEMENTS, layoutApi, useCategoriesFor, useTemplates, useZones, type Arrangement, type LayoutPayload } from "./api";

export function RoomDesignerPage() {
  const { roomId = "" } = useParams();
  const qc = useQueryClient();
  const user = useAuth((s) => s.user);
  const query = useQuery({ queryKey: ["layout", roomId], queryFn: () => layoutApi.get(roomId), refetchOnWindowFocus: false, staleTime: Infinity });
  const [payload, setPayload] = React.useState<LayoutPayload | null>(null);
  const revision = React.useRef(0);
  const categories = useCategoriesFor(payload?.room.organization, payload?.room.branch);
  const zones = useZones(roomId);
  const [highlight, setHighlight] = React.useState<Set<string>>();
  const [dialog, setDialog] = React.useState<null | "validate" | "publish" | "history" | "save-template">(null);
  // bumped on every upload so the canvas fetches the new picture
  const [planVersion, setPlanVersion] = React.useState(0);

  const adopt = React.useCallback((p: LayoutPayload, reload = true) => {
    setPayload(p);
    revision.current = p.draft.revision;
    if (reload) useEditor.getState().load(p.draft.document);
    qc.setQueryData(["layout", roomId], p);
  }, [qc, roomId]);

  React.useEffect(() => {
    if (query.data && !payload) adopt(query.data);
  }, [query.data, payload, adopt]);

  const saveDraft = React.useCallback(async (doc: LayoutDocument) => {
    try {
      const p = await layoutApi.saveDraft(roomId, doc, revision.current);
      adopt(p, false);
      qc.invalidateQueries({ queryKey: ["rooms"] });
    } catch (e) {
      if (e instanceof ApiError && e.code === "revision_conflict") {
        toast.error("Someone else changed this layout. Reload to get their version (your unsaved edits will be lost).", {
          action: { label: "Reload", onClick: async () => adopt(await layoutApi.get(roomId)) },
          duration: 15000,
        });
      }
      throw e;
    }
  }, [roomId, adopt, qc]);

  if (query.isLoading || !payload) {
    return query.error ? (
      <div className="p-10 text-center text-sm text-destructive">{query.error instanceof ApiError ? query.error.summary : "Could not load the layout."}</div>
    ) : (
      <div className="space-y-3 p-6"><Skeleton className="h-10 w-full" /><Skeleton className="h-[70vh] w-full" /></div>
    );
  }

  const room = payload.room;
  const editable = can(user, "layouts.manage", { branchId: room.branch, orgId: room.organization });
  const status = payload.published ? (
    payload.has_unpublished_changes ? <Badge variant="warning">v{payload.published.version_number} published · draft changed</Badge> : <Badge variant="success">v{payload.published.version_number} live</Badge>
  ) : (
    <Badge variant="secondary">Not published</Badge>
  );

  const ensureSaved = async () => {
    if (useEditor.getState().dirty) {
      await saveDraft(useEditor.getState().doc);
      useEditor.getState().markSaved();
    }
  };

  return (
    <>
      <EditorShell
        title={`${room.number} · ${room.name}`}
        subtitle={`${room.branch_name} · ${room.floor_name}${payload.draft.source_template ? ` · from template “${payload.draft.source_template.name}” v${payload.draft.source_template.version_number}` : ""}`}
        backTo="/admin/designer"
        categories={categories.data ?? []}
        zones={zones.data}
        onSave={saveDraft}
        saveLabel="Save draft"
        status={status}
        highlightIds={highlight}
        mode={room.category === "parking" ? "parking" : "seats"}
        plan={editable ? {
          has: !!payload.has_background,
          path: `/layouts/${roomId}/background/#${planVersion}`,
          upload: async (file) => {
            await layoutApi.uploadBackground(roomId, file);
            setPayload((p) => (p ? { ...p, has_background: true } : p));
            setPlanVersion((v) => v + 1);
          },
          remove: async () => {
            await layoutApi.removeBackground(roomId);
            setPayload((p) => (p ? { ...p, has_background: false } : p));
          },
        } : undefined}
        templatesPanel={editable ? <TemplatesPanel roomId={roomId} organizationId={room.organization} branchId={room.branch} revision={revision} onApplied={(p) => adopt(p)} /> : undefined}
        actions={
          <>
            <Button variant="ghost" size="sm" className="h-8" onClick={() => setDialog("history")}><History /> History</Button>
            <Button variant="ghost" size="sm" className="h-8" onClick={() => setDialog("save-template")}><LayoutTemplate /> Save as template</Button>
            <Button variant="outline" size="sm" className="h-8" onClick={() => setDialog("validate")}><Eye /> Preview</Button>
            {editable ? <Button size="sm" className="h-8" onClick={() => setDialog("publish")}><Rocket /> Publish</Button> : null}
          </>
        }
      />
      <ValidateDialog open={dialog === "validate"} onOpenChange={(o) => setDialog(o ? "validate" : null)} roomId={roomId}
        categoryColors={Object.fromEntries((categories.data ?? []).map((c) => [c.code, c.color]))}
        onHighlight={(ids) => { setHighlight(new Set(ids)); useEditor.getState().select(ids); setDialog(null); }} />
      <PublishDialog open={dialog === "publish"} onOpenChange={(o) => setDialog(o ? "publish" : null)} roomId={roomId} ensureSaved={ensureSaved}
        onPublished={(p) => { adopt(p, false); setHighlight(undefined); qc.invalidateQueries({ queryKey: ["rooms"] }); qc.invalidateQueries({ queryKey: ["seats"] }); }}
        onHighlight={(ids) => { setHighlight(new Set(ids)); useEditor.getState().select(ids); setDialog(null); }} />
      <HistoryDialog open={dialog === "history"} onOpenChange={(o) => setDialog(o ? "history" : null)} roomId={roomId} editable={editable}
        categoryColors={Object.fromEntries((categories.data ?? []).map((c) => [c.code, c.color]))}
        onRestore={async (n) => {
          if (useEditor.getState().dirty && !window.confirm("Discard unsaved changes and restore this version into the draft?")) return;
          adopt(await layoutApi.restore(roomId, n, revision.current));
          toast.success(`Version ${n} restored into the draft. Publish to make it live.`);
          setDialog(null);
        }} />
      <SaveAsTemplateDialog open={dialog === "save-template"} onOpenChange={(o) => setDialog(o ? "save-template" : null)} roomId={roomId}
        canOrgWide={canOrgWide(user, "templates.manage", room.organization)} hasPublished={!!payload.published} ensureSaved={ensureSaved} />
    </>
  );
}

function IssueList({ report, onHighlight }: { report: ValidationReport; onHighlight: (ids: string[]) => void }) {
  return (
    <div className="space-y-2">
      {report.errors.map((e, i) => (
        <div key={`e${i}`} className="flex items-start gap-2 rounded-2xl border border-destructive/30 bg-destructive/5 p-2 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
          <span className="flex-1">{e.message}</span>
          {e.object_ids.length ? <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => onHighlight(e.object_ids)}>Show</Button> : null}
        </div>
      ))}
      {report.warnings.map((w, i) => (
        <div key={`w${i}`} className="flex items-start gap-2 rounded-2xl border border-amber-300 bg-amber-50 p-2 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
          <span className="flex-1">{w.message}</span>
          {w.object_ids.length ? <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => onHighlight(w.object_ids)}>Show</Button> : null}
        </div>
      ))}
      {report.valid && !report.warnings.length ? (
        <div className="flex items-center gap-2 rounded-2xl border border-emerald-300 bg-emerald-50 p-2 text-sm text-emerald-800">
          <CheckCircle2 className="h-4 w-4" /> No problems found.
        </div>
      ) : null}
    </div>
  );
}

function ValidateDialog({ open, onOpenChange, roomId, categoryColors, onHighlight }: {
  open: boolean; onOpenChange: (o: boolean) => void; roomId: string; categoryColors: Record<string, string>; onHighlight: (ids: string[]) => void;
}) {
  const doc = useEditor((s) => s.doc);
  const [report, setReport] = React.useState<ValidationReport | null>(null);
  React.useEffect(() => {
    if (!open) return;
    setReport(null);
    layoutApi.validate(roomId, doc).then(setReport).catch((e) => toast.error(e instanceof ApiError ? e.summary : "Validation failed"));
  }, [open, roomId, doc]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="xl">
        <DialogHeader>
          <DialogTitle>Preview</DialogTitle>
          <DialogDescription>How the room will look once published, checked by the server against the publishing rules.</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-[1fr_280px]">
          <div className="rounded-2xl border bg-slate-50 p-2">
            <LayoutPreview doc={doc} categoryColors={categoryColors} showNumbers className="max-h-[60vh] w-full" />
          </div>
          <div className="space-y-3">
            {report ? (
              <>
                <p className="text-sm text-muted-foreground">{report.stats.seats ?? 0} seats · {report.stats.objects ?? 0} objects</p>
                <IssueList report={report} onHighlight={onHighlight} />
              </>
            ) : <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function PublishDialog({ open, onOpenChange, roomId, ensureSaved, onPublished, onHighlight }: {
  open: boolean; onOpenChange: (o: boolean) => void; roomId: string; ensureSaved: () => Promise<void>;
  onPublished: (p: LayoutPayload) => void; onHighlight: (ids: string[]) => void;
}) {
  const [notes, setNotes] = React.useState("");
  const [report, setReport] = React.useState<ValidationReport | null>(null);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => {
    if (!open) return;
    setReport(null);
    setNotes("");
    (async () => {
      try {
        await ensureSaved();
        setReport(await layoutApi.validate(roomId));
      } catch (e) {
        toast.error(e instanceof ApiError ? e.summary : "Could not prepare publishing");
        onOpenChange(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const publish = async () => {
    setBusy(true);
    try {
      const res = await layoutApi.publish(roomId, notes);
      const s = res.summary;
      toast.success(`Version ${res.version.version_number} published · ${s.created} seats added, ${s.updated} updated, ${s.removed} removed`);
      onPublished(res.layout);
      onOpenChange(false);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.summary : "Publish failed");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Publish layout</DialogTitle>
          <DialogDescription>
            Publishing creates a new version and updates the room's bookable seats to match the drawing. Seats keep their identity when moved or renumbered; seats removed from the drawing are archived.
          </DialogDescription>
        </DialogHeader>
        {report ? <IssueList report={report} onHighlight={onHighlight} /> : <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />}
        <div className="space-y-1.5">
          <Label htmlFor="publish-notes">Version notes (optional)</Label>
          <Input id="publish-notes" value={notes} maxLength={255} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Added window row" />
        </div>
        <DialogFooter>
          <Button onClick={publish} disabled={!report?.valid || busy}>{busy ? <Loader2 className="animate-spin" /> : <Rocket />} Publish {report?.stats.seats ?? ""} seats</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function HistoryDialog({ open, onOpenChange, roomId, editable, categoryColors, onRestore }: {
  open: boolean; onOpenChange: (o: boolean) => void; roomId: string; editable: boolean; categoryColors: Record<string, string>; onRestore: (n: number) => void;
}) {
  const versions = useQuery({ queryKey: ["layout-versions", roomId], queryFn: () => layoutApi.versions(roomId), enabled: open });
  const [preview, setPreview] = React.useState<number | null>(null);
  const detail = useQuery({ queryKey: ["layout-version", roomId, preview], queryFn: () => layoutApi.version(roomId, preview!), enabled: open && preview !== null });
  React.useEffect(() => {
    if (open && versions.data?.length && preview === null) setPreview(versions.data[0].version_number);
  }, [open, versions.data, preview]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="xl">
        <DialogHeader>
          <DialogTitle>Design history</DialogTitle>
          <DialogDescription>Every publish is kept as an immutable version. Restoring copies a version into the draft.</DialogDescription>
        </DialogHeader>
        {versions.data && !versions.data.length ? <p className="text-sm text-muted-foreground">Nothing published yet.</p> : null}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-[260px_1fr]">
          <ul className="max-h-[60vh] space-y-1 overflow-y-auto">
            {versions.data?.map((v) => (
              <li key={v.id}>
                <button onClick={() => setPreview(v.version_number)} className={`w-full rounded-2xl border p-2 text-left text-sm ${preview === v.version_number ? "border-primary bg-primary/5" : "hover:bg-accent"}`}>
                  <div className="flex justify-between font-medium"><span>Version {v.version_number}</span><span className="text-xs text-muted-foreground">{v.seat_count} seats</span></div>
                  <div className="text-xs text-muted-foreground">{formatDateTime(v.created_at)} · {v.created_by_email ?? "—"}</div>
                  {v.notes ? <div className="mt-1 text-xs">{v.notes}</div> : null}
                  {v.source_template ? <div className="mt-1 text-xs text-muted-foreground">Template: {v.source_template.name} v{v.source_template.version_number}</div> : null}
                </button>
              </li>
            ))}
          </ul>
          <div className="space-y-3">
            {detail.data ? <div className="rounded-2xl border bg-slate-50 p-2"><LayoutPreview doc={detail.data.document} categoryColors={categoryColors} showNumbers className="max-h-[50vh] w-full" /></div> : null}
            {detail.data && editable ? <Button variant="outline" onClick={() => onRestore(detail.data!.version_number)}><RotateCcw /> Restore version {detail.data.version_number} to draft</Button> : null}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function SaveAsTemplateDialog({ open, onOpenChange, roomId, canOrgWide: orgWide, hasPublished, ensureSaved }: {
  open: boolean; onOpenChange: (o: boolean) => void; roomId: string; canOrgWide: boolean; hasPublished: boolean; ensureSaved: () => Promise<void>;
}) {
  const qc = useQueryClient();
  const [form, setForm] = React.useState({ name: "", description: "", arrangement_type: "custom" as Arrangement, source: "draft" as "draft" | "published", branch_only: !orgWide });
  const [error, setError] = React.useState<string>();
  React.useEffect(() => { if (open) { setError(undefined); setForm((f) => ({ ...f, branch_only: !orgWide })); } }, [open, orgWide]);
  const submit = async () => {
    setError(undefined);
    try {
      if (form.source === "draft") await ensureSaved();
      const t = await layoutApi.saveAsTemplate(roomId, form);
      qc.invalidateQueries({ queryKey: ["seating-templates"] });
      toast.success(`Template “${t.name}” created`);
      onOpenChange(false);
    } catch (e) {
      setError(e instanceof ApiError ? e.summary : "Could not create the template");
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Save as seating template</DialogTitle>
          <DialogDescription>Reuse this arrangement in other rooms or events. Later changes to the template never alter rooms that already used it.</DialogDescription>
        </DialogHeader>
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        <div className="space-y-3">
          <div className="space-y-1.5"><Label htmlFor="tpl-name">Name</Label><Input id="tpl-name" value={form.name} maxLength={150} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
          <div className="space-y-1.5"><Label htmlFor="tpl-desc">Description</Label><Textarea id="tpl-desc" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5"><Label>Arrangement</Label>
              <Select value={form.arrangement_type} onChange={(e) => setForm({ ...form, arrangement_type: e.target.value as Arrangement })} aria-label="Arrangement">
                {ARRANGEMENTS.map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}
              </Select>
            </div>
            <div className="space-y-1.5"><Label>Source</Label>
              <Select value={form.source} onChange={(e) => setForm({ ...form, source: e.target.value as "draft" | "published" })} aria-label="Source">
                <option value="draft">Current draft</option>
                <option value="published" disabled={!hasPublished}>Published version</option>
              </Select>
            </div>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={form.branch_only} disabled={!orgWide} onChange={(e) => setForm({ ...form, branch_only: e.target.checked })} />
            Only for this branch{!orgWide ? " (your role allows branch templates only)" : ""}
          </label>
        </div>
        <DialogFooter><Button onClick={submit} disabled={form.name.trim().length < 2}><Save /> Create template</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function TemplatesPanel({ roomId, organizationId, branchId, revision, onApplied }: {
  roomId: string; organizationId: string; branchId: string; revision: React.MutableRefObject<number>; onApplied: (p: LayoutPayload) => void;
}) {
  const templates = useTemplates();
  const categories = useCategoriesFor(organizationId, branchId);
  const colors = Object.fromEntries((categories.data ?? []).map((c) => [c.code, c.color]));
  const usable = (templates.data ?? []).filter((t) => (!t.organization || t.organization === organizationId) && (!t.branch || t.branch === branchId));
  const [busy, setBusy] = React.useState<string | null>(null);
  const apply = async (id: string, keep: boolean) => {
    if (useEditor.getState().dirty && !window.confirm("Applying a template replaces the current draft, including unsaved changes. Continue?")) return;
    if (!useEditor.getState().dirty && useEditor.getState().doc.objects.length && !window.confirm("Replace the current draft with this template?")) return;
    setBusy(id);
    try {
      onApplied(await layoutApi.applyTemplate(roomId, { template: id, base_revision: revision.current, keep_room_size: keep }));
      toast.success("Template applied to the draft. Review and publish when ready.");
    } catch (e) {
      toast.error(e instanceof ApiError ? e.summary : "Could not apply template");
    } finally {
      setBusy(null);
    }
  };
  if (templates.isLoading) return <Skeleton className="h-40 w-full" />;
  return (
    <div className="space-y-3">
      {usable.map((t) => (
        <div key={t.id} className="rounded-md border p-2">
          {t.current ? <LayoutPreview doc={t.current.document} categoryColors={colors} className="h-24 w-full rounded bg-slate-50" /> : null}
          <div className="mt-1.5 text-xs font-medium">{t.name}</div>
          <div className="text-[11px] text-muted-foreground">{t.current?.seat_count ?? 0} seats · {t.is_system ? "Platform" : t.branch_name ?? "Organization"}</div>
          <div className="mt-1.5 flex gap-1">
            <Button size="sm" variant="outline" className="h-7 flex-1 px-2 text-[11px]" disabled={busy === t.id} onClick={() => apply(t.id, false)}>Apply</Button>
            <Button size="sm" variant="ghost" className="h-7 px-2 text-[11px]" disabled={busy === t.id} onClick={() => apply(t.id, true)} title="Apply but keep this room's size and shape">Keep shape</Button>
          </div>
        </div>
      ))}
    </div>
  );
}
