/**
 * Payment checkout for any payable (booking, membership, event registration).
 *
 * The browser never sends an amount: the server creates the order from the payable, the gateway
 * collects the money, and the server verifies the gateway's signature before confirming anything.
 * With Razorpay keys configured the real Razorpay Checkout opens; in development the server's
 * simulated gateway is used through a small dialog that exercises the same verification path.
 */
import { CreditCard, Loader2, ShieldCheck, XCircle } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, ApiError } from "@/services/api";
import { useSite } from "@/stores/site";
import type { Checkout, Payment } from "@/types/domain";
import { formatMoney } from "@/utils/format";

export type PayableKind = "booking" | "membership" | "event_registration";

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => { open: () => void; on: (event: string, cb: (r: unknown) => void) => void };
  }
}

function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`) && window.Razorpay) return resolve();
    const s = document.createElement("script");
    s.src = src;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("Could not load the payment window. Check your connection."));
    document.body.appendChild(s);
  });
}

async function verify(order_id: string, payment_id: string, signature: string) {
  return api.post<Payment>("/payments/verify/", { order_id, payment_id, signature });
}

export function useCheckout() {
  const [sim, setSim] = React.useState<{ checkout: Checkout; resolve: (p: Payment | null) => void } | null>(null);
  const [busy, setBusy] = React.useState(false);

  const pay = React.useCallback(async (kind: PayableKind, id: string): Promise<Payment | null> => {
    let checkout: Checkout;
    try {
      checkout = await api.post<Checkout>("/payments/orders/", { kind, id });
    } catch (e) {
      toast.error(e instanceof ApiError ? e.summary : "Could not start the payment.");
      return null;
    }
    if (checkout.gateway === "simulated") {
      return new Promise((resolve) => setSim({ checkout, resolve }));
    }
    await loadScript(checkout.checkout_script ?? "https://checkout.razorpay.com/v1/checkout.js");
    return new Promise((resolve) => {
      const rz = new window.Razorpay!({
        key: checkout.key_id,
        order_id: checkout.order_id,
        amount: checkout.amount,
        currency: checkout.currency,
        name: checkout.name,
        description: checkout.description,
        prefill: checkout.prefill,
        theme: { color: useSite.getState().site?.branding.primary_color ?? "#2b36ff" }, // the organization's brand colour
        handler: async (r: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }) => {
          try {
            resolve(await verify(r.razorpay_order_id, r.razorpay_payment_id, r.razorpay_signature));
          } catch (e) {
            toast.error(e instanceof ApiError ? e.summary : "The payment could not be verified.");
            resolve(null);
          }
        },
        modal: { ondismiss: () => resolve(null) },
      });
      rz.on("payment.failed", () => toast.error("The payment failed. You can try again."));
      rz.open();
    });
  }, []);

  const finishSim = async (outcome: "success" | "failure") => {
    if (!sim) return;
    setBusy(true);
    try {
      const r = await api.post<{ order_id: string; payment_id: string; signature: string; status?: string }>(
        "/payments/simulate/", { order_id: sim.checkout.order_id, outcome },
      );
      if (outcome === "failure") {
        toast.error("Payment declined (simulated).");
        sim.resolve(null);
      } else {
        sim.resolve(await verify(r.order_id, r.payment_id, r.signature));
      }
    } catch (e) {
      toast.error(e instanceof ApiError ? e.summary : "Payment failed.");
      sim.resolve(null);
    } finally {
      setBusy(false);
      setSim(null);
    }
  };

  const dialog = (
    <Dialog open={!!sim} onOpenChange={(o) => { if (!o && sim && !busy) { sim.resolve(null); setSim(null); } }}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><CreditCard className="h-5 w-5" /> Test payment</DialogTitle>
          <DialogDescription>
            No payment gateway keys are configured, so this development checkout stands in for Razorpay. The server verifies a signed result exactly as it would for a real payment.
          </DialogDescription>
        </DialogHeader>
        {sim ? (
          <div className="rounded-2xl border bg-muted/40 p-3 text-sm">
            <div className="font-medium">{sim.checkout.description}</div>
            <div className="mt-1 text-2xl font-medium">{formatMoney(sim.checkout.amount / 100, sim.checkout.currency)}</div>
            <div className="mt-1 text-xs text-muted-foreground">Order {sim.checkout.order_id}</div>
          </div>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={() => finishSim("failure")} disabled={busy}><XCircle /> Decline</Button>
          <Button onClick={() => finishSim("success")} disabled={busy} data-testid="sim-pay">
            {busy ? <Loader2 className="animate-spin" /> : <ShieldCheck />} Pay now
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  return { pay, dialog };
}
