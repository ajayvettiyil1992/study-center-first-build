import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { Field } from "@/components/forms";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/services/api";
import { billingApi, type BillingTerms, type FeeModel, MODEL_LABEL, useInvalidateBilling } from "./api";

type Form = Pick<BillingTerms, "platform_gateway_rate" | "own_gateway_rate" | "subscription_amount" | "per_user_amount" | "allowed_models" | "notes">;

/** The super admin's deal with one tenant: rates, amounts and the models it may choose. */
export function TermsDialog({ org, onOpenChange }: { org: { id: string; name: string } | null; onOpenChange: (o: boolean) => void }) {
  const q = useQuery({ queryKey: ["billing", "terms", org?.id], queryFn: () => billingApi.terms(org!.id), enabled: !!org });
  const invalidate = useInvalidateBilling();
  const [v, setV] = React.useState<Form | null>(null);
  const [errors, setErrors] = React.useState<Record<string, string[]>>({});
  const [saving, setSaving] = React.useState(false);
  React.useEffect(() => { if (q.data) setV({ ...q.data }); setErrors({}); }, [q.data]);
  const individual = q.data?.tenant_kind === "individual";

  const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement>) => setV((cur) => cur && { ...cur, [k]: e.target.value });
  const toggle = (m: FeeModel) => setV((cur) => cur && {
    ...cur, allowed_models: cur.allowed_models.includes(m) ? cur.allowed_models.filter((x) => x !== m) : [...cur.allowed_models, m],
  });

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!org || !v) return;
    setSaving(true);
    try {
      await billingApi.saveTerms(org.id, v);
      invalidate();
      toast.success("Terms saved");
      onOpenChange(false);
    } catch (err) {
      if (err instanceof ApiError) { setErrors(err.fields); toast.error(err.summary); } else toast.error("Could not save");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={!!org} onOpenChange={onOpenChange}>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>Billing terms: {org?.name}</DialogTitle>
          <DialogDescription>{individual
            ? "A private individual pays a share of what customers pay through the platform."
            : "The rates this organisation pays, and the models it may pick for each branch and parking area."}</DialogDescription>
        </DialogHeader>
        {!v ? <Skeleton className="h-48" /> : (
          <form onSubmit={save} className="space-y-4" noValidate>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label={individual ? "Share of revenue (%)" : "Through the platform's Razorpay (%)"} error={errors.platform_gateway_rate?.[0]}>
                <Input type="number" step="0.01" min="0" max="100" value={v.platform_gateway_rate} onChange={set("platform_gateway_rate")} />
              </Field>
              {individual ? null : (
                <>
                  <Field label="Through its own Razorpay or the desk (%)" error={errors.own_gateway_rate?.[0]}>
                    <Input type="number" step="0.01" min="0" max="100" value={v.own_gateway_rate} onChange={set("own_gateway_rate")} />
                  </Field>
                  <Field label="Subscription, per space a month (₹)" error={errors.subscription_amount?.[0]}>
                    <Input type="number" step="0.01" min="0" value={v.subscription_amount} onChange={set("subscription_amount")} />
                  </Field>
                  <Field label="Per customer a month (₹)" error={errors.per_user_amount?.[0]}>
                    <Input type="number" step="0.01" min="0" value={v.per_user_amount} onChange={set("per_user_amount")} />
                  </Field>
                </>
              )}
            </div>
            {individual ? null : (
              <fieldset className="space-y-2">
                <legend className="text-sm font-medium">Models it may choose</legend>
                <div className="flex flex-wrap gap-2">
                  {(Object.keys(MODEL_LABEL) as FeeModel[]).map((m) => {
                    const on = v.allowed_models.includes(m);
                    return (
                      <button key={m} type="button" aria-pressed={on} onClick={() => toggle(m)}
                        className={`rounded-full border px-3 py-1.5 text-sm ${on ? "border-primary bg-primary/10 text-primary" : "text-muted-foreground"}`}>
                        {MODEL_LABEL[m]}
                      </button>
                    );
                  })}
                </div>
                {errors.allowed_models ? <p className="text-xs text-destructive">Choose at least one model.</p> : null}
              </fieldset>
            )}
            <Field label="Note" hint="Only platform administrators see this"><Input value={v.notes} maxLength={255} onChange={set("notes")} /></Field>
            <DialogFooter><Button type="submit" disabled={saving}>{saving ? <Loader2 className="animate-spin" /> : null} Save terms</Button></DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
