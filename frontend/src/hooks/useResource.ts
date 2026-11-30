import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, ApiError, type Query } from "@/services/api";
import type { Paginated } from "@/types/api";

/** Generic REST resource hooks for `/api/v1/<resource>/` collections. */
export function useList<T>(resource: string, query: Query = {}, enabled = true) {
  return useQuery({
    queryKey: [resource, "list", query],
    queryFn: () => api.get<Paginated<T>>(`/${resource}/`, query),
    placeholderData: keepPreviousData,
    enabled,
  });
}

/** Fetches up to 100 rows for select options. */
export function useOptions<T>(resource: string, query: Query = {}, enabled = true) {
  return useQuery({
    queryKey: [resource, "options", query],
    queryFn: () => api.get<Paginated<T>>(`/${resource}/`, { page_size: 100, ...query }),
    select: (d) => d.results,
    enabled,
    staleTime: 30_000,
  });
}

export function useDetail<T>(resource: string, id: string | undefined) {
  return useQuery({
    queryKey: [resource, "detail", id],
    queryFn: () => api.get<T>(`/${resource}/${id}/`),
    enabled: !!id,
  });
}

export function useSave<T, Input = Partial<T>>(resource: string, opts: { invalidate?: string[] } = {}) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id?: string; data: Input }) =>
      id ? api.patch<T>(`/${resource}/${id}/`, data) : api.post<T>(`/${resource}/`, data),
    onSuccess: () => {
      for (const key of [resource, ...(opts.invalidate ?? [])]) qc.invalidateQueries({ queryKey: [key] });
      qc.invalidateQueries({ queryKey: ["overview"] });
    },
  });
}

export function useRemove(resource: string, opts: { invalidate?: string[]; label?: string } = {}) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/${resource}/${id}/`),
    onSuccess: () => {
      for (const key of [resource, ...(opts.invalidate ?? [])]) qc.invalidateQueries({ queryKey: [key] });
      qc.invalidateQueries({ queryKey: ["overview"] });
      toast.success(`${opts.label ?? "Item"} deleted`);
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.summary : "Delete failed"),
  });
}
