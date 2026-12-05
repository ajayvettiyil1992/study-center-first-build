import { CornerDownLeft, ExternalLink, LayoutDashboard, LayoutPanelLeft, LogOut, Menu, Search, User as UserIcon } from "lucide-react";
import * as React from "react";
import { Link, Outlet, useLocation, useNavigate } from "react-router-dom";
import { Avatar } from "@/components/page";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { NotificationBell } from "@/features/account/NotificationBell";
import { useAuth } from "@/stores/auth";
import { cn } from "@/utils/cn";
import type { NavItem } from "./nav";
import { Sidebar, SidebarDrawer, useSidebarPrefs, useVisibleNav } from "./Sidebar";

/** Top-bar "jump to" search over the admin screens (Ctrl/⌘ + K). */
function JumpSearch() {
  const nav = useVisibleNav();
  const navigate = useNavigate();
  const [q, setQ] = React.useState("");
  const [open, setOpen] = React.useState(false);
  const [active, setActive] = React.useState(0);
  const ref = React.useRef<HTMLInputElement>(null);
  const all = React.useMemo(() => nav.flatMap((g) => g.items.map((i) => ({ ...i, section: g.section || "General" }))), [nav]);
  const term = q.trim().toLowerCase();
  const results: (NavItem & { section: string })[] = term
    ? all.filter((i) => `${i.label} ${i.section} ${i.keywords ?? ""}`.toLowerCase().includes(term)).slice(0, 8)
    : all.slice(0, 8);

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        ref.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  React.useEffect(() => setActive(0), [q]);

  const go = (to: string) => {
    navigate(to);
    setQ("");
    setOpen(false);
    ref.current?.blur();
  };
  return (
    <div className="relative w-full max-w-md">
      <Search className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
      <input
        ref={ref}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 120)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, results.length - 1)); }
          if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
          if (e.key === "Enter" && results[active]) go(results[active].to);
          if (e.key === "Escape") ref.current?.blur();
        }}
        placeholder="Jump to a screen…"
        aria-label="Jump to a screen"
        role="combobox"
        aria-expanded={open}
        aria-controls="jump-results"
        className="h-11 w-full rounded-full border border-input bg-muted/60 pl-11 pr-16 text-sm placeholder:text-muted-foreground focus:border-primary focus:bg-card focus:outline-none focus:ring-[3px] focus:ring-primary/15"
      />
      <kbd className="pointer-events-none absolute right-4 top-1/2 hidden -translate-y-1/2 rounded-md border bg-card px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground sm:block">Ctrl K</kbd>
      {open && results.length ? (
        <ul id="jump-results" role="listbox" className="absolute left-0 right-0 top-full z-50 mt-2 overflow-hidden rounded-2xl border bg-card p-1.5 shadow-tier3">
          {results.map((r, i) => (
            <li key={r.to} role="option" aria-selected={i === active}>
              <button
                type="button"
                onMouseDown={(e) => { e.preventDefault(); go(r.to); }}
                onMouseEnter={() => setActive(i)}
                className={cn("flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm", i === active ? "bg-primary/10 text-primary" : "hover:bg-muted")}
              >
                <r.icon className="h-4 w-4" />
                <span className="flex-1 font-medium">{r.label}</span>
                <span className="text-xs text-muted-foreground">{r.section}</span>
                {i === active ? <CornerDownLeft className="h-3.5 w-3.5" /> : null}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function UserMenu() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  if (!user) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button className="flex items-center gap-2.5 rounded-full p-1 pr-2 text-left transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/25">
          <Avatar name={user.full_name} className="h-9 w-9 bg-primary text-white" />
          <span className="hidden max-w-[160px] leading-tight sm:block">
            <span className="block truncate text-sm font-semibold">{user.full_name}</span>
            <span className="block truncate text-xs text-muted-foreground">{user.is_superuser ? "Platform admin" : user.is_staff_member ? user.assignments[0]?.role_name ?? "Staff" : "Member"}</span>
          </span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuLabel>
          <div className="truncate">{user.full_name}</div>
          <div className="truncate text-xs font-normal text-muted-foreground">{user.email}</div>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => navigate("/account")}>
          <LayoutDashboard /> My account
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => navigate("/account/profile")}>
          <UserIcon /> Profile
        </DropdownMenuItem>
        {user.is_staff_member ? (
          <DropdownMenuItem onSelect={() => navigate("/admin")}>
            <LayoutPanelLeft /> Admin dashboard
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={async () => {
            await logout();
            navigate("/login");
          }}
        >
          <LogOut /> Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function AdminLayout() {
  const [open, setOpen] = React.useState(false);
  const [prefs, setPrefs] = useSidebarPrefs();
  const menuButton = React.useRef<HTMLButtonElement>(null);
  const location = useLocation();
  React.useEffect(() => setOpen(false), [location.pathname]);
  const toggleSection = (section: string) =>
    setPrefs((p) => ({ ...p, closed: p.closed.includes(section) ? p.closed.filter((x) => x !== section) : [...p.closed, section] }));
  return (
    <div className="flex min-h-screen bg-background">
      <aside className={cn("bg-paper-dark sticky top-0 hidden h-screen shrink-0 lg:block", prefs.rail ? "w-[4.5rem]" : "w-[16.5rem]")}>
        <Sidebar
          rail={prefs.rail}
          onToggleRail={() => setPrefs((p) => ({ ...p, rail: !p.rail }))}
          closed={prefs.closed}
          onToggleSection={toggleSection}
        />
      </aside>
      <SidebarDrawer open={open} onOpenChange={setOpen} returnFocusTo={menuButton}>
        <Sidebar onNavigate={() => setOpen(false)} closed={prefs.closed} onToggleSection={toggleSection} />
      </SidebarDrawer>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-16 items-center gap-3 border-b border-border/60 bg-background/80 px-4 backdrop-blur-xl sm:px-6">
          <Button ref={menuButton} variant="ghost" size="icon" className="lg:hidden" onClick={() => setOpen(true)} aria-label="Open menu">
            <Menu />
          </Button>
          <JumpSearch />
          <div className="flex-1" />
          <Button variant="ghost" size="sm" className="hidden md:inline-flex" asChild>
            <Link to="/" target="_blank" rel="noreferrer"><ExternalLink /> View site</Link>
          </Button>
          <NotificationBell />
          <UserMenu />
        </header>
        <main key={location.pathname} className="mx-auto w-full max-w-[90rem] flex-1 animate-page-in px-4 py-7 sm:px-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
