import { zodResolver } from "@hookform/resolvers/zod";
import { ArrowRight, Check, Eye, EyeOff } from "lucide-react";
import { BrandMark } from "@/components/brand";
import { useBranding } from "@/stores/site";
import * as React from "react";
import { useForm } from "react-hook-form";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { z } from "zod";
import { applyServerErrors, Field, FormError } from "@/components/forms";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/stores/auth";
import type { Me } from "@/types/api";

const PERKS = ["Live seat availability in real time", "Instant QR check-in at reception", "Flexible hourly, daily and monthly passes"];

function AuthShell({ title, description, children, footer }: { title: string; description: string; children: React.ReactNode; footer: React.ReactNode }) {
  const brand = useBranding();
  return (
    <div className="grid min-h-[calc(100vh-4rem)] lg:grid-cols-2">
      <aside className="relative hidden overflow-hidden bg-gradient-to-br from-primary via-primary to-slate-900 px-12 py-14 text-white lg:flex lg:flex-col">
        <div className="bg-dots pointer-events-none absolute inset-0 opacity-40 [--primary:0_0%_100%]" aria-hidden="true" />
        <div className="pointer-events-none absolute -right-20 top-10 h-80 w-80 animate-blob rounded-full bg-sky-400/30 blur-3xl" aria-hidden="true" />
        <div className="pointer-events-none absolute -bottom-24 left-10 h-96 w-96 animate-blob rounded-full bg-violet-500/30 blur-3xl [animation-delay:-7s]" aria-hidden="true" />
        <div className="relative flex items-center gap-3 text-lg font-semibold">
          <span className="flex h-11 w-11 items-center justify-center rounded-full bg-white/15"><BrandMark showName={false} iconClassName="h-6 w-6 text-white" /></span>
          {brand.name}
        </div>
        <div className="stagger-in relative my-auto max-w-lg space-y-6 py-10">
          <h2 className="text-5xl font-bold leading-[1.05] tracking-display">Your seat is waiting.</h2>
          <p className="text-lg text-white/80">{brand.tagline || "Quiet study spaces, exact-seat booking and instant check-in, all in one place."}</p>
          <ul className="stagger-in space-y-3">
            {PERKS.map((p) => (
              <li key={p} className="flex items-center gap-3 rounded-full border border-white/15 bg-white/10 px-4 py-2.5 font-medium backdrop-blur transition-colors hover:bg-white/15">
                <span className="flex h-6 w-6 items-center justify-center rounded-full bg-emerald-400 text-slate-900"><Check className="h-4 w-4" /></span>
                {p}
              </li>
            ))}
          </ul>
          <div className="animate-float rounded-3xl border border-white/15 bg-white/10 p-4 backdrop-blur" aria-hidden="true">
            <div className="mb-3 flex items-center justify-between text-xs font-semibold uppercase tracking-[0.12em]">
              <span className="flex items-center gap-2"><span className="relative flex h-2 w-2"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-300 opacity-75" /><span className="relative h-2 w-2 rounded-full bg-emerald-400" /></span> Live seat map</span>
              <span className="normal-case tracking-normal text-white/70">Silent hall</span>
            </div>
            <div className="grid grid-cols-4 gap-2 text-center text-sm font-semibold">
              <span className="rounded-full border border-emerald-300/60 bg-emerald-500/30 py-2">A1</span>
              <span className="animate-ring-pulse rounded-full border border-white/60 bg-white/30 py-2 [--primary:0_0%_100%]">A2</span>
              <span className="animate-pulse rounded-full border border-dashed border-amber-300/80 bg-amber-400/30 py-2">B1</span>
              <span className="rounded-full border border-white/10 bg-white/5 py-2 text-white/50">B2</span>
            </div>
          </div>
        </div>
        <p className="relative text-sm text-white/60">© {new Date().getFullYear()} {brand.name}</p>
      </aside>
      <div className="flex items-center justify-center px-4 py-12 sm:px-8">
        <div className="w-full max-w-md animate-fade-up rounded-3xl border bg-card p-7 shadow-tier2 [animation-delay:120ms] sm:p-9">
          <div className="mb-7 space-y-1.5">
            <BrandMark showName={false} className="mb-4 lg:hidden" iconClassName="h-9 w-9" />
            <h1 className="text-3xl font-bold tracking-headline">{title}</h1>
            <p className="text-[15px] text-muted-foreground">{description}</p>
          </div>
          <div className="space-y-5">
            {children}
            <p className="text-center text-sm text-muted-foreground">{footer}</p>
          </div>
        </div>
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
      <button type="button" onClick={() => setShow((v) => !v)} className="absolute right-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground" aria-label={show ? "Hide characters" : "Show characters"}>
        {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
      </button>
    </div>
  );
});
PasswordInput.displayName = "PasswordInput";

function landingFor(user: Me, from?: string) {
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
  const [formError, setFormError] = React.useState<string>();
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

  return (
    <AuthShell
      title="Welcome back"
      description="Sign in to book and manage your seats."
      footer={
        <>
          New here?{" "}
          <Link to="/register" className="font-medium text-primary hover:underline">
            Create an account
          </Link>
        </>
      }
    >
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        <FormError message={formError} />
        <Field label="Email" htmlFor="email" error={form.formState.errors.email?.message}>
          <Input id="email" type="email" autoComplete="email" {...form.register("email")} aria-invalid={!!form.formState.errors.email} />
        </Field>
        <Field label="Password" htmlFor="password" error={form.formState.errors.password?.message}>
          <PasswordInput id="password" autoComplete="current-password" {...form.register("password")} aria-invalid={!!form.formState.errors.password} />
        </Field>
        <Button type="submit" size="lg" className="w-full shadow-tier2" disabled={form.formState.isSubmitting}>
          {form.formState.isSubmitting ? "Signing in…" : <>Sign in <ArrowRight /></>}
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
      description="Book study seats, memberships and events."
      footer={
        <>
          Already registered?{" "}
          <Link to="/login" className="font-medium text-primary hover:underline">
            Sign in
          </Link>
        </>
      }
    >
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
        <Button type="submit" size="lg" className="w-full shadow-tier2" disabled={form.formState.isSubmitting}>
          {form.formState.isSubmitting ? "Creating account…" : <>Create account <ArrowRight /></>}
        </Button>
      </form>
    </AuthShell>
  );
}
