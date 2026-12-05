import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as React from "react";
import { toast } from "sonner";
import { EmptyState } from "@/components/data-table";
import { Field, FormError } from "@/components/forms";
import { PageHeader } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useOptions } from "@/hooks/useResource";
import { api, ApiError } from "@/services/api";
import { can, useAuth } from "@/stores/auth";
import type { Branch } from "@/types/api";

type Policy = Record<string, number>;

const FIELDS: { key: string; label: string; hint: string; unit: string }[] = [
  { key: "hold_minutes", label: "Checkout hold", hint: "How long seats stay reserved while a customer pays", unit: "minutes" },
  { key: "slot_minutes", label: "Start-time step", hint: "Hourly bookings start on these boundaries", unit: "minutes" },
  { key: "min_duration_minutes", label: "Minimum booking", hint: "Shortest hourly booking", unit: "minutes" },
  { key: "max_advance_days", label: "Book ahead", hint: "How far in advance customers may book", unit: "days" },
  { key: "free_cancellation_hours", label: "Free cancellation", hint: "Full refund when cancelled at least this long before the start", unit: "hours" },
  { key: "late_cancellation_refund_percent", label: "Late cancellation refund", hint: "Refund when cancelled later than that (but before the start)", unit: "%" },
  { key: "max_seats_per_booking", label: "Seats per booking", hint: "Largest group in one booking", unit: "seats" },
  { key: "max_recurrence", label: "Repeat limit", hint: "Most weekly or daily repeats in one booking", unit: "times" },
  { key: "checkin_early_minutes", label: "Early check-in", hint: "Check-in opens this long before the start", unit: "minutes" },
];

export function SettingsPage() {
  const user = useAuth((s) => s.user);
  const qc = useQueryClient();
  const branches = useOptions<Branch>("branches");
  const editable = (branches.data ?? []).filter((b) => can(user, "settings.manage", { branchId: b.id, orgId: b.organization }));
  const [branchId, setBranchId] = React.useState("");
  React.useEffect(() => { if (!branchId && editable[0]) setBranchId(editable[0].id); }, [editable, branchId]);
  const q = useQuery({ queryKey: ["booking-policy", branchId], queryFn: () => api.get<{ policy: Policy; defaults: Policy }>(`/branches/${branchId}/booking-policy/`), enabled: !!branchId });
  const [draft, setDraft] = React.useState<Policy>({});
  const [err, setErr] = React.useState<string>();
  React.useEffect(() => { if (q.data) setDraft(q.data.policy); }, [q.data]);
  const save = async () => {
    setErr(undefined);
    try {
      await api.put(`/branches/${branchId}/booking-policy/`, { policy: draft });
      toast.success("Booking policy saved");
      qc.invalidateQueries({ queryKey: ["booking-policy", branchId] });
    } catch (e) {
      setErr(e instanceof ApiError ? e.summary : "Could not save");
    }
  };
  return (
    <>
      <PageHeader title="Settings" crumbs={[{ label: "Admin", to: "/admin" }, { label: "Settings" }]} />
      {!editable.length && !branches.isLoading ? <Card><EmptyState title="No branches to configure" description="You need settings permission for a branch." /></Card> : (
        <Card className="max-w-3xl">
          <CardHeader>
            <CardTitle className="text-base">Booking policy</CardTitle>
            <CardDescription>Rules the booking engine applies at this branch. Changes apply to new bookings and cancellations.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <Select className="max-w-xs" value={branchId} onChange={(e) => setBranchId(e.target.value)} aria-label="Branch">{editable.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>
            <FormError message={err} />
            {q.isLoading ? <Skeleton className="h-60" /> : (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                {FIELDS.map((f) => (
                  <Field key={f.key} label={`${f.label} (${f.unit})`} hint={`${f.hint}. Default ${q.data?.defaults[f.key] ?? "—"}.`}>
                    <Input type="number" min={0} value={draft[f.key] ?? ""} onChange={(e) => setDraft({ ...draft, [f.key]: Math.max(0, Math.round(Number(e.target.value))) })} />
                  </Field>
                ))}
              </div>
            )}
            <div className="flex gap-2"><Button onClick={save} disabled={!branchId}>Save policy</Button><Button variant="ghost" onClick={() => q.data && setDraft(q.data.defaults)}>Reset to defaults</Button></div>
          </CardContent>
        </Card>
      )}
    </>
  );
}
