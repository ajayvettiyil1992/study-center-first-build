import { useQuery } from "@tanstack/react-query";
import { Armchair, Check, Loader2, Sparkles } from "lucide-react";
import * as React from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { Field } from "@/components/forms";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useCheckout } from "@/features/checkout/useCheckout";
import { api, ApiError } from "@/services/api";
import { useAuth } from "@/stores/auth";
import type { Membership, MembershipPlan } from "@/types/domain";
import { formatMoney, todayIn } from "@/utils/format";

const PERIOD: Record<MembershipPlan["duration_unit"], string> = { day: "day", week: "week", month: "month", quarter: "quarter", halfyear: "half year" };

function perks(p: MembershipPlan): string[] {
  const out = [p.seat_mode === "assigned" ? "Your own reserved seat for the whole period" : "Book any free seat by the hour at no charge"];
  if (p.seat_category_name) out.push(`${p.seat_category_name} seats`);
  if (p.hours_quota) out.push(`${p.hours_quota} hours per period`);
  if (p.daily_hours_limit) out.push(`Up to ${p.daily_hours_limit} hours a day`);
  if (p.max_pause_days) out.push(`Pause for up to ${p.max_pause_days} days`);
  return out;
}

export function BranchPlans({ branchId, timezone }: { branchId: string; timezone: string }) {
  const plans = useQuery({ queryKey: ["public-plans", branchId], queryFn: () => api.get<MembershipPlan[]>("/public/membership-plans/", { branch: branchId }, false) });
  const [chosen, setChosen] = React.useState<MembershipPlan | null>(null);
  if (!plans.data?.length) return null;
  return (
    <div className="space-y-3">
      <h2 className="text-2xl font-medium tracking-headline">Memberships</h2>
      <div data-reveal-stagger className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {plans.data.map((p) => (
          <Card key={p.id} className="flex flex-col rounded-2xl shadow-sm transition-shadow hover:shadow-md">
            <CardHeader className="pb-2">
              <div className="flex items-center justify-between">
                <CardTitle className="text-base">{p.name}</CardTitle>
                {p.seat_mode === "assigned" ? <Badge><Armchair className="mr-1 h-3 w-3" /> Reserved seat</Badge> : <Badge variant="secondary">Flexible</Badge>}
              </div>
              <CardDescription>{p.description}</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-1 flex-col justify-between gap-3">
              <ul className="space-y-1 text-sm">{perks(p).map((x) => <li key={x} className="flex gap-2"><Check className="mt-0.5 h-4 w-4 text-emerald-600" />{x}</li>)}</ul>
              <div className="flex items-end justify-between">
                <div><span className="text-xl font-semibold">{formatMoney(p.total, p.currency)}</span><span className="text-sm text-muted-foreground"> / {p.duration_count > 1 ? `${p.duration_count} ` : ""}{PERIOD[p.duration_unit]}{p.duration_count > 1 ? "s" : ""}</span></div>
                <Button size="sm" onClick={() => setChosen(p)}>Choose</Button>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
      <PurchaseDialog plan={chosen} branchId={branchId} timezone={timezone} onClose={() => setChosen(null)} />
    </div>
  );
}

function PurchaseDialog({ plan, branchId, timezone, onClose }: { plan: MembershipPlan | null; branchId: string; timezone: string; onClose: () => void }) {
  const status = useAuth((s) => s.status);
  const navigate = useNavigate();
  const location = useLocation();
  const [start, setStart] = React.useState(todayIn(timezone));
  const [busy, setBusy] = React.useState(false);
  const { pay, dialog } = useCheckout();
  const buy = async () => {
    if (!plan) return;
    if (status !== "authenticated") {
      navigate("/login", { state: { from: location.pathname } });
      return;
    }
    setBusy(true);
    try {
      const m = await api.post<Membership>("/my/memberships/", { plan: plan.id, branch: branchId, start_date: start });
      if (m.status === "pending_payment") {
        const p = await pay("membership", m.id);
        if (p?.status === "captured") toast.success("Welcome! Your membership is active.");
        else toast.info("Your membership is reserved for a few minutes. Complete the payment from your account.");
      } else toast.success("Your membership is active.");
      navigate("/account/memberships");
    } catch (e) {
      toast.error(e instanceof ApiError ? e.summary : "Could not start the membership");
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Dialog open={!!plan} onOpenChange={(o) => !o && onClose()}>
        <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>{plan?.name}</DialogTitle>
            <DialogDescription>{plan?.seat_mode === "assigned" ? "A free seat is reserved for you for the whole period. You'll see its number before paying." : "Book seats by the hour at no charge while your membership is active."}</DialogDescription>
          </DialogHeader>
          <Field label="Start date" htmlFor="m-start"><Input id="m-start" type="date" min={todayIn(timezone)} value={start} onChange={(e) => setStart(e.target.value)} /></Field>
          <DialogFooter>
            <Button onClick={buy} disabled={busy}>{busy ? <Loader2 className="animate-spin" /> : <Sparkles />} {status === "authenticated" ? `Continue · ${plan ? formatMoney(plan.total, plan.currency) : ""}` : "Sign in to continue"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {dialog}
    </>
  );
}
