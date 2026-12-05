import { Mail, Menu, Phone, X } from "lucide-react";
import * as React from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { BrandMark } from "@/components/brand";
import { Button } from "@/components/ui/button";
import { NotificationBell } from "@/features/account/NotificationBell";
import { useAuth } from "@/stores/auth";
import { useBranding, useSite } from "@/stores/site";
import { cn } from "@/utils/cn";
import { UserMenu } from "./AdminLayout";

const LINKS = [
  { to: "/centers", label: "Venues" },
  { to: "/events", label: "Events" },
  { to: "/about", label: "About" },
];

function navClass({ isActive }: { isActive: boolean }) {
  return cn(
    "rounded-full px-3 py-1.5 text-sm font-medium transition-colors",
    isActive ? "bg-primary/10 text-primary" : "text-muted-foreground hover:bg-muted hover:text-foreground",
  );
}

function SiteFooter() {
  const b = useBranding();
  const orgSite = useSite((s) => s.site?.mode === "organization");
  const status = useAuth((s) => s.status);
  return (
    <footer className="border-t bg-muted/30 pb-24 lg:pb-0">
      <div className="container grid grid-cols-1 gap-10 py-12 sm:grid-cols-2 lg:grid-cols-4">
        <div className="space-y-3 lg:col-span-2">
          <BrandMark />
          <p className="max-w-sm text-sm text-muted-foreground">
            {b.tagline || (orgSite ? "Seats, desks, parking and halls you can book online." : "Find a venue, pick your exact seat or spot and book it in seconds.")}
          </p>
          <div className="space-y-1 text-sm text-muted-foreground">
            {b.support_email ? <a href={`mailto:${b.support_email}`} className="flex items-center gap-2 hover:text-foreground"><Mail className="h-4 w-4" />{b.support_email}</a> : null}
            {b.support_phone ? <a href={`tel:${b.support_phone}`} className="flex items-center gap-2 hover:text-foreground"><Phone className="h-4 w-4" />{b.support_phone}</a> : null}
          </div>
        </div>
        <div>
          <h3 className="mb-3 text-sm font-semibold">Explore</h3>
          <ul className="space-y-2 text-sm text-muted-foreground">
            {LINKS.map((l) => <li key={l.to}><Link to={l.to} className="hover:text-foreground">{l.label}</Link></li>)}
          </ul>
        </div>
        <div>
          <h3 className="mb-3 text-sm font-semibold">Your account</h3>
          <ul className="space-y-2 text-sm text-muted-foreground">
            {status === "authenticated" ? (
              <>
                <li><Link to="/account" className="hover:text-foreground">Dashboard &amp; passes</Link></li>
                <li><Link to="/account/bookings" className="hover:text-foreground">My bookings</Link></li>
                <li><Link to="/account/payments" className="hover:text-foreground">Payments &amp; invoices</Link></li>
              </>
            ) : (
              <>
                <li><Link to="/login" className="hover:text-foreground">Sign in</Link></li>
                <li><Link to="/register" className="hover:text-foreground">Create an account</Link></li>
              </>
            )}
          </ul>
        </div>
      </div>
      <div className="border-t">
        <div className="container flex flex-col items-center justify-between gap-2 py-5 text-xs text-muted-foreground sm:flex-row">
          <span>© {new Date().getFullYear()} {b.name}</span>
          <span>Secure online booking · QR check-in</span>
        </div>
      </div>
    </footer>
  );
}

export function PublicLayout() {
  const status = useAuth((s) => s.status);
  const [open, setOpen] = React.useState(false);
  const location = useLocation();
  React.useEffect(() => setOpen(false), [location.pathname]);

  return (
    <div className="flex min-h-screen flex-col">
      <header className="sticky top-0 z-40 border-b border-border/60 bg-background/75 backdrop-blur-xl supports-[backdrop-filter]:bg-background/60">
        <div className="container flex h-16 items-center gap-4">
          <Link to="/" className="min-w-0 shrink-0">
            <BrandMark />
          </Link>
          <nav className="ml-4 hidden items-center gap-1 md:flex" aria-label="Main">
            {LINKS.map((l) => <NavLink key={l.to} to={l.to} className={navClass}>{l.label}</NavLink>)}
            {status === "authenticated" ? <NavLink to="/account" className={navClass}>My account</NavLink> : null}
          </nav>
          <div className="flex-1" />
          {status === "authenticated" ? (
            <div className="flex items-center gap-1">
              <NotificationBell />
              <UserMenu />
            </div>
          ) : (
            <div className="hidden items-center gap-2 sm:flex">
              <Button variant="ghost" size="sm" asChild><Link to="/login">Sign in</Link></Button>
              <Button size="sm" className="rounded-full px-4" asChild><Link to="/register">Create account</Link></Button>
            </div>
          )}
          <Button variant="ghost" size="icon" className="md:hidden" onClick={() => setOpen((o) => !o)} aria-label={open ? "Close menu" : "Open menu"} aria-expanded={open}>
            {open ? <X /> : <Menu />}
          </Button>
        </div>
        {open ? (
          <div className="border-t bg-background md:hidden">
            <nav className="container flex flex-col gap-1 py-3" aria-label="Mobile">
              {LINKS.map((l) => <NavLink key={l.to} to={l.to} className={navClass}>{l.label}</NavLink>)}
              {status === "authenticated" ? <NavLink to="/account" className={navClass}>My account</NavLink> : null}
              {status !== "authenticated" ? (
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <Button variant="outline" asChild><Link to="/login">Sign in</Link></Button>
                  <Button asChild><Link to="/register">Create account</Link></Button>
                </div>
              ) : null}
            </nav>
          </div>
        ) : null}
      </header>
      <main className="flex-1">
        {/* Re-keyed per page so each screen fades in (the account area animates inside its own layout). */}
        <div key={location.pathname.startsWith("/account") ? "/account" : location.pathname} className="animate-page-in">
          <Outlet />
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
