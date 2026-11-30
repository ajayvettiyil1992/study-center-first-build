import { Loader2 } from "lucide-react";
import * as React from "react";
import { Navigate, useLocation } from "react-router-dom";
import { useAuth } from "@/stores/auth";

function FullPageSpinner() {
  return (
    <div className="flex min-h-screen items-center justify-center text-muted-foreground">
      <Loader2 className="h-6 w-6 animate-spin" aria-label="Loading" />
    </div>
  );
}

export function RequireAuth({ children }: { children: React.ReactNode }) {
  const status = useAuth((s) => s.status);
  const location = useLocation();
  if (status === "idle" || status === "loading") return <FullPageSpinner />;
  if (status === "anonymous") return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  return <>{children}</>;
}

export function RequireStaff({ children }: { children: React.ReactNode }) {
  const user = useAuth((s) => s.user);
  return (
    <RequireAuth>
      {user && !user.is_staff_member ? <Navigate to="/account" replace /> : children}
    </RequireAuth>
  );
}
