import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, sendForm } from "@/services/api";
import type { Paginated } from "@/types/api";

export type FeeModel = "revenue_share" | "subscription" | "per_user";
export type Access = "public" | "listed";

export const MODEL_LABEL: Record<FeeModel, string> = {
  revenue_share: "Share of revenue",
  subscription: "Monthly subscription",
  per_user: "Per customer",
};

export interface BillingTerms {
  organization: string;
  organization_name: string;
  tenant_kind: "organization" | "individual";
  platform_gateway_rate: string;
  own_gateway_rate: string;
  subscription_amount: string;
  per_user_amount: string;
  allowed_models: FeeModel[];
  effective_models: FeeModel[];
  currency: string;
  notes: string;
  updated_at: string;
}

export interface BillingSpace {
  branch: string;
  branch_name: string;
  room: string | null;
  room_name: string | null;
  kind: "branch" | "parking";
  plan: string | null;
  model: FeeModel | null;
  effective_model: FeeModel;
  access: Access;
  allowed_count: number;
}

export interface BillingSpaces {
  organization: { id: string; name: string; tenant_kind: "organization" | "individual" };
  terms: BillingTerms;
  can_manage: boolean;
  spaces: BillingSpace[];
}

export interface FeeEntry {
  id: string;
  month: string;
  kind: "revenue_share" | "refund_reversal" | "subscription" | "per_user";
  branch_name: string | null;
  room_name: string | null;
  payment_reference: string | null;
  base_amount: string;
  rate: string;
  amount: string;
  description: string;
}

export interface FeeStatement {
  id: string;
  organization: string;
  organization_name: string;
  month: string;
  total: string;
  currency: string;
  status: "open" | "issued" | "paid" | "void";
  issued_at: string | null;
  paid_at: string | null;
  note: string;
}

export interface AllowedUser {
  id: string;
  email: string;
  name: string;
  created_at: string;
}

export interface ImportResult {
  added: number;
  existing: number;
  removed: number;
  invalid: { row: number; email: string; reason: string }[];
  total: number;
}

export const billingApi = {
  spaces: (organization?: string) => api.get<BillingSpaces>("/billing/spaces/", { organization }),
  setPlan: (body: { branch: string; room: string | null; model: FeeModel | null; access: Access }) =>
    api.post<BillingSpace>("/billing/spaces/", body),
  terms: (org: string) => api.get<BillingTerms>(`/billing/terms/${org}/`),
  saveTerms: (org: string, body: Partial<BillingTerms>) => api.patch<BillingTerms>(`/billing/terms/${org}/`, body),
  estimate: (organization?: string) =>
    api.get<{ month: string; total: string; currency: string; entries: FeeEntry[] }>("/billing/estimate/", { organization }),
  statements: (query: Record<string, string | number | undefined>) => api.get<Paginated<FeeStatement>>("/billing/statements/", query),
  statement: (id: string) => api.get<FeeStatement & { entries: FeeEntry[] }>(`/billing/statements/${id}/`),
  close: (month: string, organization?: string) => api.post<FeeStatement[]>("/billing/statements/close/", { month, organization }),
  setStatus: (id: string, action: "issue" | "mark-paid" | "void" | "reopen", note = "") =>
    api.post<FeeStatement>(`/billing/statements/${id}/${action}/`, { note }),
  allowed: (plan: string, search = "") => api.get<AllowedUser[]>(`/billing/plans/${plan}/allowed-users/`, { search }),
  addAllowed: (plan: string, body: { email: string; name: string }) => api.post<AllowedUser>(`/billing/plans/${plan}/allowed-users/`, body),
  removeAllowed: (plan: string, id: string) => api.delete(`/billing/plans/${plan}/allowed-users/${id}/`),
  upload: (plan: string, file: File, mode: "add" | "replace") => {
    const form = new FormData();
    form.append("file", file);
    form.append("mode", mode);
    return sendForm<ImportResult>("POST", `/billing/plans/${plan}/upload/`, form);
  },
};

export function useBillingSpaces(organization?: string) {
  return useQuery({ queryKey: ["billing", "spaces", organization ?? "mine"], queryFn: () => billingApi.spaces(organization) });
}

export function useInvalidateBilling() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ["billing"] });
}

export function useSetPlan() {
  const invalidate = useInvalidateBilling();
  return useMutation({ mutationFn: billingApi.setPlan, onSuccess: invalidate });
}

/** "2026-12-01" → "December 2026" */
export function monthLabel(iso: string): string {
  const [y, m] = iso.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString("en-IN", { month: "long", year: "numeric" });
}
