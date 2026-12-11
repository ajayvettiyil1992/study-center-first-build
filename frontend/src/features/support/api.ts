import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, sendForm } from "@/services/api";
import type { Paginated } from "@/types/api";

export type TicketKind = "customer" | "platform";
export type TicketStatus = "open" | "in_progress" | "resolved" | "closed";
export type TicketRole = "handler" | "requester" | "viewer";

export interface TicketAttachment { id: string; name: string; size: number; content_type: string }

export interface TicketMessage {
  id: string;
  kind: "message" | "event";
  body: string;
  from_handler: boolean;
  author_name: string;
  mine: boolean;
  attachments: TicketAttachment[];
  created_at: string;
}

export interface TicketSummary {
  id: string;
  reference: string;
  kind: TicketKind;
  subject: string;
  category: string;
  category_label: string;
  status: TicketStatus;
  status_label: string;
  organization: string;
  organization_name: string;
  branch: string | null;
  branch_name: string | null;
  booking: string | null;
  booking_reference: string | null;
  raised_by_name: string;
  raised_by_email: string;
  last_message_at: string | null;
  last_reply_by_handler: boolean;
  message_count: number;
  awaiting_me: boolean;
  created_at: string;
}

export interface RefundablePayment {
  id: string;
  reference: string;
  amount: string;
  currency: string;
  refunded_amount: string;
  refundable: string;
  captured_at: string | null;
  status: string;
}

export interface TicketDetail extends TicketSummary {
  messages: TicketMessage[];
  role: TicketRole;
  booking_summary: {
    id: string; reference: string; status: string; starts_at: string; ends_at: string; branch: string; seats: string;
    total: string; currency: string; vehicle_number: string;
  } | null;
  /** Present only for staff allowed to refund this ticket's booking. */
  refund: { payments: RefundablePayment[] } | null;
}

export interface TicketOptions {
  bookings: { id: string; reference: string; branch: string; status: string; starts_at: string; ends_at: string }[];
  organizations: { id: string; name: string }[];
  categories: Record<TicketKind, { value: string; label: string }[]>;
  limits: { files: number; file_bytes: number; types: string[] };
}

const BASE = "/support/tickets/";

export const supportApi = {
  list: (query: Record<string, string | number | undefined>) => api.get<Paginated<TicketSummary>>(BASE, query),
  get: (id: string) => api.get<TicketDetail>(`${BASE}${id}/`),
  options: () => api.get<TicketOptions>(`${BASE}options/`),
  open: (data: { kind: TicketKind; subject: string; body: string; category: string; booking?: string; organization?: string }, files: File[]) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(data)) if (v) form.append(k, v);
    files.forEach((f) => form.append("files", f));
    return sendForm<TicketDetail>("POST", BASE, form);
  },
  reply: (id: string, body: string, files: File[]) => {
    const form = new FormData();
    form.append("body", body);
    files.forEach((f) => form.append("files", f));
    return sendForm<TicketMessage>("POST", `${BASE}${id}/messages/`, form);
  },
  setStatus: (id: string, status: TicketStatus, note = "") => api.post<TicketDetail>(`${BASE}${id}/status/`, { status, note }),
  refund: (id: string, payment: string, amount: string, reason: string) =>
    api.post<TicketDetail>(`${BASE}${id}/refund/`, { payment, amount, reason }),
  attachmentPath: (id: string) => `/support/attachments/${id}/`,
};

export function useTickets(query: Record<string, string | number | undefined>, enabled = true) {
  return useQuery({ queryKey: ["tickets", query], queryFn: () => supportApi.list(query), enabled, refetchInterval: 60_000 });
}

export function useTicket(id: string) {
  return useQuery({ queryKey: ["ticket", id], queryFn: () => supportApi.get(id), enabled: !!id, refetchInterval: 30_000 });
}

export function useTicketOptions(enabled = true) {
  return useQuery({ queryKey: ["ticket-options"], queryFn: supportApi.options, enabled, staleTime: 60_000 });
}

export function useInvalidateTickets() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: ["tickets"] });
    void qc.invalidateQueries({ queryKey: ["ticket"] });
  };
}

export const STATUS_TONE: Record<TicketStatus, string> = {
  open: "bg-amber-50 text-amber-800",
  in_progress: "bg-sky-50 text-sky-800",
  resolved: "bg-emerald-50 text-emerald-800",
  closed: "bg-muted text-muted-foreground",
};

export function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
