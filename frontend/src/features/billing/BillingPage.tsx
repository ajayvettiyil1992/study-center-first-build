import { useQuery } from "@tanstack/react-query";
import { Building, Lock, SquareParking, Users } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { EmptyState } from "@/components/data-table";
import { PageHeader, StatusBadge } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useOptions } from "@/hooks/useResource";
import { ApiError } from "@/services/api";
import { useAuth } from "@/stores/auth";
import type { Organization } from "@/types/api";
import { cn } from "@/utils/cn";
import { formatMoney } from "@/utils/format";
import { AllowedUsersDialog } from "./AllowedUsersDialog";
import {
  type Access,
  type BillingSpace,
  type BillingTerms,
  billingApi,
  type FeeEntry,
  type FeeModel,
  MODEL_LABEL,
  monthLabel,
  useBillingSpaces,
  useSetPlan,
} from "./api";

const pct = (v: string) => `${Number(v).toLocaleString("en-IN", { maximumFractionDigits: 2 })}%`;

/** What each model costs, in the tenant's own terms. */
function modelCost(model: FeeModel, t: BillingTerms): string {
  if (model === "revenue_share") {
    return t.tenant_kind === "individual"
      ? `${pct(t.platform_gateway_rate)} of what customers pay`
      : `${pct(t.platform_gateway_rate)} of payments through the platform's Razorpay, ${pct(t.own_gateway_rate)} through your own account or at the desk`;
  }
  if (model === "subscription") return `${formatMoney(t.subscription_amount, t.currency)} a month, whatever the bookings`;
  return `${formatMoney(t.per_user_amount, t.currency)} a month for each customer who booked`;
}

/**
 * The organisation's side of platform billing: the fee model of each branch and parking area, who may book a
 * space whose subscription is open to a list, this month so far, and past statements.
 */
