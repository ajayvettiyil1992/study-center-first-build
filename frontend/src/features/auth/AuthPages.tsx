import { zodResolver } from "@hookform/resolvers/zod";
import { Eye, EyeOff } from "lucide-react";
import * as React from "react";
import { useForm } from "react-hook-form";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { z } from "zod";
import { applyServerErrors, Field, FormError } from "@/components/forms";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/stores/auth";
import { useBranding } from "@/stores/site";
import type { Me } from "@/types/api";
import { BookingStory } from "./BookingStory";
import { HairlineBackdrop } from "@/components/hairline/HairlineBackdrop";
import { GOOGLE_ERRORS, GoogleButton, OrDivider, useGoogleSignIn } from "./GoogleSignIn";

function HallPanel({ fallback }: { fallback: { title: string; body: string } }) {
  // The organization's own words from Site & branding come first; the page's lines are the fallback.
  const brand = useBranding();
  const photo = brand.signin_photo_url;
  const headline = (brand.hero_title ?? "").trim() || fallback.title;
  const body = (brand.tagline ?? "").trim() || fallback.body;
  return (
    <aside className="relative hidden min-h-[38rem] flex-col overflow-hidden rounded-3xl bg-sidebar p-8 text-white lg:col-span-7 lg:flex xl:p-10">
      {photo ? (
        <>
          <img src={photo} alt="" className="absolute inset-0 h-full w-full object-cover opacity-30" />
          <div className="absolute inset-0 bg-gradient-to-b from-sidebar/40 via-sidebar/80 to-sidebar" />
        </>
      ) : null}
      <h2 className="relative max-w-lg text-balance text-[2rem] font-medium leading-[1.1] tracking-[-0.03em]">{headline}</h2>
      <p className="relative mt-2 max-w-md text-pretty text-[15px] leading-relaxed text-white/60">{body}</p>
      <div className="relative mt-8 flex flex-1 items-center justify-center">
        <BookingStory className="h-auto w-full" />
      </div>
    </aside>
  );
}

function AuthShell({ title, description, aside, children, footer }: {
  title: string;
  description: string;
  aside: { title: string; body: string };
  children: React.ReactNode;
  footer: React.ReactNode;
}) {
  const brand = useBranding();
  return (
    <div className="relative isolate overflow-hidden">
    <HairlineBackdrop figure="comb" className="-bottom-56 -left-40 w-[44rem]" />
    <div className="pointer-events-none relative mx-auto grid min-h-[calc(100svh-4rem-1px)] w-full max-w-7xl grid-cols-1 gap-12 px-5 py-10 sm:px-8 lg:grid-cols-12 lg:py-12 [&>aside]:pointer-events-auto">
      <section className="pointer-events-none flex items-center lg:col-span-5">
        <div className="pointer-events-auto w-full max-w-md">
          <h1 className="text-balance text-[2.25rem] font-medium leading-[1.1] tracking-[-0.03em] lg:text-[2.75rem]">{title}</h1>
          <p className="mt-3 text-[15px] text-muted-foreground">{description}</p>
          <div className="mt-8">{children}</div>
          <div className="mt-8 flex flex-wrap items-center justify-between gap-3 border-t border-black/[0.07] pt-5 text-sm text-muted-foreground">
            <p>{footer}</p>
            {brand.support_email ? (
              <a href={`mailto:${brand.support_email}`} className="rounded-md outline-none transition-colors duration-150 hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary">
                Need help?
              </a>
            ) : null}
          </div>
        </div>
      </section>
      <HallPanel fallback={aside} />
    </div>
    </div>
  );
}

