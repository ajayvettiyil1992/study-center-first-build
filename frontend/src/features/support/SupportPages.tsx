import { LifeBuoy, MessageSquare, Plus } from "lucide-react";
import * as React from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { type Column, DataTable, EmptyState, SearchInput, useTableState } from "@/components/data-table";
import { FilterPills, PageHeader, Toolbar } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { AccountHeading } from "@/layouts/AccountLayout";
import { useAuth } from "@/stores/auth";
import { cn } from "@/utils/cn";
import { formatDateTime } from "@/utils/format";
import { type TicketKind, type TicketSummary, useTicket, useTickets } from "./api";
import { NewTicketDialog } from "./NewTicketDialog";
import { StatusPill, TicketView } from "./TicketView";

type StatusFilter = "active" | "open" | "in_progress" | "resolved" | "closed" | "all";
const FILTERS: { value: StatusFilter; label: string }[] = [
  { value: "active", label: "Active" },
  { value: "open", label: "Open" },
  { value: "in_progress", label: "In progress" },
  { value: "resolved", label: "Resolved" },
  { value: "closed", label: "Closed" },
  { value: "all", label: "All" },
];

/* ------------------------------------------------------------------ customer */

export function MySupportPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const preset = params.get("booking") ?? undefined;
  const [open, setOpen] = React.useState(Boolean(preset));
  const [status, setStatus] = React.useState<StatusFilter>("active");
  const q = useTickets({ kind: "customer", mine: 1, status: status === "all" ? undefined : status, page_size: 50 });

  const onOpenChange = (o: boolean) => {
    setOpen(o);
    if (!o && preset) setParams({}, { replace: true });
  };

  return (
    <div>
      <AccountHeading title="Support" description="Problems with a booking go straight to the venue's team." action={<Button onClick={() => setOpen(true)}><Plus /> New ticket</Button>} />
      <FilterPills className="mb-5" value={status} onChange={setStatus} items={FILTERS} />
      {q.isLoading ? <Skeleton className="h-40 rounded-3xl" /> : !q.data?.results.length ? (
        <Card>
          <EmptyState
            title={status === "active" ? "No open tickets" : "No tickets here"}
            description="Something wrong with a booking? Tell the venue and follow their reply here."
            action={<Button variant="outline" onClick={() => setOpen(true)}><LifeBuoy /> Report a problem</Button>}
          />
        </Card>
      ) : (
        <div className="stagger-in space-y-3">
          {q.data.results.map((t) => <TicketRow key={t.id} t={t} to={`/account/support/${t.id}`} />)}
        </div>
      )}
      <NewTicketDialog kind="customer" open={open} onOpenChange={onOpenChange} booking={preset} onCreated={(t) => { setOpen(false); navigate(`/account/support/${t.id}`); }} />
    </div>
  );
}

function TicketRow({ t, to }: { t: TicketSummary; to: string }) {
  const unread = t.last_reply_by_handler && t.status !== "closed";
  return (
    <Link to={to} className="lift flex items-center gap-4 rounded-3xl border bg-card p-4 shadow-tier1 sm:px-5">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className={cn("truncate", unread ? "font-semibold" : "font-medium")}>{t.subject}</span>
          <StatusPill status={t.status} label={t.status_label} />
        </div>
        <p className="mt-0.5 truncate text-sm text-muted-foreground">
          {t.reference} · {t.organization_name}{t.booking_reference ? ` · Booking ${t.booking_reference}` : ""}
        </p>
      </div>
      <div className="hidden shrink-0 text-right text-sm text-muted-foreground sm:block">
        <div className="flex items-center justify-end gap-1.5"><MessageSquare className="h-4 w-4" />{t.message_count}</div>
        <div className="text-xs">{formatDateTime(t.last_message_at ?? t.created_at)}</div>
      </div>
      {unread ? <span className="h-2 w-2 shrink-0 rounded-full bg-primary" aria-label="New reply" /> : null}
    </Link>
  );
}

export function MyTicketPage() {
  const { id = "" } = useParams();
  return <TicketView id={id} back={{ to: "/account/support", label: "Support" }} />;
}

/* ------------------------------------------------------------------ staff */

