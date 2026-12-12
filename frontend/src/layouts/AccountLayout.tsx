import type * as React from "react";
import { Bell, Bookmark, Building2, CalendarDays, CalendarPlus, CreditCard, LayoutDashboard, LifeBuoy, User, UserSquare2 } from "lucide-react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import { useUnreadCount } from "@/features/account/NotificationBell";
import { cn } from "@/utils/cn";

const ITEMS = [
  { to: "/account", label: "Dashboard", icon: LayoutDashboard, end: true },
  { to: "/account/book", label: "New booking", icon: CalendarPlus },
  { to: "/account/bookings", label: "My bookings", icon: Bookmark },
  { to: "/account/memberships", label: "Memberships", icon: UserSquare2 },
  { to: "/account/events", label: "My events", icon: CalendarDays },
  { to: "/account/payments", label: "Payments", icon: CreditCard },
  { to: "/account/notifications", label: "Notifications", icon: Bell, badge: true },
  { to: "/account/organisation", label: "Organisation", icon: Building2 },
  { to: "/account/support", label: "Support", icon: LifeBuoy },
  { to: "/account/profile", label: "Profile", icon: User },
];

/** Customer account shell: sidebar card on desktop, scrollable pill bar on mobile (Stitch account designs). */
export function AccountLayout() {
  const unread = useUnreadCount().data?.unread ?? 0;
  const { pathname } = useLocation();
  return (
    <div className="container grid grid-cols-1 gap-6 py-8 lg:grid-cols-[17rem_minmax(0,1fr)] lg:gap-8 lg:py-10">
      <aside className="lg:sticky lg:top-24 lg:self-start">
        <nav aria-label="Account" className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 lg:mx-0 lg:flex-col lg:gap-1 lg:rounded-3xl lg:border lg:bg-card lg:p-3 lg:shadow-tier1">
          {ITEMS.map((i) => (
            <NavLink
              key={i.to}
              to={i.to}
              end={i.end}
              className={({ isActive }) =>
                cn(
                  "flex shrink-0 items-center gap-3 rounded-full px-4 py-2.5 text-sm font-medium transition-colors duration-150 lg:text-[15px]",
                  isActive ? "bg-primary/10 text-primary" : "bg-card text-muted-foreground hover:bg-muted hover:text-foreground lg:bg-transparent",
                )
              }
            >
              <i.icon className="h-[18px] w-[18px]" />
              <span className="flex-1 whitespace-nowrap">{i.label}</span>
              {i.badge && unread ? <span className="rounded-full bg-destructive px-1.5 text-[10px] font-semibold text-white">{unread > 9 ? "9+" : unread}</span> : null}
            </NavLink>
          ))}
        </nav>
      </aside>
      <div key={pathname} className="min-w-0 animate-page-in">
        <Outlet />
      </div>
    </div>
  );
}

/** Account page heading (title + subtitle + optional action). */
export function AccountHeading({ title, description, action }: { title: string; description?: string; action?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="text-3xl font-medium tracking-headline sm:text-4xl">{title}</h1>
        {description ? <p className="mt-1.5 text-[15px] text-muted-foreground">{description}</p> : null}
      </div>
      {action}
    </div>
  );
}
