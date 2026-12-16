import { useQuery } from "@tanstack/react-query";
import type { LayoutDocument, ValidationReport } from "@/editor/types";
import { api, sendForm } from "@/services/api";
import type { Paginated, SeatCategory, StudyZone } from "@/types/api";

export interface TemplateRef {
  template_id: string;
  name: string;
  version_number: number;
}

export interface LayoutVersionSummary {
  id: string;
  version_number: number;
  notes: string;
  seat_count: number;
  object_count: number;
  created_at: string;
  created_by_email: string | null;
  source_template: TemplateRef | null;
}

export interface LayoutPayload {
  room: {
    id: string;
    number: string;
    name: string;
    branch: string;
    branch_name: string;
    organization: string;
    floor_name: string;
    length: string;
    width: string;
    unit: string;
    capacity: number;
    category: string;
  };
  draft: {
    document: LayoutDocument;
    revision: number;
    updated_at: string | null;
    updated_by_email: string | null;
    source_template: TemplateRef | null;
  };
  published: LayoutVersionSummary | null;
  has_unpublished_changes: boolean;
  /** The room has a floor-plan picture to trace in the designer. */
  has_background?: boolean;
}

export interface TemplateVersion {
  id: string;
  version_number: number;
  notes: string;
  seat_count: number;
  created_at: string;
  created_by_email: string | null;
  document: LayoutDocument;
}

export type Arrangement =
  | "standard_rows"
  | "exam_hall"
  | "group_study"
  | "u_shape"
  | "classroom"
  | "premium_cubicles"
  | "conference"
  | "custom";

export const ARRANGEMENTS: { value: Arrangement; label: string }[] = [
  { value: "standard_rows", label: "Standard rows" },
  { value: "exam_hall", label: "Examination hall" },
  { value: "group_study", label: "Group study" },
  { value: "u_shape", label: "U-shaped" },
  { value: "classroom", label: "Classroom" },
  { value: "premium_cubicles", label: "Premium cubicles" },
  { value: "conference", label: "Conference" },
  { value: "custom", label: "Custom" },
];

export interface SeatingTemplate {
  id: string;
  organization: string | null;
  organization_name: string | null;
  branch: string | null;
  branch_name: string | null;
  name: string;
  description: string;
  arrangement_type: Arrangement;
  is_system: boolean;
  current: TemplateVersion | null;
  usage_count: number;
  created_at: string;
  updated_at: string;
}

export interface PublishResult {
  version: LayoutVersionSummary;
  summary: { created: number; updated: number; removed: number; renumbered: number };
  layout: LayoutPayload;
}

export const layoutApi = {
  get: (roomId: string) => api.get<LayoutPayload>(`/layouts/${roomId}/`),
  uploadBackground: (roomId: string, file: File) => {
    const form = new FormData();
    form.append("file", file);
    return sendForm<{ has_background: boolean }>("POST", `/layouts/${roomId}/background/`, form);
  },
  removeBackground: (roomId: string) => api.delete(`/layouts/${roomId}/background/`),
  saveDraft: (roomId: string, document: LayoutDocument, base_revision: number) =>
    api.put<LayoutPayload>(`/layouts/${roomId}/draft/`, { document, base_revision }),
  validate: (roomId: string, document?: LayoutDocument) =>
    api.post<ValidationReport>(`/layouts/${roomId}/validate/`, document ? { document } : {}),
  publish: (roomId: string, notes: string) => api.post<PublishResult>(`/layouts/${roomId}/publish/`, { notes }),
  versions: (roomId: string) => api.get<LayoutVersionSummary[]>(`/layouts/${roomId}/versions/`),
  version: (roomId: string, n: number) =>
    api.get<LayoutVersionSummary & { document: LayoutDocument }>(`/layouts/${roomId}/versions/${n}/`),
  restore: (roomId: string, n: number, base_revision: number) =>
    api.post<LayoutPayload>(`/layouts/${roomId}/versions/${n}/restore/`, { base_revision }),
  applyTemplate: (roomId: string, body: { template: string; base_revision: number; keep_room_size: boolean }) =>
    api.post<LayoutPayload>(`/layouts/${roomId}/apply-template/`, body),
  saveAsTemplate: (
    roomId: string,
    body: { name: string; description: string; arrangement_type: Arrangement; source: "draft" | "published"; branch_only: boolean },
  ) => api.post<SeatingTemplate>(`/layouts/${roomId}/save-as-template/`, body),
};

/** Seat categories usable in an organization: system ones plus that organization's own. */
/** Categories a room can use: system ones and the organisation's, without those kept for another branch. */
export function useCategoriesFor(organizationId: string | undefined | null, branchId?: string | null) {
  return useQuery({
    queryKey: ["seat-categories", "for", organizationId, branchId ?? null],
    queryFn: () => api.get<Paginated<SeatCategory>>("/seat-categories/", { page_size: 100, ordering: "sort_order", ...(branchId ? { for_branch: branchId } : {}) }),
    select: (d) => d.results.filter((c) => !c.organization || c.organization === organizationId),
    staleTime: 60_000,
  });
}

export function useZones(roomId: string | undefined) {
  return useQuery({
    queryKey: ["zones", "room", roomId],
    queryFn: () => api.get<Paginated<StudyZone>>("/zones/", { room: roomId, page_size: 100 }),
    select: (d) => d.results.map((z) => ({ code: z.code, name: z.name })),
    enabled: !!roomId,
  });
}

export function useTemplates(query: Record<string, string | undefined> = {}) {
  return useQuery({
    queryKey: ["seating-templates", "list", query],
    queryFn: () => api.get<Paginated<SeatingTemplate>>("/seating-templates/", { page_size: 100, ...query }),
    select: (d) => d.results,
  });
}