function TicketInbox({ kind, title, description, crumb, mine, showOrg, newTicket }: {
  kind: TicketKind;
  title: string;
  description: string;
  crumb: string;
  mine?: boolean;
  showOrg?: boolean;
  newTicket?: boolean;
}) {
  const navigate = useNavigate();
  const t = useTableState();
  const [status, setStatus] = React.useState<StatusFilter>("active");
  const [open, setOpen] = React.useState(false);
  const list = useTickets({ ...t.query, kind, mine: mine ? 1 : undefined, status: status === "all" ? undefined : status });

  const columns: Column<TicketSummary>[] = [
    {
      key: "subject",
      header: "Ticket",
      cell: (r) => (
        <div className="min-w-0 max-w-md">
          <div className={cn("truncate", r.awaiting_me ? "font-semibold" : "font-medium")}>{r.subject}</div>
          <div className="text-xs text-muted-foreground">{r.reference} · {r.category_label}</div>
        </div>
      ),
    },
    ...(showOrg ? [{ key: "org", header: "Tenant", cell: (r: TicketSummary) => r.organization_name }] : []),
    ...(kind === "customer"
      ? [
          { key: "customer", header: "Customer", cell: (r: TicketSummary) => <div><div>{r.raised_by_name}</div><div className="text-xs text-muted-foreground">{r.raised_by_email}</div></div> },
          { key: "booking", header: "Booking", cell: (r: TicketSummary) => <div><div>{r.booking_reference ?? "—"}</div><div className="text-xs text-muted-foreground">{r.branch_name}</div></div> },
        ]
      : showOrg ? [{ key: "by", header: "Raised by", cell: (r: TicketSummary) => r.raised_by_name }] : []),
    { key: "status", header: "Status", cell: (r) => <StatusPill status={r.status} label={r.status_label} /> },
    {
      key: "last",
      header: "Last message",
      cell: (r) => (
        <div className="flex items-center gap-2 whitespace-nowrap">
          {r.awaiting_me ? <span className="h-2 w-2 rounded-full bg-primary" aria-label="Waiting for a reply" /> : null}
          <span className="text-muted-foreground">{formatDateTime(r.last_message_at ?? r.created_at)}</span>
        </div>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        title={title}
        description={description}
        crumbs={[{ label: "Admin", to: "/admin" }, { label: crumb }]}
        actions={newTicket ? <Button onClick={() => setOpen(true)}><Plus /> New ticket</Button> : undefined}
      />
      <Toolbar>
        <SearchInput value={t.search} onChange={t.setSearch} placeholder="Reference, subject, customer…" />
        <FilterPills value={status} onChange={(v) => { setStatus(v); t.setPage(1); }} items={FILTERS} />
      </Toolbar>
      <DataTable
        columns={columns}
        data={list.data}
        isLoading={list.isLoading}
        error={list.error}
        page={t.page}
        pageSize={t.pageSize}
        onPageChange={t.setPage}
        onRowClick={(r) => navigate(`/admin/tickets/${r.id}`)}
        empty={{
          title: status === "active" ? "Nothing waiting" : "No tickets",
          description: newTicket ? "Questions about the platform, billing or a fault go to the platform team." : undefined,
          action: newTicket ? <Button variant="outline" onClick={() => setOpen(true)}><LifeBuoy /> Contact support</Button> : undefined,
        }}
      />
      {newTicket ? (
        <NewTicketDialog kind={kind} open={open} onOpenChange={setOpen} onCreated={(tk) => { setOpen(false); navigate(`/admin/tickets/${tk.id}`); }} />
      ) : null}
    </>
  );
}

/** Customer tickets for the venue's branches. */
export function AdminTicketsPage() {
  return <TicketInbox kind="customer" title="Support tickets" description="Problems customers raised about their bookings." crumb="Support tickets" />;
}

/** The venue's own tickets to the platform team. */
export function HelpDeskPage() {
  return <TicketInbox kind="platform" title="Help & support" description="Ask the platform team about billing, setup or a fault." crumb="Help & support" newTicket />;
}

/** Super admin: every tenant's ticket to the platform. */
export function PlatformTicketsPage() {
  return <TicketInbox kind="platform" title="Tenant tickets" description="Questions and problems from venues on the platform." crumb="Tenant tickets" showOrg />;
}

export function AdminTicketPage() {
  const { id = "" } = useParams();
  const { user } = useAuth();
  const q = useTicket(id);
  const kind = q.data?.kind;
  const back = kind === "platform"
    ? user?.is_superuser ? { to: "/admin/platform-tickets", label: "Tenant tickets" } : { to: "/admin/help", label: "Help & support" }
    : { to: "/admin/tickets", label: "Support tickets" };
  return <TicketView id={id} back={back} />;
}