/** Password input with a show/hide toggle. */
const PasswordInput = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>((props, ref) => {
  const [show, setShow] = React.useState(false);
  return (
    <div className="relative">
      <Input ref={ref} {...props} type={show ? "text" : "password"} className="pr-12" />
      <button type="button" onClick={() => setShow((v) => !v)} className="absolute right-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground outline-none transition-colors duration-150 hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary" aria-label={show ? "Hide characters" : "Show characters"}>
        {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
      </button>
    </div>
  );
});
PasswordInput.displayName = "PasswordInput";

export function landingFor(user: Me, from?: string) {
  if (from && from !== "/login") return from;
  return user.is_staff_member ? "/admin" : "/account";
}

const loginSchema = z.object({
  email: z.string().email("Enter a valid email"),
  password: z.string().min(1, "Password is required"),
});
type LoginValues = z.infer<typeof loginSchema>;

export function LoginPage() {
  const login = useAuth((s) => s.login);
  const navigate = useNavigate();
  const from = (useLocation().state as { from?: string } | null)?.from;
  const [params] = useSearchParams();
  const googleError = params.get("google_error");
  const [formError, setFormError] = React.useState<string | undefined>(
    googleError ? GOOGLE_ERRORS[googleError] ?? GOOGLE_ERRORS.failed : undefined,
  );
  const google = useGoogleSignIn();
  const form = useForm<LoginValues>({ resolver: zodResolver(loginSchema), defaultValues: { email: "", password: "" } });

  const onSubmit = form.handleSubmit(async (v) => {
    setFormError(undefined);
    try {
      const user = await login(v.email, v.password);
      navigate(landingFor(user, from), { replace: true });
    } catch (e) {
      setFormError(applyServerErrors(form, e, ["email", "password"]));
    }
  });

  const brand = useBranding();
  return (
    <AuthShell
      title={`Sign in to ${brand.name}`}
      description="Use the email you book with"
      aside={{ title: "Seats and spots you can book online", body: "Sign in to see your passes, book a spot or renew a membership." }}
      footer={
        <>
          New here?{" "}
          <Link to="/register" className="font-medium text-foreground underline decoration-black/20 underline-offset-4 transition-colors duration-150 hover:decoration-foreground">
            Create an account
          </Link>
        </>
      }
    >
      {google ? (
        <>
          <GoogleButton label="Continue with Google" next={from && from !== "/login" ? from : undefined} />
          <OrDivider />
        </>
      ) : null}
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        <FormError message={formError} />
        <Field label="Email" htmlFor="email" error={form.formState.errors.email?.message}>
          <Input id="email" type="email" autoComplete="email" {...form.register("email")} aria-invalid={!!form.formState.errors.email} />
        </Field>
        <Field label="Password" htmlFor="password" error={form.formState.errors.password?.message}>
          <PasswordInput id="password" autoComplete="current-password" {...form.register("password")} aria-invalid={!!form.formState.errors.password} />
        </Field>
        <Button type="submit" size="lg" className="mt-2 w-full" disabled={form.formState.isSubmitting}>
          {form.formState.isSubmitting ? "Signing in…" : "Sign in"}
        </Button>
      </form>
    </AuthShell>
  );
}

const registerSchema = z
  .object({
    full_name: z.string().min(2, "Enter your full name").max(150),
    email: z.string().email("Enter a valid email"),
    phone: z.string().max(20).optional(),
    password: z.string().min(8, "At least 8 characters"),
    confirm: z.string(),
  })
  .refine((v) => v.password === v.confirm, { message: "Passwords do not match", path: ["confirm"] });
type RegisterValues = z.infer<typeof registerSchema>;

export function RegisterPage() {
  const register = useAuth((s) => s.register);
  const navigate = useNavigate();
  const [formError, setFormError] = React.useState<string>();
  const google = useGoogleSignIn();
  const form = useForm<RegisterValues>({
    resolver: zodResolver(registerSchema),
    defaultValues: { full_name: "", email: "", phone: "", password: "", confirm: "" },
  });
  const err = form.formState.errors;

  const onSubmit = form.handleSubmit(async ({ confirm: _c, ...v }) => {
    setFormError(undefined);
    try {
      const user = await register(v);
      navigate(landingFor(user), { replace: true });
    } catch (e) {
      setFormError(applyServerErrors(form, e, ["full_name", "email", "phone", "password"]));
    }
  });

  return (
    <AuthShell
      title="Create your account"
      description="Book seats, spots, memberships and events"
      aside={{ title: "Seats and spots you can book online", body: "Create an account to pick an exact spot, pay online and check in with a code." }}
      footer={
        <>
          Already registered?{" "}
          <Link to="/login" className="font-medium text-foreground underline decoration-black/20 underline-offset-4 transition-colors duration-150 hover:decoration-foreground">
            Sign in
          </Link>
        </>
      }
    >
      {google ? (
        <>
          <GoogleButton label="Sign up with Google" />
          <OrDivider />
        </>
      ) : null}
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        <FormError message={formError} />
        <Field label="Full name" htmlFor="full_name" error={err.full_name?.message}>
          <Input id="full_name" autoComplete="name" {...form.register("full_name")} />
        </Field>
        <Field label="Email" htmlFor="remail" error={err.email?.message}>
          <Input id="remail" type="email" autoComplete="email" {...form.register("email")} />
        </Field>
        <Field label="Phone (optional)" htmlFor="phone" error={err.phone?.message}>
          <Input id="phone" type="tel" autoComplete="tel" {...form.register("phone")} />
        </Field>
        <Field label="Password" htmlFor="rpassword" error={err.password?.message}>
          <PasswordInput id="rpassword" autoComplete="new-password" {...form.register("password")} />
        </Field>
        <Field label="Confirm password" htmlFor="confirm" error={err.confirm?.message}>
          <Input id="confirm" type="password" autoComplete="new-password" {...form.register("confirm")} />
        </Field>
        <Button type="submit" size="lg" className="mt-2 w-full" disabled={form.formState.isSubmitting}>
          {form.formState.isSubmitting ? "Creating account…" : "Create account"}
        </Button>
      </form>
    </AuthShell>
  );
}
