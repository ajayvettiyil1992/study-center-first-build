import { ChevronRight } from "lucide-react";
import * as React from "react";
import { Link } from "react-router-dom";
import { Badge } from "@/components/ui/badge";
import { CountUp } from "@/components/motion";
import { cn } from "@/utils/cn";
import { titleCase } from "@/utils/format";

export function PageHeader({
  title,
  description,
  crumbs = [],
  actions,
}: {
  title: string;
  description?: string;
  crumbs?: { label: string; to?: string }[];
  actions?: React.ReactNode;
}) {
  return (
    <div className="mb-7 space-y-2">
      {crumbs.length ? (
        <nav aria-label="Breadcrumb" className="flex items-center gap-1 text-xs font-medium text-muted-foreground">
          {crumbs.map((c, i) => (
            <React.Fragment key={i}>
              {i > 0 ? <ChevronRight className="h-3 w-3" /> : null}
              {c.to ? (
                <Link to={c.to} className="hover:text-foreground">
                  {c.label}
                </Link>
              ) : (
                <span className="text-foreground">{c.label}</span>
              )}
            </React.Fragment>
          ))}
        </nav>
      ) : null}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-3xl font-bold tracking-headline sm:text-[2rem]">{title}</h1>
          {description ? <p className="mt-1.5 max-w-2xl text-[15px] text-muted-foreground">{description}</p> : null}
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
    </div>
  );
}

const STATUS_VARIANT: Record<string, "success" | "warning" | "destructive" | "secondary" | "default"> = {
  active: "success",
  ok: "success",
  draft: "warning",
  maintenance: "warning",
  under_maintenance: "warning",
  inactive: "secondary",
  suspended: "destructive",
  confirmed: "success",
  captured: "success",
  paid: "success",
  processed: "success",
  sent: "success",
  published: "success",
  pending_payment: "warning",
  pending: "warning",
  queued: "warning",
  paused: "warning",
  registration_closed: "warning",
  unpaid: "warning",
  partially_refunded: "warning",
  ongoing: "default",
  cancelled: "destructive",
  failed: "destructive",
  expired: "secondary",
  completed: "secondary",
  refunded: "secondary",
  skipped: "secondary",
  not_required: "secondary",
};

const STATUS_LABEL: Record<string, string> = {
  pending_payment: "Awaiting payment",
  captured: "Paid",
  registration_closed: "Registration closed",
  not_required: "No payment needed",
};

/** Stitch status badge: pill with a leading 6px status pip. */
export function StatusBadge({ status }: { status: string }) {
  return (
    <Badge variant={STATUS_VARIANT[status] ?? "secondary"}>
      <span className="h-1.5 w-1.5 rounded-full bg-current opacity-80" aria-hidden="true" />
      {STATUS_LABEL[status] ?? titleCase(status)}
    </Badge>
  );
}

/** Stitch filter bar: a white rounded card holding a pill search and filter controls. */
export function Toolbar({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("mb-5 flex flex-col gap-2 rounded-3xl border bg-card p-3 shadow-tier1 sm:flex-row sm:flex-wrap sm:items-center", className)}>
      {children}
    </div>
  );
}

/** Pill filter chips with optional counts (Stitch "All (148) · Confirmed (92) …"). */
export function FilterPills<T extends string>({ value, onChange, items, className }: {
  value: T;
  onChange: (v: T) => void;
  items: { value: T; label: string; count?: number }[];
  className?: string;
}) {
  return (
    <div role="tablist" className={cn("flex flex-wrap gap-2", className)}>
      {items.map((i) => {
        const active = value === i.value;
        return (
          <button
            key={i.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(i.value)}
            className={cn(
              "inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-sm font-semibold transition-all duration-200 active:scale-95",
              active ? "bg-primary text-primary-foreground shadow-sm" : "bg-muted text-foreground/80 hover:bg-accent",
            )}
          >
            {i.label}
            {i.count !== undefined ? <span className={cn("tabular-nums", active ? "opacity-80" : "text-muted-foreground")}>({i.count})</span> : null}
          </button>
        );
      })}
    </div>
  );
}

/** KPI tile: uppercase label, icon, big value, optional sub line. */
export function StatCard({ label, value, icon: Icon, sub, trend, to, loading, children }: {
  label: string;
  value: React.ReactNode;
  icon?: React.ComponentType<{ className?: string }>;
  sub?: React.ReactNode;
  trend?: React.ReactNode;
  to?: string;
  loading?: boolean;
  children?: React.ReactNode;
}) {
  const body = (
    <div className={cn("h-full rounded-3xl border bg-card p-5 shadow-tier1", to && "lift")}>
      <div className="flex items-start justify-between gap-2">
        <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">{label}</p>
        {Icon ? <Icon className="h-5 w-5 text-primary" /> : null}
      </div>
      <div className="mt-3 flex flex-wrap items-baseline gap-2">
        {loading ? <span className="shimmer h-8 w-20 rounded-lg" /> : <span className="text-3xl font-bold tracking-headline tabular-nums">{typeof value === "number" ? <CountUp value={value} /> : value}</span>}
        {trend && !loading ? <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">{trend}</span> : null}
      </div>
      {sub && !loading ? <p className="mt-1 text-sm text-muted-foreground">{sub}</p> : null}
      {children}
    </div>
  );
  return to ? <Link to={to} className="block h-full">{body}</Link> : body;
}

const AVATAR_TONES = ["bg-primary text-white", "bg-violet-600 text-white", "bg-emerald-600 text-white", "bg-rose-600 text-white", "bg-amber-500 text-white", "bg-sky-600 text-white"];

/** Initials avatar (colour derived from the name). */
export function Avatar({ name, className }: { name: string; className?: string }) {
  const parts = (name || "?").trim().split(/\s+/);
  const initials = ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase() || "?";
  let h = 0;
  for (const ch of name || "") h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return (
    <span aria-hidden="true" className={cn("inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-sm font-semibold", AVATAR_TONES[h % AVATAR_TONES.length], className)}>
      {initials}
    </span>
  );
}

/** Round month/day chip used in booking and event rows. */
export function DateChip({ iso, timeZone }: { iso: string; timeZone?: string }) {
  const d = new Date(iso);
  const month = d.toLocaleString("en-IN", { month: "short", timeZone }).toUpperCase();
  const day = d.toLocaleString("en-IN", { day: "2-digit", timeZone });
  return (
    <span className="flex h-14 w-14 shrink-0 flex-col items-center justify-center rounded-full bg-primary/10 text-primary">
      <span className="text-[10px] font-semibold leading-none">{month}</span>
      <span className="text-xl font-bold leading-tight">{day}</span>
    </span>
  );
}

/** Section heading with an optional right-side action. */
export function SectionTitle({ title, action, className }: { title: string; action?: React.ReactNode; className?: string }) {
  return (
    <div className={cn("mb-4 flex items-end justify-between gap-3", className)}>
      <h2 className="text-xl font-bold tracking-headline">{title}</h2>
      {action ? <div className="text-sm font-semibold text-primary">{action}</div> : null}
    </div>
  );
}

/** Label/value row used in detail panels. */
export function InfoRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 py-2 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-right font-medium">{children}</span>
    </div>
  );
}

