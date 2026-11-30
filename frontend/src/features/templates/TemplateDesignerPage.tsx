import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as React from "react";
import { useParams } from "react-router-dom";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { EditorShell } from "@/editor/EditorShell";
import { useEditor } from "@/editor/store";
import type { LayoutDocument } from "@/editor/types";
import { api, ApiError } from "@/services/api";
import { useAuth } from "@/stores/auth";
import { useCategoriesFor, type SeatingTemplate, type TemplateVersion } from "../designer/api";

/** Designs a seating template. Each save creates a new immutable template version. */
export function TemplateDesignerPage() {
  const { templateId = "" } = useParams();
  const qc = useQueryClient();
  const user = useAuth((s) => s.user);
  const q = useQuery({
    queryKey: ["seating-templates", "detail", templateId],
    queryFn: () => api.get<SeatingTemplate>(`/seating-templates/${templateId}/`),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
  const [version, setVersion] = React.useState<number>();
  const categories = useCategoriesFor(q.data?.organization);
  const loaded = React.useRef(false);

  React.useEffect(() => {
    if (q.data?.current && !loaded.current) {
      loaded.current = true;
      useEditor.getState().load(q.data.current.document);
      setVersion(q.data.current.version_number);
    }
  }, [q.data]);

  const save = React.useCallback(async (doc: LayoutDocument) => {
    const notes = window.prompt("Notes for this version (optional)", "") ?? "";
    const v = await api.post<TemplateVersion>(`/seating-templates/${templateId}/versions/`, { document: doc, notes });
    setVersion(v.version_number);
    qc.invalidateQueries({ queryKey: ["seating-templates"] });
  }, [templateId, qc]);

  if (q.error) return <div className="p-10 text-center text-sm text-destructive">{q.error instanceof ApiError ? q.error.summary : "Could not load template"}</div>;
  if (!q.data) return <div className="space-y-3 p-6"><Skeleton className="h-10 w-full" /><Skeleton className="h-[70vh] w-full" /></div>;

  const t = q.data;
  const readOnly = t.is_system && !user?.is_superuser;
  return (
    <EditorShell
      title={`Template · ${t.name}`}
      subtitle={t.is_system ? "Platform template (read-only: duplicate it to customise)" : t.branch_name ? `${t.branch_name} only` : t.organization_name ?? undefined}
      backTo="/admin/seating-templates"
      categories={categories.data ?? []}
      onSave={readOnly ? async () => { throw new ApiError(403, "permission_denied", "Platform templates are read-only. Duplicate it to customise."); } : save}
      saveLabel="Save new version"
      status={<Badge variant="secondary">v{version}</Badge>}
    />
  );
}