export function BillingPage() {
  const user = useAuth((s) => s.user);
  const orgs = useOptions<Organization>("organizations", {}, !!user?.is_superuser);
  const [orgId, setOrgId] = React.useState<string>("");
  const org = user?.is_superuser ? orgId || orgs.data?.[0]?.id : undefined;
  const spaces = useBillingSpaces(org);
  const data = spaces.data;
  const [listing, setListing] = React.useState<BillingSpace | null>(null);

  return (
    <>
      <PageHeader
        title="Plan & billing"
        description={data?.organization.tenant_kind === "individual"
          ? "You set the price of each spot. The platform keeps a share of what customers pay, billed once a month."
          : "Choose how each branch and parking area pays for the platform. Fees come out of your revenue; customers pay your prices."}
        crumbs={[{ label: "Admin", to: "/admin" }, { label: "Plan & billing" }]}
        actions={user?.is_superuser && orgs.data?.length ? (
          <Select className="w-64" value={org ?? ""} onChange={(e) => setOrgId(e.target.value)} aria-label="Organization">
            {orgs.data.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </Select>
        ) : null}
      />
      {spaces.isLoading ? <Skeleton className="h-80" /> : spaces.error ? (
        <Card><EmptyState title="Billing is not available" description={spaces.error instanceof ApiError ? spaces.error.summary : undefined} /></Card>
      ) : data ? (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
          <div className="space-y-6">
            <SpacesCard data={data} onList={setListing} />
            <Statements organization={data.organization.id} />
          </div>
          <div className="space-y-6">
            <TermsCard terms={data.terms} />
            <ThisMonth organization={data.organization.id} />
          </div>
        </div>
      ) : null}
      <AllowedUsersDialog space={listing} canManage={!!data?.can_manage} onOpenChange={(o) => !o && setListing(null)} />
    </>
  );
}

function SpacesCard({ data, onList }: { data: { terms: BillingTerms; can_manage: boolean; spaces: BillingSpace[] }; onList: (s: BillingSpace) => void }) {
  const setPlan = useSetPlan();
  const allowed = data.terms.effective_models;
  const individual = data.terms.tenant_kind === "individual";

  const save = (s: BillingSpace, model: FeeModel | null, access: Access = s.access) =>
    setPlan.mutate({ branch: s.branch, room: s.room, model, access }, {
      onSuccess: () => toast.success("Saved"),
      onError: (e) => toast.error(e instanceof ApiError ? e.summary : "Could not save"),
    });

  if (!data.spaces.length) return <Card><EmptyState title="No branches yet" description="Add a branch first; its pricing model is chosen here." /></Card>;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">Branches and parking</CardTitle>
        <CardDescription>{individual ? "Every space pays a share of revenue." : "A parking area follows its branch unless you give it a model of its own."}</CardDescription>
      </CardHeader>
      <CardContent className="p-0">
        <div className="divide-y">
          {data.spaces.map((s) => {
            const parking = s.kind === "parking";
            const editable = data.can_manage && !individual;
            const subscription = s.effective_model === "subscription";
            const ownListed = s.model === "subscription" && s.access === "listed";
            return (
              // The controls sit in the same fixed columns on every row, so they line up; only the name is
              // indented under its branch. On a narrow card they drop below the name instead of squeezing it.
              <div key={`${s.branch}-${s.room ?? ""}`} className={cn("flex flex-col gap-3 px-6 py-4 2xl:flex-row 2xl:items-center 2xl:gap-4", parking && "bg-muted/30")}>
                <div className={cn("flex min-w-0 flex-1 items-center gap-3", parking && "pl-6")}>
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                    {parking ? <SquareParking className="h-4 w-4" /> : <Building className="h-4 w-4" />}
                  </span>
                  <div className="min-w-0">
                    <div className="truncate font-medium">{parking ? s.room_name : s.branch_name}</div>
                    <div className="truncate text-xs text-muted-foreground">{modelCost(s.effective_model, data.terms)}</div>
                  </div>
                </div>
                <div className="grid shrink-0 grid-cols-1 gap-2 sm:grid-cols-[13rem_10rem_8rem] sm:items-center sm:gap-3 sm:pl-12 2xl:pl-0">
                <Select className="h-9 w-full text-sm" disabled={!editable || setPlan.isPending} aria-label={`Pricing model for ${parking ? s.room_name : s.branch_name}`}
                  value={parking ? s.model ?? "" : s.effective_model}
                  onChange={(e) => save(s, (e.target.value || null) as FeeModel | null, "public")}>
                  {parking ? <option value="">Same as branch</option> : null}
                  {(Object.keys(MODEL_LABEL) as FeeModel[]).filter((m) => allowed.includes(m) || m === s.effective_model).map((m) => (
                    <option key={m} value={m}>{MODEL_LABEL[m]}</option>
                  ))}
                </Select>
                {s.model === "subscription" ? (
                  <Select className="h-9 w-full text-sm" disabled={!editable || setPlan.isPending} aria-label="Who can book" value={s.access}
                    onChange={(e) => save(s, "subscription", e.target.value as Access)}>
                    <option value="public">Anyone</option>
                    <option value="listed">Listed people</option>
                  </Select>
                ) : subscription && parking ? <span className="px-1 text-xs text-muted-foreground">Same access as branch</span> : <span className="hidden sm:block" />}
                {ownListed ? (
                  <Button variant="outline" size="sm" className="w-full" onClick={() => onList(s)}><Users /> {s.allowed_count} {s.allowed_count === 1 ? "person" : "people"}</Button>
                ) : <span className="hidden sm:block" />}
                </div>
              </div>
            );
          })}
        </div>
        <p className="flex items-start gap-2 border-t px-6 py-4 text-xs text-muted-foreground">
          <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          A subscription space open to listed people is hidden from everyone else: it does not appear in search, and its booking page answers "not found".
        </p>
      </CardContent>
    </Card>
  );
}

function TermsCard({ terms }: { terms: BillingTerms }) {
  const rows: [string, string][] = terms.tenant_kind === "individual"
    ? [["Share of revenue", pct(terms.platform_gateway_rate)]]
    : [
      ["Through the platform's Razorpay", pct(terms.platform_gateway_rate)],
      ["Through your own Razorpay or at the desk", pct(terms.own_gateway_rate)],
      ...(terms.effective_models.includes("subscription") ? [["Subscription, per space a month", formatMoney(terms.subscription_amount, terms.currency)] as [string, string]] : []),
      ...(terms.effective_models.includes("per_user") ? [["Per customer a month", formatMoney(terms.per_user_amount, terms.currency)] as [string, string]] : []),
    ];
  return (
    <Card>
      <CardHeader className="pb-3"><CardTitle className="text-base">Your rates</CardTitle><CardDescription>Set by the platform. Ask us to change them.</CardDescription></CardHeader>
      <CardContent>
        <dl className="space-y-2 text-sm">
          {rows.map(([k, v]) => <div key={k} className="flex justify-between gap-4"><dt className="text-muted-foreground">{k}</dt><dd className="font-medium tabular-nums">{v}</dd></div>)}
        </dl>
      </CardContent>
    </Card>
  );
}

