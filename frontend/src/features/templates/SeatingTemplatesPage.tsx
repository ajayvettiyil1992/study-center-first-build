import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, History, Lock, MoreHorizontal, PenTool, Pencil, Plus, Trash2 } from "lucide-react";
import * as React from "react";
import { Link, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { EmptyState, SearchInput } from "@/components/data-table";
import { PageHeader, Toolbar } from "@/components/page";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input, Select, Textarea } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { LayoutPreview } from "@/editor/LayoutPreview";
import { emptyDocument } from "@/editor/types";
import { useOptions } from "@/hooks/useResource";
import { api, ApiError } from "@/services/api";
import { can, canOrgWide, useAuth } from "@/stores/auth";
import type { Branch, Organization, Paginated, SeatCategory } from "@/types/api";
import { formatDateTime } from "@/utils/format";
import { ARRANGEMENTS, useTemplates, type Arrangement, type SeatingTemplate, type TemplateVersion } from "../designer/api";

function useColors() {
  const q = useQuery({
    queryKey: ["seat-categories", "colors"],
    queryFn: () => api.get<Paginated<SeatCategory>>("/seat-categories/", { page_size: 100 }),
    staleTime: 60_000,
  });
  return React.useMemo(() => Object.fromEntries((q.data?.results ?? []).map((c) => [c.code, c.color])), [q.data]);
}

export function SeatingTemplatesPage() {
  const user = useAuth((s) => s.user);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const colors = useColors();
  const [search, setSearch] = React.useState("");
  const [arrangement, setArrangement] = React.useState("");
  const templates = useTemplates({ search, arrangement_type: arrangement || undefined });
  const [creating, setCreating] = React.useState(false);
  const [renaming, setRenaming] = React.useState<SeatingTemplate | null>(null);
  const [duplicating, setDuplicating] = React.useState<SeatingTemplate | null>(null);
  const [history, setHistory] = React.useState<SeatingTemplate | null>(null);
  const [deleting, setDeleting] = React.useState<SeatingTemplate | null>(null);
  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/seating-templates/${id}/`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["seating-templates"] }); toast.success("Template deleted"); setDeleting(null); },
    onError: (e) => toast.error(e instanceof ApiError ? e.summary : "Delete failed"),
  });
  const canEdit = (t: SeatingTemplate) => (t.is_system ? !!user?.is_superuser : can(user, "templates.manage", { orgId: t.organization ?? undefined, branchId: t.branch ?? undefined }) && (t.branch ? true : canOrgWide(user, "templates.manage", t.organization ?? undefined)));
  const canCreate = can(user, "templates.manage");

  return (
    <>
      <PageHeader
        title="Seating templates"
        description="Reusable arrangements for rooms and events. Applying a template copies a fixed version, so editing it later never changes rooms that already used it."
        crumbs={[{ label: "Admin", to: "/admin" }, { label: "Seating templates" }]}
        actions={canCreate ? <Button onClick={() => setCreating(true)}><Plus /> New template</Button> : null}
      />
      <Toolbar>
        <SearchInput value={search} onChange={setSearch} />
        <Select className="sm:w-52" value={arrangement} onChange={(e) => setArrangement(e.target.value)} aria-label="Filter by arrangement">
          <option value="">All arrangements</option>
          {ARRANGEMENTS.map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}
        </Select>
      </Toolbar>
      {templates.isLoading ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">{Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-64" />)}</div>
      ) : !templates.data?.length ? (
        <Card><EmptyState title="No templates found" /></Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {templates.data.map((t) => (
            <Card key={t.id} className="flex flex-col overflow-hidden">
              <div className="border-b bg-slate-50 p-2">
                {t.current ? <LayoutPreview doc={t.current.document} categoryColors={colors} className="h-40 w-full" title={`${t.name} preview`} /> : null}
              </div>
              <div className="flex flex-1 flex-col gap-1 p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate font-medium">{t.name}</div>
                    <div className="text-xs text-muted-foreground">
                      {ARRANGEMENTS.find((a) => a.value === t.arrangement_type)?.label} · {t.current?.seat_count ?? 0} seats · v{t.current?.version_number}
                    </div>
                  </div>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" className="h-7 w-7" aria-label={`Actions for ${t.name}`}><MoreHorizontal /></Button></DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      {canEdit(t) ? <DropdownMenuItem onSelect={() => navigate(`/admin/seating-templates/${t.id}/design`)}><PenTool /> Edit design</DropdownMenuItem> : null}
                      {canEdit(t) ? <DropdownMenuItem onSelect={() => setRenaming(t)}><Pencil /> Rename / describe</DropdownMenuItem> : null}
                      {canCreate ? <DropdownMenuItem onSelect={() => setDuplicating(t)}><Copy /> Duplicate</DropdownMenuItem> : null}
                      <DropdownMenuItem onSelect={() => setHistory(t)}><History /> Versions</DropdownMenuItem>
                      {canEdit(t) ? <><DropdownMenuSeparator /><DropdownMenuItem className="text-destructive" onSelect={() => setDeleting(t)}><Trash2 /> Delete</DropdownMenuItem></> : null}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
                {t.description ? <p className="line-clamp-2 text-xs text-muted-foreground">{t.description}</p> : null}
                <div className="mt-auto flex flex-wrap gap-1 pt-2">
                  {t.is_system ? <Badge variant="secondary"><Lock className="mr-1 h-3 w-3" /> Platform</Badge> : <Badge variant="outline">{t.branch_name ?? t.organization_name}</Badge>}
                  {t.usage_count ? <Badge variant="default">Used {t.usage_count}×</Badge> : null}
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}
      <CreateTemplateDialog open={creating} onOpenChange={setCreating} templates={templates.data ?? []} onCreated={(t) => navigate(`/admin/seating-templates/${t.id}/design`)} />
      <RenameDialog template={renaming} onClose={() => setRenaming(null)} />
      <DuplicateDialog template={duplicating} onClose={() => setDuplicating(null)} />
      <VersionsDialog template={history} onClose={() => setHistory(null)} colors={colors} />
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Delete “${deleting?.name}”?`}
        description="Only templates that have never been used can be deleted."
        pending={remove.isPending}
        onConfirm={() => deleting && remove.mutate(deleting.id)}
      />
    </>
  );
}

