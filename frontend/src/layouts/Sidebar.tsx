import * as DialogPrimitive from "@radix-ui/react-dialog";
import { useQuery } from "@tanstack/react-query";
import { Building2, ChevronDown, PanelLeftClose, PanelLeftOpen, X } from "lucide-react";
import * as React from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import { BrandMark } from "@/components/brand";
import { api } from "@/services/api";
import { can, useAuth } from "@/stores/auth";
import { useSite } from "@/stores/site";
import type { Me, Overview } from "@/types/api";
import { cn } from "@/utils/cn";
import { ADMIN_NAV, type NavItem } from "./nav";

/**
 * The admin sidebar.
 * - Groups fold away (remembered per browser); the group holding the current page always stays open.
 * - On desktop it narrows to an icon rail (remembered), with a label beside each icon on hover or focus.
 * - Items that need attention carry a count (payments still in progress).
 * - On phones it is a drawer: focus stays inside, Escape closes it, the page behind does not scroll.
 */

const PREFS_KEY = "admin-sidebar";
type Prefs = { rail: boolean; closed: string[] };

export function useSidebarPrefs() {
  const [prefs, setPrefs] = React.useState<Prefs>(() => {
    try {
      return { rail: false, closed: [], ...JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") };
    } catch {
      return { rail: false, closed: [] };
    }
  });
  React.useEffect(() => {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  }, [prefs]);
  return [prefs, setPrefs] as const;
}

export function useVisibleNav() {
  const user = useAuth((s) => s.user);
  return React.useMemo(
    () => ADMIN_NAV.map((g) => ({ ...g, items: g.items.filter((i) => (!i.permission || can(user, i.permission)) && !(i.tenantOnly && user?.is_superuser)) })).filter((g) => g.items.length),
    [user],
  );
}

/** Counts that ask for attention, by route. Shares the overview's cached query. */
function useBadges(): Record<string, number> {
  const user = useAuth((s) => s.user);
  const { data } = useQuery({
    queryKey: ["overview"],
    queryFn: () => api.get<Overview>("/admin/overview/"),
    enabled: can(user, "payments.view"),
    staleTime: 60_000,
  });
  return { "/admin/payments": data?.pending_payments ?? 0 };
}

/** What the signed-in staff member manages. */
function scopeOf(user: Me | null, siteOrg?: string) {
  if (!user) return { org: "", access: "" };
  if (user.is_superuser) return { org: siteOrg ?? "All organizations", access: "Platform admin" };
  const orgs = Array.from(new Set(user.assignments.map((a) => a.organization.name)));
  const branches = user.assignments.map((a) => a.branch?.name);
  const named = Array.from(new Set(branches.filter(Boolean)));
  return {
    org: siteOrg ?? (orgs.length === 1 ? orgs[0] : `${orgs.length} organizations`),
    access: branches.some((b) => !b) ? "All branches" : named.length === 1 ? named[0]! : `${named.length} branches`,
  };
}

const isActive = (to: string, path: string) => (to === "/admin" ? path === "/admin" : path === to || path.startsWith(to + "/"));

/** A label beside a rail icon. Fixed-positioned, so the scrolling rail never clips it. */
function RailTip({ tip }: { tip: { label: string; top: number; left: number } | null }) {
  if (!tip) return null;
  return (
    <div
      role="tooltip"
      className="pointer-events-none fixed z-50 -translate-y-1/2 whitespace-nowrap rounded-lg bg-foreground px-2.5 py-1.5 text-xs text-background shadow-tier3"
      style={{ top: tip.top, left: tip.left }}
    >
      {tip.label}
    </div>
  );
}

function Item({ item, rail, badge, onNavigate, onTip }: {
  item: NavItem;
  rail: boolean;
  badge: number;
  onNavigate?: () => void;
  onTip: (t: { label: string; top: number; left: number } | null) => void;
}) {
  const show = (e: React.SyntheticEvent<HTMLElement>) => {
    if (!rail) return;
    const r = e.currentTarget.getBoundingClientRect();
    onTip({ label: badge ? `${item.label} (${badge})` : item.label, top: r.top + r.height / 2, left: r.right + 12 });
  };
  return (
    <NavLink
      to={item.to}
      end={item.to === "/admin"}
      onClick={onNavigate}
      aria-label={rail ? item.label : undefined}
      onMouseEnter={show}
      onFocus={show}
      onMouseLeave={() => onTip(null)}
      onBlur={() => onTip(null)}
      className={({ isActive: on }) =>
        cn(
          "relative flex h-9 items-center gap-3 rounded-xl text-sm outline-none transition-colors duration-150",
          "focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-sidebar",
          rail ? "mx-auto w-10 justify-center" : "px-3",
          on ? "bg-white/[0.09] text-white" : "text-white/60 hover:bg-white/[0.05] hover:text-white",
        )
      }
    >
      {({ isActive: on }) => (
        <>
          {on ? <span aria-hidden="true" className="absolute inset-y-2 left-0 w-[3px] rounded-full bg-primary" /> : null}
          <item.icon className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
          {rail ? null : <span className="truncate">{item.label}</span>}
          {badge ? (
            rail ? (
              <span aria-hidden="true" className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-amber-400 ring-2 ring-sidebar" />
            ) : (
              <span className="ml-auto rounded-md bg-amber-400/15 px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-amber-200">
                {badge}
                <span className="sr-only"> in progress</span>
              </span>
            )
          ) : null}
        </>
      )}
    </NavLink>
  );
}

export function Sidebar({ rail = false, onToggleRail, onNavigate, closed, onToggleSection }: {
  rail?: boolean;
  onToggleRail?: () => void;
  onNavigate?: () => void;
  closed: string[];
  onToggleSection: (section: string) => void;
}) {
  const user = useAuth((s) => s.user);
  const siteOrg = useSite((s) => s.site?.organization?.name);
  const nav = useVisibleNav();
  const badges = useBadges();
  const { pathname } = useLocation();
  const scope = scopeOf(user, siteOrg);
  const [tip, setTip] = React.useState<{ label: string; top: number; left: number } | null>(null);
  React.useEffect(() => setTip(null), [rail, pathname]);

  return (
    <nav className="flex h-full flex-col" aria-label="Admin">
      {/* Brand and scope */}
      <div className={cn("shrink-0 border-b border-white/[0.08] pb-4 pt-5", rail ? "px-3" : "px-5")}>
        <Link to="/" className={cn("flex h-9 items-center rounded-lg text-white outline-none focus-visible:ring-2 focus-visible:ring-primary", rail && "justify-center")} aria-label={rail ? "Home" : undefined}>
          {rail ? <BrandMark className="text-white" iconClassName="text-white" showName={false} /> : <BrandMark className="min-w-0 text-white" iconClassName="text-white" />}
        </Link>
        {rail ? null : (
          <div className="mt-4 flex items-start gap-2.5">
            <Building2 className="mt-0.5 h-4 w-4 shrink-0 text-white/40" aria-hidden="true" />
            <div className="min-w-0 text-sm leading-snug">
              <div className="truncate font-medium text-white" title={scope.org}>{scope.org}</div>
              <div className="truncate text-xs text-white/50" title={scope.access}>{scope.access}</div>
            </div>
          </div>
        )}
      </div>

      {/* Groups */}
      <div className={cn("flex-1 overflow-y-auto py-3 [scrollbar-color:rgb(255_255_255/0.14)_transparent] [scrollbar-width:thin]", rail ? "px-2 [scrollbar-width:none]" : "px-3")} onScroll={() => setTip(null)}>
        {nav.map((group, gi) => {
          const holdsActive = group.items.some((i) => isActive(i.to, pathname));
          const open = !group.section || rail || holdsActive || !closed.includes(group.section);
          const id = `nav-group-${gi}`;
          return (
            <div key={group.section || "top"} className={gi ? (rail ? "mt-2 border-t border-white/[0.08] pt-2" : "mt-3") : undefined}>
              {group.section && !rail ? (
                <button
                  type="button"
                  aria-expanded={open}
                  aria-controls={id}
                  disabled={holdsActive}
                  onClick={() => onToggleSection(group.section)}
                  className="flex h-8 w-full items-center justify-between rounded-lg px-3 text-xs text-white/45 outline-none transition-colors duration-150 hover:text-white/80 focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-default disabled:hover:text-white/45"
                >
                  {group.section}
                  {holdsActive ? null : <ChevronDown aria-hidden="true" className={cn("h-3.5 w-3.5 transition-transform duration-150", !open && "-rotate-90")} />}
                </button>
              ) : null}
              {open ? (
                <div id={id} className="space-y-0.5">
                  {group.items.map((item) => (
                    <Item key={item.to} item={item} rail={rail} badge={badges[item.to] ?? 0} onNavigate={onNavigate} onTip={setTip} />
                  ))}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      {/* Footer: narrow or widen the sidebar (desktop) */}
      {onToggleRail ? (
        <div className={cn("shrink-0 border-t border-white/[0.08] py-3", rail ? "px-2" : "px-3")}>
          <button
            type="button"
            onClick={onToggleRail}
            aria-label={rail ? "Expand sidebar" : "Collapse sidebar"}
            onMouseEnter={(e) => { if (rail) { const r = e.currentTarget.getBoundingClientRect(); setTip({ label: "Expand sidebar", top: r.top + r.height / 2, left: r.right + 12 }); } }}
            onMouseLeave={() => setTip(null)}
            className={cn(
              "flex h-9 items-center gap-3 rounded-xl text-sm text-white/55 outline-none transition-colors duration-150 hover:bg-white/[0.05] hover:text-white focus-visible:ring-2 focus-visible:ring-primary",
              rail ? "mx-auto w-10 justify-center" : "w-full px-3",
            )}
          >
            {rail ? <PanelLeftOpen className="h-[18px] w-[18px]" /> : <><PanelLeftClose className="h-[18px] w-[18px]" /> Collapse</>}
          </button>
        </div>
      ) : null}
      <RailTip tip={tip} />
    </nav>
  );
}

/** The phone and tablet drawer: a Radix dialog, so focus stays inside and Escape closes it. */
export function SidebarDrawer({ open, onOpenChange, returnFocusTo, children }: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  returnFocusTo?: React.RefObject<HTMLElement>;
  children: React.ReactNode;
}) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-[rgb(20_18_14/0.45)] data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0 lg:hidden" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          onCloseAutoFocus={(e) => { e.preventDefault(); returnFocusTo?.current?.focus(); }}
          className="bg-paper-dark fixed inset-y-0 left-0 z-50 w-[min(18rem,85vw)] shadow-tier3 outline-none duration-200 data-[state=closed]:animate-out data-[state=closed]:slide-out-to-left-full data-[state=open]:animate-in data-[state=open]:slide-in-from-left-full lg:hidden"
          style={{ animationTimingFunction: "var(--ease-out-quart)" }}
        >
          <DialogPrimitive.Title className="sr-only">Admin menu</DialogPrimitive.Title>
          <DialogPrimitive.Close className="absolute right-3 top-5 z-10 flex h-9 w-9 items-center justify-center rounded-lg text-white/60 outline-none hover:bg-white/[0.06] hover:text-white focus-visible:ring-2 focus-visible:ring-primary" aria-label="Close menu">
            <X className="h-5 w-5" />
          </DialogPrimitive.Close>
          {children}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
