import { useQuery } from "@tanstack/react-query";
import { Bell } from "lucide-react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { api } from "@/services/api";
import { useAuth } from "@/stores/auth";

export function useUnreadCount() {
  const status = useAuth((s) => s.status);
  return useQuery({ queryKey: ["my-notifications", "unread"], queryFn: () => api.get<{ unread: number }>("/my/notifications/unread-count/"), enabled: status === "authenticated", refetchInterval: 60_000 });
}

export function NotificationBell() {
  const unread = useUnreadCount();
  const n = unread.data?.unread ?? 0;
  return (
    <Button variant="ghost" size="icon" className="rounded-full bg-muted/60 hover:bg-muted" asChild aria-label={n ? `${n} unread notifications` : "Notifications"}>
      <Link to="/account/notifications" className="relative">
        <Bell className={n ? "origin-top animate-wiggle" : undefined} />
        {n ? <span className="absolute right-1 top-1 flex animate-pop h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-semibold text-white">{n > 9 ? "9+" : n}</span> : null}
      </Link>
    </Button>
  );
}
