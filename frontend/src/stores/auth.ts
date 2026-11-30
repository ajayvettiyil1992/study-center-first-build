import { create } from "zustand";
import { api, bindTokenAccessors, refreshAccessToken } from "@/services/api";
import type { Me } from "@/types/api";

type Status = "idle" | "loading" | "authenticated" | "anonymous";

interface AuthState {
  status: Status;
  accessToken: string | null;
  user: Me | null;
  bootstrap: () => Promise<void>;
  login: (email: string, password: string) => Promise<Me>;
  register: (data: { email: string; full_name: string; phone?: string; password: string }) => Promise<Me>;
  logout: () => Promise<void>;
  reloadMe: () => Promise<void>;
}

export const useAuth = create<AuthState>((set, get) => ({
  status: "idle",
  accessToken: null,
  user: null,

  async bootstrap() {
    if (get().status !== "idle") return;
    set({ status: "loading" });
    const access = await refreshAccessToken();
    if (!access) {
      set({ status: "anonymous", user: null, accessToken: null });
      return;
    }
    try {
      const user = await api.get<Me>("/auth/me/");
      set({ status: "authenticated", user });
    } catch {
      set({ status: "anonymous", user: null, accessToken: null });
    }
  },

  async login(email, password) {
    const res = await api.post<{ access: string; user: Me }>("/auth/login/", { email, password }, false);
    set({ accessToken: res.access, user: res.user, status: "authenticated" });
    return res.user;
  },

  async register(data) {
    const res = await api.post<{ access: string; user: Me }>("/auth/register/", data, false);
    set({ accessToken: res.access, user: res.user, status: "authenticated" });
    return res.user;
  },

  async logout() {
    try {
      await api.post("/auth/logout/", undefined, false);
    } finally {
      set({ accessToken: null, user: null, status: "anonymous" });
    }
  },

  async reloadMe() {
    const user = await api.get<Me>("/auth/me/");
    set({ user });
  },
}));

bindTokenAccessors({
  get: () => useAuth.getState().accessToken,
  set: (token) => useAuth.setState({ accessToken: token }),
  onSessionExpired: () => useAuth.setState({ accessToken: null, user: null, status: "anonymous" }),
});

/**
 * UI-only permission hint (navigation, button visibility). The API re-checks every action.
 * With `branchId`, an org-wide grant or a grant on that branch counts.
 */
export function can(user: Me | null, permission: string, opts: { orgId?: string; branchId?: string } = {}): boolean {
  if (!user) return false;
  if (user.is_superuser) return true;
  return user.assignments.some((a) => {
    if (!a.permissions.includes(permission)) return false;
    if (opts.orgId && a.organization.id !== opts.orgId) return false;
    if (opts.branchId && a.branch && a.branch.id !== opts.branchId) return false;
    return true;
  });
}

/** True when the user holds the permission org-wide (needed for org-level actions such as creating branches). */
export function canOrgWide(user: Me | null, permission: string, orgId?: string): boolean {
  if (!user) return false;
  if (user.is_superuser) return true;
  return user.assignments.some(
    (a) => !a.branch && a.permissions.includes(permission) && (!orgId || a.organization.id === orgId),
  );
}
