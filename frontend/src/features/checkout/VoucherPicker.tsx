import { Check, TicketPercent } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { QuoteVoucher } from "@/types/domain";
import { cn } from "@/utils/cn";
import { formatDate, formatMoney } from "@/utils/format";

function offerText(v: QuoteVoucher, currency: string) {
  const off = v.discount_type === "percent" ? `${Number(v.value)}% off` : `${formatMoney(v.value, currency)} off`;
  return v.max_discount && v.discount_type === "percent" ? `${off}, up to ${formatMoney(v.max_discount, currency)}` : off;
}

/**
 * Vouchers the customer can use on this order (from the quote), best saving first. One applies at a time;
 * applying another replaces it.
 */
export function VoucherPicker({ vouchers, applied, currency, onApply, onRemove, compact }: {
  vouchers: QuoteVoucher[] | undefined;
  applied: string;
  currency: string;
  onApply: (code: string) => void;
  onRemove: () => void;
  compact?: boolean;
}) {
  if (!vouchers?.length) return null;
  return (
    <div className="space-y-2" data-testid="vouchers">
      <p className="flex items-center gap-1.5 text-sm font-medium"><TicketPercent className="h-4 w-4 text-primary" /> {vouchers.length === 1 ? "A voucher for you" : `${vouchers.length} vouchers for you`}</p>
      <ul className="space-y-2">
        {vouchers.map((v) => {
          const on = applied.toUpperCase() === v.code;
          return (
            <li key={v.code} className={cn("flex items-center gap-3 rounded-2xl border border-dashed px-3 py-2.5 transition-colors", on ? "border-primary bg-primary/5" : "bg-card")}>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="font-mono text-sm font-semibold">{v.code}</span>
                  <span className="text-xs text-muted-foreground">{offerText(v, currency)}</span>
                </div>
                {!compact && v.description ? <p className="truncate text-xs text-muted-foreground">{v.description}</p> : null}
                <p className="text-xs">
                  <span className="font-medium text-emerald-700">Save {formatMoney(v.discount, currency)}</span>
                  {v.valid_until ? <span className="text-muted-foreground"> · until {formatDate(v.valid_until)}</span> : null}
                </p>
              </div>
              {on ? (
                <Button type="button" size="sm" variant="ghost" onClick={onRemove} aria-label={`Remove ${v.code}`}><Check /> Applied</Button>
              ) : (
                <Button type="button" size="sm" variant="outline" onClick={() => onApply(v.code)}>Apply</Button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
