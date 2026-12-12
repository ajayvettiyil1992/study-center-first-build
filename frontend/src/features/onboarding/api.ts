import { useQuery } from "@tanstack/react-query";
import { api } from "@/services/api";
import { useAuth } from "@/stores/auth";
import type { BusinessType } from "@/types/api";

export type AccountType = "individual" | "organization" | "platform_admin";

export interface OrgRequest {
  id: string;
  kind: "create" | "join";
  kind_label: string;
  status: "pending" | "approved" | "rejected" | "cancelled";
  status_label: string;
  name: string;
  legal_name: string;
  tax_id: string;
  business_type: BusinessType | "";
  subdomain: string;
  domain: string | null;
  email: string;
  phone: string;
  target_organization: string | null;
  target_organization_name: string | null;
  message: string;
  decision_note: string;
  decided_at: string | null;
  granted_role: string;
  granted_role_name: string | null;
  organization: string | null;
  organization_name: string | null;
  applicant: { id: string; full_name: string; email: string; phone: string; account_type: AccountType };
  created_at: string;
}

export interface MyOnboarding {
  account_type: AccountType;
  platform_account: boolean;
  individual_workspace: { id: string; name: string } | null;
  organizations: { id: string; name: string }[];
  platform_domain: string;
  requests: OrgRequest[];
}

export function useMyOnboarding(enabled = true) {
  const status = useAuth((s) => s.status);
  return useQuery({
    queryKey: ["onboarding", "me"],
    queryFn: () => api.get<MyOnboarding>("/onboarding/me/"),
    enabled: enabled && status === "authenticated",
  });
}

export const ACCOUNT_TYPE_LABEL: Record<AccountType, string> = {
  individual: "Individual account",
  organization: "Organisation account",
  platform_admin: "Platform administrator",
};
