import * as React from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { useAuth } from "@/stores/auth";
import { useSite } from "@/stores/site";
import type { Me } from "@/types/api";

/** What the sign-in page says when the Google flow comes back with `?google_error=`. */
export const GOOGLE_ERRORS: Record<string, string> = {
  cancelled: "Google sign-in was cancelled.",
  expired: "Google sign-in took too long or was opened in another browser. Try again.",
  email_unverified: "Your Google account's email isn't verified, so it can't be used to sign in here.",
  account_disabled: "This account is disabled. Contact the venue for help.",
  not_configured: "Google sign-in isn't available on this site yet.",
  invalid_token: "Google sign-in couldn't be confirmed. Try again.",
  exchange_failed: "Google didn't respond. Try again in a moment.",
  failed: "Google sign-in didn't work. Try again.",
};

export function useGoogleSignIn() {
  return useSite((s) => !!s.site?.google_sign_in);
}

/** Google's own "G", as its branding guidelines ask for on sign-in buttons. */
function GoogleMark() {
  return (
    <svg viewBox="0 0 48 48" className="h-[18px] w-[18px]" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

/**
 * Sends the browser to Google (a full page load: the server runs the OAuth flow and comes back to
 * `/auth/complete` with the session cookie set). `next` is where to land afterwards.
 */
export function GoogleButton({ label, next }: { label: string; next?: string }) {
  const [going, setGoing] = React.useState(false);
  const go = () => {
    setGoing(true);
    const q = next ? `?${new URLSearchParams({ next })}` : "";
    window.location.assign(`/api/v1/auth/google/start/${q}`);
  };
  return (
    <button
      type="button"
      onClick={go}
      disabled={going}
      className="flex h-11 w-full items-center justify-center gap-3 rounded-full border border-black/[0.12] bg-white px-5 text-[15px] font-medium text-foreground outline-none transition-colors duration-150 hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-70"
    >
      {going ? <Loader2 className="h-[18px] w-[18px] animate-spin text-muted-foreground" /> : <GoogleMark />}
      {label}
    </button>
  );
}

/** The line between the Google button and the email form. */
export function OrDivider() {
  return (
    <div className="my-6 flex items-center gap-4 text-sm text-muted-foreground" role="separator">
      <span className="h-px flex-1 bg-black/[0.08]" />
      or use your email
      <span className="h-px flex-1 bg-black/[0.08]" />
    </div>
  );
}

/** `/auth/complete`: the Google flow lands here with the refresh cookie set; pick up the session. */
export function AuthCompletePage({ landing }: { landing: (user: Me, from?: string) => string }) {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const status = useAuth((s) => s.status);
  const user = useAuth((s) => s.user);
  const bootstrap = useAuth((s) => s.bootstrap);

  React.useEffect(() => { void bootstrap(); }, [bootstrap]);
  React.useEffect(() => {
    if (status === "authenticated" && user) navigate(landing(user, params.get("next") || undefined), { replace: true });
    if (status === "anonymous") navigate("/login?google_error=failed", { replace: true });
  }, [status, user, params, navigate, landing]);

  return (
    <div className="flex min-h-[60svh] items-center justify-center gap-3 text-sm text-muted-foreground" role="status">
      <Loader2 className="h-4 w-4 animate-spin" /> Signing you in…
    </div>
  );
}