function EntryRows({ entries, currency }: { entries: FeeEntry[]; currency: string }) {
  if (!entries.length) return <p className="text-sm text-muted-foreground">Nothing yet.</p>;
  return (
    <ul className="divide-y text-sm">
      {entries.map((e) => (
        <li key={e.id} className="flex items-start justify-between gap-3 py-2">
          <div className="min-w-0"><div className="truncate">{e.description}</div>{e.branch_name ? <div className="truncate text-xs text-muted-foreground">{e.branch_name}{e.room_name ? ` · ${e.room_name}` : ""}</div> : null}</div>
          <span className={cn("shrink-0 tabular-nums", Number(e.amount) < 0 && "text-emerald-700")}>{formatMoney(e.amount, currency)}</span>
        </li>
      ))}
    </ul>
  );
}

function ThisMonth({ organization }: { organization: string }) {
  const q = useQuery({ queryKey: ["billing", "estimate", organization], queryFn: () => billingApi.estimate(organization) });
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">{q.data ? monthLabel(q.data.month) : "This month"} so far</CardTitle>
        <CardDescription>Becomes your statement when the month ends</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {q.isLoading ? <Skeleton className="h-24" /> : q.data ? (
          <>
            <p className="text-3xl font-medium tabular-nums">{formatMoney(q.data.total, q.data.currency)}</p>
            <div className="max-h-80 overflow-y-auto"><EntryRows entries={q.data.entries} currency={q.data.currency} /></div>
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}

function Statements({ organization }: { organization: string }) {
  const q = useQuery({ queryKey: ["billing", "statements", organization], queryFn: () => billingApi.statements({ organization, ordering: "-month" }) });
  const [open, setOpen] = React.useState<string | null>(null);
  return (
    <Card>
      <CardHeader className="pb-2"><CardTitle className="text-lg">Statements</CardTitle></CardHeader>
      <CardContent className="p-0">
        {q.isLoading ? <Skeleton className="m-6 h-20" /> : !q.data?.results.length ? (
          <p className="px-6 pb-6 text-sm text-muted-foreground">No statements yet. The first one is made when this month ends.</p>
        ) : (
          <div className="divide-y">
            {q.data.results.map((s) => (
              <button key={s.id} type="button" onClick={() => setOpen(s.id)} className="flex w-full items-center justify-between gap-4 px-6 py-3 text-left text-sm hover:bg-muted/40">
                <span className="font-medium">{monthLabel(s.month)}</span>
                <span className="flex items-center gap-4"><span className="tabular-nums">{formatMoney(s.total, s.currency)}</span><StatusBadge status={s.status} /></span>
              </button>
            ))}
          </div>
        )}
      </CardContent>
      <StatementDialog id={open} onOpenChange={(o) => !o && setOpen(null)} />
    </Card>
  );
}

export function StatementDialog({ id, onOpenChange, actions }: { id: string | null; onOpenChange: (o: boolean) => void; actions?: (s: { id: string; status: string }) => React.ReactNode }) {
  const q = useQuery({ queryKey: ["billing", "statement", id], queryFn: () => billingApi.statement(id!), enabled: !!id });
  const s = q.data;
  return (
    <Dialog open={!!id} onOpenChange={onOpenChange}>
      <DialogContent size="lg">
        <DialogHeader><DialogTitle>{s ? `${s.organization_name}: ${monthLabel(s.month)}` : "Statement"}</DialogTitle></DialogHeader>
        {!s ? <Skeleton className="h-40" /> : (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <p className="text-3xl font-medium tabular-nums">{formatMoney(s.total, s.currency)}</p>
              <StatusBadge status={s.status} />
            </div>
            {s.note ? <p className="text-sm text-muted-foreground">{s.note}</p> : null}
            <div className="max-h-96 overflow-y-auto"><EntryRows entries={s.entries} currency={s.currency} /></div>
            {actions ? <div className="flex flex-wrap justify-end gap-2 border-t pt-4">{actions(s)}</div> : null}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