function OwnerFields({ org, setOrg, branch, setBranch }: { org: string; setOrg: (v: string) => void; branch: string; setBranch: (v: string) => void }) {
  const user = useAuth((s) => s.user);
  const orgs = useOptions<Organization>("organizations");
  const branches = useOptions<Branch>("branches", { organization: org }, !!org);
  const usableOrgs = (orgs.data ?? []).filter((o) => can(user, "templates.manage", { orgId: o.id }));
  React.useEffect(() => { if (!org && usableOrgs.length === 1) setOrg(usableOrgs[0].id); }, [org, usableOrgs, setOrg]);
  const orgWide = canOrgWide(user, "templates.manage", org || undefined);
  return (
    <div className="grid grid-cols-2 gap-3">
      <div className="space-y-1.5"><Label>Organization</Label>
        <Select value={org} onChange={(e) => { setOrg(e.target.value); setBranch(""); }} aria-label="Organization">
          <option value="">Select…</option>
          {usableOrgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </Select>
      </div>
      <div className="space-y-1.5"><Label>Availability</Label>
        <Select value={branch} onChange={(e) => setBranch(e.target.value)} aria-label="Branch">
          {orgWide ? <option value="">Whole organization</option> : <option value="">Select a branch…</option>}
          {branches.data?.filter((b) => orgWide || can(user, "templates.manage", { branchId: b.id })).map((b) => <option key={b.id} value={b.id}>{b.name} only</option>)}
        </Select>
      </div>
    </div>
  );
}

function CreateTemplateDialog({ open, onOpenChange, templates, onCreated }: { open: boolean; onOpenChange: (o: boolean) => void; templates: SeatingTemplate[]; onCreated: (t: SeatingTemplate) => void }) {
  const qc = useQueryClient();
  const [name, setName] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [arrangement, setArrangement] = React.useState<Arrangement>("custom");
  const [startFrom, setStartFrom] = React.useState("");
  const [org, setOrg] = React.useState("");
  const [branch, setBranch] = React.useState("");
  const [error, setError] = React.useState<string>();
  const submit = async () => {
    setError(undefined);
    const source = templates.find((t) => t.id === startFrom);
    try {
      const t = await api.post<SeatingTemplate>("/seating-templates/", {
        organization: org, branch: branch || null, name, description, arrangement_type: arrangement,
        document: source?.current?.document ?? emptyDocument(),
      });
      qc.invalidateQueries({ queryKey: ["seating-templates"] });
      onOpenChange(false);
      onCreated(t);
    } catch (e) {
      setError(e instanceof ApiError ? e.summary : "Could not create the template");
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader><DialogTitle>New seating template</DialogTitle></DialogHeader>
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        <div className="space-y-3">
          <div className="space-y-1.5"><Label htmlFor="nt-name">Name</Label><Input id="nt-name" value={name} maxLength={150} onChange={(e) => setName(e.target.value)} /></div>
          <div className="space-y-1.5"><Label htmlFor="nt-desc">Description</Label><Textarea id="nt-desc" value={description} onChange={(e) => setDescription(e.target.value)} /></div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5"><Label>Arrangement</Label>
              <Select value={arrangement} onChange={(e) => setArrangement(e.target.value as Arrangement)} aria-label="Arrangement">
                {ARRANGEMENTS.map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}
              </Select>
            </div>
            <div className="space-y-1.5"><Label>Start from</Label>
              <Select value={startFrom} onChange={(e) => {
                setStartFrom(e.target.value);
                const t = templates.find((x) => x.id === e.target.value);
                if (t) setArrangement(t.arrangement_type);
              }} aria-label="Start from">
                <option value="">Blank room</option>
                {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </Select>
            </div>
          </div>
          <OwnerFields org={org} setOrg={setOrg} branch={branch} setBranch={setBranch} />
        </div>
        <DialogFooter><Button onClick={submit} disabled={name.trim().length < 2 || !org}>Create and open designer</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RenameDialog({ template, onClose }: { template: SeatingTemplate | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [arrangement, setArrangement] = React.useState<Arrangement>("custom");
  React.useEffect(() => {
    if (template) { setName(template.name); setDescription(template.description); setArrangement(template.arrangement_type); }
  }, [template]);
  const save = async () => {
    try {
      await api.patch(`/seating-templates/${template!.id}/`, { name, description, arrangement_type: arrangement });
      qc.invalidateQueries({ queryKey: ["seating-templates"] });
      toast.success("Template updated");
      onClose();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.summary : "Could not save");
    }
  };
  return (
    <Dialog open={!!template} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader><DialogTitle>Rename template</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5"><Label htmlFor="rn-name">Name</Label><Input id="rn-name" value={name} onChange={(e) => setName(e.target.value)} /></div>
          <div className="space-y-1.5"><Label htmlFor="rn-desc">Description</Label><Textarea id="rn-desc" value={description} onChange={(e) => setDescription(e.target.value)} /></div>
          <div className="space-y-1.5"><Label>Arrangement</Label>
            <Select value={arrangement} onChange={(e) => setArrangement(e.target.value as Arrangement)} aria-label="Arrangement">
              {ARRANGEMENTS.map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}
            </Select>
          </div>
        </div>
        <DialogFooter><Button onClick={save} disabled={name.trim().length < 2}>Save</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DuplicateDialog({ template, onClose }: { template: SeatingTemplate | null; onClose: () => void }) {
  const qc = useQueryClient();
  const user = useAuth((s) => s.user);
  const orgs = useOptions<Organization>("organizations");
  const [name, setName] = React.useState("");
  const [org, setOrg] = React.useState("");
  React.useEffect(() => {
    if (!template) return;
    setName(`${template.name} (copy)`);
    setOrg(template.organization ?? "");
  }, [template]);
  const usable = (orgs.data ?? []).filter((o) => can(user, "templates.manage", { orgId: o.id }));
  React.useEffect(() => { if (template && !org && usable.length === 1) setOrg(usable[0].id); }, [template, org, usable]);
  const submit = async () => {
    try {
      await api.post(`/seating-templates/${template!.id}/duplicate/`, { name, organization: org || undefined });
      qc.invalidateQueries({ queryKey: ["seating-templates"] });
      toast.success("Template duplicated");
      onClose();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.summary : "Could not duplicate");
    }
  };
  return (
    <Dialog open={!!template} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Duplicate template</DialogTitle>
          <DialogDescription>Copies the current version (v{template?.current?.version_number}) into a new template you can edit.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5"><Label htmlFor="dup-name">New name</Label><Input id="dup-name" value={name} onChange={(e) => setName(e.target.value)} /></div>
          <div className="space-y-1.5"><Label>Organization</Label>
            <Select value={org} onChange={(e) => setOrg(e.target.value)} aria-label="Organization">
              <option value="">Select…</option>
              {usable.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </Select>
          </div>
        </div>
        <DialogFooter><Button onClick={submit} disabled={name.trim().length < 2 || !org}>Duplicate</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function VersionsDialog({ template, onClose, colors }: { template: SeatingTemplate | null; onClose: () => void; colors: Record<string, string> }) {
  const versions = useQuery({
    queryKey: ["seating-templates", "versions", template?.id],
    queryFn: () => api.get<TemplateVersion[]>(`/seating-templates/${template!.id}/versions/`),
    enabled: !!template,
  });
  return (
    <Dialog open={!!template} onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="xl">
        <DialogHeader>
          <DialogTitle>{template?.name}: versions</DialogTitle>
          <DialogDescription>Versions are immutable. Rooms and events keep the version they were created from.</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-1 max-h-[65vh] gap-3 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
          {versions.data?.map((v) => (
            <div key={v.id} className="rounded-md border p-2">
              <LayoutPreview doc={v.document} categoryColors={colors} className="h-32 w-full rounded bg-slate-50" />
              <div className="mt-1 text-sm font-medium">Version {v.version_number}{v.version_number === template?.current?.version_number ? " · current" : ""}</div>
              <div className="text-xs text-muted-foreground">{v.seat_count} seats · {formatDateTime(v.created_at)}</div>
              {v.notes ? <div className="text-xs">{v.notes}</div> : null}
            </div>
          ))}
        </div>
        {template ? <Link className="text-sm text-primary hover:underline" to={`/admin/seating-templates/${template.id}/design`}>Open the current version in the designer →</Link> : null}
      </DialogContent>
    </Dialog>
  );
}
