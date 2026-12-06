import { zodResolver } from "@hookform/resolvers/zod";
import * as React from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { applyServerErrors, Field, FormError } from "@/components/forms";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ShieldCheck } from "lucide-react";
import { Avatar } from "@/components/page";
import { AccountHeading } from "@/layouts/AccountLayout";
import { api } from "@/services/api";
import { formatDate } from "@/utils/format";
import { useAuth } from "@/stores/auth";

const profileSchema = z.object({ full_name: z.string().min(2).max(150), phone: z.string().max(20) });
const passwordSchema = z
  .object({ current_password: z.string(), new_password: z.string().min(8, "At least 8 characters"), confirm: z.string() })
  .refine((v) => v.new_password === v.confirm, { path: ["confirm"], message: "Passwords do not match" });

export function ProfilePage() {
  const { user, reloadMe } = useAuth();
  const [profileError, setProfileError] = React.useState<string>();
  const [pwError, setPwError] = React.useState<string>();
  const profile = useForm<z.infer<typeof profileSchema>>({
    resolver: zodResolver(profileSchema),
    values: { full_name: user?.full_name ?? "", phone: user?.phone ?? "" },
  });
  const pw = useForm<z.infer<typeof passwordSchema>>({
    resolver: zodResolver(passwordSchema),
    defaultValues: { current_password: "", new_password: "", confirm: "" },
  });

  const saveProfile = profile.handleSubmit(async (v) => {
    try {
      await api.patch("/auth/me/", v);
      await reloadMe();
      toast.success("Profile saved");
    } catch (e) {
      setProfileError(applyServerErrors(profile, e, ["full_name", "phone"]));
    }
  });
  // Someone who has only signed in with Google has no password yet: they set one, with no current one to give.
  const hasPassword = user?.has_password !== false;
  const savePw = pw.handleSubmit(async ({ confirm: _c, ...v }) => {
    if (hasPassword && !v.current_password) {
      pw.setError("current_password", { message: "Required" });
      return;
    }
    try {
      await api.post("/auth/change-password/", v);
      pw.reset();
      if (!hasPassword) await reloadMe();
      toast.success(hasPassword ? "Password changed" : "Password set");
    } catch (e) {
      setPwError(applyServerErrors(pw, e, ["current_password", "new_password"]));
    }
  });

  return (
    <div>
      <AccountHeading title="Profile" description="Your personal details and sign-in security." />
      <Card className="mb-6 flex flex-wrap items-center gap-5 p-6">
        <Avatar name={user?.full_name ?? ""} className="h-16 w-16 bg-primary text-xl text-white" />
        <div className="min-w-0 flex-1">
          <div className="text-xl font-medium tracking-headline">{user?.full_name}</div>
          <div className="text-sm text-muted-foreground">{user?.email}{user?.phone ? ` · ${user.phone}` : ""}</div>
        </div>
        {user?.date_joined ? <span className="rounded-full bg-muted px-3 py-1 text-sm text-muted-foreground">Member since {formatDate(user.date_joined)}</span> : null}
      </Card>
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <Card>
          <CardHeader><CardTitle className="text-lg">Personal details</CardTitle><CardDescription>Email identifies your account and can't be changed here.</CardDescription></CardHeader>
          <CardContent>
            <form onSubmit={saveProfile} className="space-y-4" noValidate>
              <FormError message={profileError} />
              <Field label="Email"><Input value={user?.email ?? ""} disabled /></Field>
              <Field label="Full name" error={profile.formState.errors.full_name?.message}><Input {...profile.register("full_name")} /></Field>
              <Field label="Phone" error={profile.formState.errors.phone?.message}><Input {...profile.register("phone")} /></Field>
              <Button type="submit" disabled={profile.formState.isSubmitting}>Save changes</Button>
            </form>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-2 text-lg"><ShieldCheck className="h-5 w-5 text-primary" /> {hasPassword ? "Change password" : "Set a password"}</CardTitle><CardDescription>{hasPassword ? "Use at least 8 characters." : "You sign in with Google. Add a password to also sign in with your email. Use at least 8 characters."}</CardDescription></CardHeader>
          <CardContent>
            <form onSubmit={savePw} className="space-y-4" noValidate>
              <FormError message={pwError} />
              {hasPassword ? <Field label="Current password" error={pw.formState.errors.current_password?.message}><Input type="password" autoComplete="current-password" {...pw.register("current_password")} /></Field> : null}
              <Field label="New password" error={pw.formState.errors.new_password?.message}><Input type="password" autoComplete="new-password" {...pw.register("new_password")} /></Field>
              <Field label="Confirm new password" error={pw.formState.errors.confirm?.message}><Input type="password" autoComplete="new-password" {...pw.register("confirm")} /></Field>
              <Button type="submit" variant="outline" disabled={pw.formState.isSubmitting}>{hasPassword ? "Update password" : "Set password"}</Button>
            </form>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
