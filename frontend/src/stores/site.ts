/**
 * Which site the app is running on: the platform's main site or one organization's site
 * (<slug>.platform-domain, a custom domain, or a dedicated install). Loaded once at start-up from
 * `/api/v1/site/`; branding (colour, name, logo) is applied before the first screen renders.
 */
import { create } from "zustand";
import type { BusinessType } from "@/types/api";

export interface SiteBranding {
  name: string;
  tagline: string;
  hero_title: string;
  hero_subtitle: string;
  logo_url: string | null;
  /** A photo of the study hall, shown beside the sign-in form. */
  signin_photo_url?: string | null;
  primary_color: string;
  support_email: string;
  support_phone: string;
}

export interface SiteInfo {
  mode: "platform" | "organization";
  dedicated: boolean;
  organization: { id: string; name: string; slug: string; business_type?: BusinessType } | null;
  branding: SiteBranding;
  primary_url?: string | null;
  platform_domain: string;
  /** Sign in with Google is set up on this platform. */
  google_sign_in?: boolean;
}

type Status = "loading" | "ready" | "unknown" | "unavailable" | "error";

interface SiteState {
  status: Status;
  site: SiteInfo | null;
  load: () => Promise<void>;
}

/** "#1d4ed8" → "221 83% 48%" (the format of the Tailwind colour tokens in index.css). */
export function hexToHslTriplet(hex: string): string | null {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  if (!m) return null;
  const [r, g, b] = m.slice(1).map((x) => parseInt(x, 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60;
  }
  return `${Math.round(h)} ${Math.round(s * 100)}% ${Math.round(l * 100)}%`;
}

export function applyBranding(branding: SiteBranding) {
  const hsl = hexToHslTriplet(branding.primary_color);
  const root = document.documentElement;
  if (hsl) {
    root.style.setProperty("--primary", hsl);
    root.style.setProperty("--ring", hsl);
    root.style.setProperty("--seat-selected", hsl);
  }
  document.title = branding.name;
  if (branding.logo_url) {
    let link = document.querySelector<HTMLLinkElement>("link[rel='icon']");
    if (!link) {
      link = document.createElement("link");
      link.rel = "icon";
      document.head.appendChild(link);
    }
    link.href = branding.logo_url;
  }
}

export const useSite = create<SiteState>((set, get) => ({
  status: "loading",
  site: null,
  async load() {
    if (get().site) return;
    try {
      const res = await fetch("/api/v1/site/", { headers: { Accept: "application/json" } });
      if (res.status === 404) return set({ status: "unknown" });
      if (res.status === 403) return set({ status: "unavailable" });
      if (!res.ok) return set({ status: "error" });
      const site = (await res.json()) as SiteInfo;
      applyBranding(site.branding);
      set({ status: "ready", site });
    } catch {
      set({ status: "error" });
    }
  },
}));

/** Convenience: the branding of the current site (platform defaults before loading). */
export function useBranding(): SiteBranding {
  return (
    useSite((s) => s.site?.branding) ?? {
      name: "Seats and Spots", tagline: "", hero_title: "", hero_subtitle: "", logo_url: null,
      primary_color: "#11105b", support_email: "", support_phone: "",
    }
  );
}
