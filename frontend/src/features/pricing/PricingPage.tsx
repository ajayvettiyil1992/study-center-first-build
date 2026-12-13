import { Pencil, Plus, Trash2 } from "lucide-react";
import * as React from "react";
import { useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { DataTable, SearchInput, useTableState } from "@/components/data-table";
import { Field, FormError } from "@/components/forms";
import { PageHeader, Toolbar } from "@/components/page";
import { Tabs } from "@/components/tabs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input, Select } from "@/components/ui/input";
import { useList, useOptions, useRemove, useSave } from "@/hooks/useResource";
import { ApiError } from "@/services/api";
import type { Branch, Floor, Organization, Room, SeatCategory } from "@/types/api";
import type { PricingRule, PromoCode } from "@/types/domain";
import { formatDate, formatDateTime, formatMoney, titleCase } from "@/utils/format";
import { PARKING_CATEGORIES } from "@/editor/types";
import { BOOKING_UNITS, UNIT_LABEL, UNIT_NOUN } from "@/utils/units";

type SpaceKind = "seats" | "parking";

type Values = Record<string, string | boolean>;

function useForm<T extends Values>(initial: T) {
  const [v, setV] = React.useState<T>(initial);
  const set = (k: keyof T) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setV((cur) => ({ ...cur, [k]: e.target.type === "checkbox" ? (e.target as HTMLInputElement).checked : e.target.value }));
  return { v, set, setV };
}

const nullIfBlank = (x: string | boolean) => (x === "" ? null : x);

function errorText(e: unknown) {
  return e instanceof ApiError ? e.summary : "Could not save";
}

function RuleForm({ initial, kind: startKind, onDone }: { initial?: PricingRule; kind?: SpaceKind; onDone: () => void }) {
  const orgs = useOptions<Organization>("organizations");
  const { v, set, setV } = useForm({
    space_kind: initial?.space_kind ?? startKind ?? "seats",
    organization: initial?.organization ?? "", branch: initial?.branch ?? "", floor: initial?.floor ?? "", room: initial?.room ?? "",
    seat_category: initial?.seat_category ?? "", tier: initial?.tier ?? "", name: initial?.name ?? "",
    duration_unit: initial?.duration_unit ?? "hour", price: initial?.price ?? "", tax_percent: initial?.tax_percent ?? "0",
    currency: initial?.currency ?? "INR", priority: String(initial?.priority ?? 0), is_active: initial?.is_active ?? true,
    valid_from: initial?.valid_from ?? "", valid_until: initial?.valid_until ?? "",
  });
  const branches = useOptions<Branch>("branches", { organization: (v.organization as string) || undefined }, !!v.organization);
  const floors = useOptions<Floor>("floors", { branch: (v.branch as string) || undefined }, !!v.branch);
  const rooms = useOptions<Room>("rooms", { branch: (v.branch as string) || undefined, floor: (v.floor as string) || undefined }, !!v.branch);
  const cats = useOptions<SeatCategory>("seat-categories");
  const parking = v.space_kind === "parking";
  // Seats and parking bays are priced separately: the room and category lists only offer the chosen kind.
  const roomChoices = rooms.data?.filter((r) => (r.category === "parking") === parking);
  const catChoices = cats.data?.filter((c) => (!c.organization || c.organization === v.organization) && PARKING_CATEGORIES.has(c.code) === parking);
  const setKind = (k: SpaceKind) => setV((c) => ({ ...c, space_kind: k, room: "", seat_category: "", tier: "" }));
  const save = useSave<PricingRule>("pricing-rules");
  const [err, setErr] = React.useState<string>();
  const onlyOrg = orgs.data?.length === 1 ? orgs.data[0].id : "";
  React.useEffect(() => {
    if (onlyOrg) setV((c) => (c.organization ? c : { ...c, organization: onlyOrg }));
  }, [onlyOrg, setV]);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const data = { ...v, branch: nullIfBlank(v.branch), floor: nullIfBlank(v.floor), room: nullIfBlank(v.room), seat_category: nullIfBlank(v.seat_category), valid_from: nullIfBlank(v.valid_from), valid_until: nullIfBlank(v.valid_until), priority: Number(v.priority) };
      await save.mutateAsync({ id: initial?.id, data: data as never });
      toast.success("Price saved");
      onDone();
    } catch (x) {
      setErr(errorText(x));
    }
  };
  return (
    <form onSubmit={submit} className="space-y-3">
      <FormError message={err} />
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-sm font-medium">Price for</span>
        <div className="flex gap-1 rounded-full bg-muted p-1 text-sm font-medium" role="radiogroup" aria-label="Price for">
          {(["seats", "parking"] as const).map((k) => (
            <button key={k} type="button" role="radio" aria-checked={v.space_kind === k} disabled={!!initial} onClick={() => setKind(k)}
              className={`rounded-full px-4 py-1.5 transition-colors ${v.space_kind === k ? "bg-card text-foreground shadow-tier1" : "text-muted-foreground hover:text-foreground"} disabled:cursor-not-allowed`}>
              {k === "seats" ? "Seats" : "Parking bays"}
            </button>
          ))}
        </div>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Name"><Input value={v.name as string} onChange={set("name")} placeholder={parking ? "Car parking, hourly" : "Standard hourly"} required /></Field>
        <Field label="Organization"><Select value={v.organization as string} onChange={set("organization")} disabled={!!initial}><option value="">Select…</option>{orgs.data?.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</Select></Field>
        <Field label="Branch" hint="Empty = all branches"><Select value={v.branch as string} onChange={(e) => setV((c) => ({ ...c, branch: e.target.value, floor: "", room: "" }))}><option value="">All branches</option>{branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>
        <Field label="Floor" hint="Empty = all floors"><Select value={v.floor as string} onChange={(e) => setV((c) => ({ ...c, floor: e.target.value, room: "" }))} disabled={!v.branch}><option value="">All floors</option>{floors.data?.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</Select></Field>
        <Field label={parking ? "Parking area" : "Room"} hint={parking ? "Empty = all parking areas" : "Empty = all rooms"}><Select value={v.room as string} onChange={set("room")} disabled={!v.branch}><option value="">{parking ? "All parking areas" : "All rooms"}</option>{roomChoices?.map((r) => <option key={r.id} value={r.id}>{r.number} · {r.name}</option>)}</Select></Field>
        <Field label={parking ? "Vehicle" : "Seat category"}><Select value={v.seat_category as string} onChange={set("seat_category")}><option value="">{parking ? "Any vehicle" : "Any category"}</option>{catChoices?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
        {parking ? null : <Field label="Tier"><Select value={v.tier as string} onChange={set("tier")}><option value="">Any tier</option><option value="standard">Standard</option><option value="premium">Premium</option></Select></Field>}
        <Field label="Per"><Select value={v.duration_unit as string} onChange={set("duration_unit")}>{BOOKING_UNITS.map((u) => <option key={u} value={u}>{UNIT_LABEL[u]} (per {UNIT_NOUN[u]})</option>)}</Select></Field>
        <Field label="Price"><Input type="number" step="0.01" min="0" value={v.price as string} onChange={set("price")} required /></Field>
        <Field label="Tax %"><Input type="number" step="0.01" min="0" max="100" value={v.tax_percent as string} onChange={set("tax_percent")} /></Field>
        <Field label="Currency"><Input value={v.currency as string} onChange={set("currency")} maxLength={3} /></Field>
        <Field label="Priority" hint="Breaks ties between equally specific rules"><Input type="number" value={v.priority as string} onChange={set("priority")} /></Field>
        <Field label="Active"><label className="flex h-9 items-center gap-2 text-sm"><input type="checkbox" checked={v.is_active as boolean} onChange={set("is_active")} /> Rule is active</label></Field>
        <Field label="Valid from"><Input type="date" value={v.valid_from as string} onChange={set("valid_from")} /></Field>
        <Field label="Valid until"><Input type="date" value={v.valid_until as string} onChange={set("valid_until")} /></Field>
      </div>
      <p className="text-xs text-muted-foreground">
        {parking
          ? "Parking bays use parking prices only, never seat prices. The most specific matching price wins: parking area, then vehicle, then branch."
          : "Seats use seat prices only, never parking prices. The most specific matching price wins: room, then floor, then seat category, then tier, then branch. A floor only shows the booking types it offers (set on the Floors page)."}
      </p>
      <DialogFooter><Button type="submit" disabled={save.isPending}>Save</Button></DialogFooter>
    </form>
  );
}

function PromoForm({ initial, onDone }: { initial?: PromoCode; onDone: () => void }) {
  const orgs = useOptions<Organization>("organizations");
  const { v, set, setV } = useForm({
    organization: initial?.organization ?? "", branch: initial?.branch ?? "",
    code: initial?.code ?? "", description: initial?.description ?? "", discount_type: initial?.discount_type ?? "percent",
    value: initial?.value ?? "", max_discount: initial?.max_discount ?? "", min_subtotal: initial?.min_subtotal ?? "",
    valid_from: initial?.valid_from?.slice(0, 16) ?? "", valid_until: initial?.valid_until?.slice(0, 16) ?? "",
    max_redemptions: initial?.max_redemptions?.toString() ?? "", per_user_limit: initial?.per_user_limit?.toString() ?? "1",
    is_active: initial?.is_active ?? true,
  });
  const branches = useOptions<Branch>("branches", { organization: (v.organization as string) || undefined }, !!v.organization);
  const save = useSave<PromoCode>("promo-codes");
  const onlyOrg = orgs.data?.length === 1 ? orgs.data[0].id : "";
  React.useEffect(() => {
    if (onlyOrg) setV((c) => (c.organization ? c : { ...c, organization: onlyOrg }));
  }, [onlyOrg, setV]);
  const [err, setErr] = React.useState<string>();
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const iso = (s: string | boolean) => (s ? new Date(s as string).toISOString() : null);
    try {
      await save.mutateAsync({ id: initial?.id, data: {
        ...v, branch: nullIfBlank(v.branch), max_discount: nullIfBlank(v.max_discount), min_subtotal: nullIfBlank(v.min_subtotal),
        max_redemptions: v.max_redemptions ? Number(v.max_redemptions) : null, per_user_limit: v.per_user_limit ? Number(v.per_user_limit) : null,
        valid_from: iso(v.valid_from), valid_until: iso(v.valid_until),
      } as never });
      toast.success("Promo code saved");
      onDone();
    } catch (x) {
      setErr(errorText(x));
    }
  };
  return (
    <form onSubmit={submit} className="space-y-3">
      <FormError message={err} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Code"><Input className="uppercase" value={v.code as string} onChange={set("code")} required /></Field>
        <Field label="Organization"><Select value={v.organization as string} onChange={set("organization")} disabled={!!initial}><option value="">Select…</option>{orgs.data?.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</Select></Field>
        <Field label="Branch"><Select value={v.branch as string} onChange={set("branch")}><option value="">All branches</option>{branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>
        <Field label="Description"><Input value={v.description as string} onChange={set("description")} /></Field>
        <Field label="Type"><Select value={v.discount_type as string} onChange={set("discount_type")}><option value="percent">Percentage</option><option value="fixed">Fixed amount</option></Select></Field>
        <Field label={v.discount_type === "percent" ? "Percent off" : "Amount off"}><Input type="number" step="0.01" min="0.01" value={v.value as string} onChange={set("value")} required /></Field>
        <Field label="Maximum discount"><Input type="number" step="0.01" value={v.max_discount as string} onChange={set("max_discount")} /></Field>
        <Field label="Minimum order"><Input type="number" step="0.01" value={v.min_subtotal as string} onChange={set("min_subtotal")} /></Field>
        <Field label="Valid from"><Input type="datetime-local" value={v.valid_from as string} onChange={set("valid_from")} /></Field>
        <Field label="Valid until"><Input type="datetime-local" value={v.valid_until as string} onChange={set("valid_until")} /></Field>
        <Field label="Total uses"><Input type="number" min="1" value={v.max_redemptions as string} onChange={set("max_redemptions")} placeholder="Unlimited" /></Field>
        <Field label="Uses per customer"><Input type="number" min="1" value={v.per_user_limit as string} onChange={set("per_user_limit")} placeholder="Unlimited" /></Field>
      </div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={v.is_active as boolean} onChange={set("is_active")} /> Active</label>
      <DialogFooter><Button type="submit" disabled={save.isPending}>Save</Button></DialogFooter>
    </form>
  );
}

export function PricingPage() {
  const [tab, setTab] = React.useState<"rules" | "promos">("rules");
  // /admin/pricing?kind=parking opens on the parking prices (linked from the Parking page)
  const [params] = useSearchParams();
  const startKind = params.get("kind") === "parking" ? "parking" : params.get("kind") === "seats" ? "seats" : "";
  const rulesT = useTableState({ ordering: "name", filters: startKind ? { space_kind: startKind } : {} });
  const promoT = useTableState({ ordering: "code" });
  const rules = useList<PricingRule>("pricing-rules", rulesT.query, tab === "rules");
  const promos = useList<PromoCode>("promo-codes", promoT.query, tab === "promos");
  const removeRule = useRemove("pricing-rules", { label: "Price rule" });
  const removePromo = useRemove("promo-codes", { label: "Promo code" });
  const [editRule, setEditRule] = React.useState<PricingRule | null | undefined>();
  const [editPromo, setEditPromo] = React.useState<PromoCode | null | undefined>();
  const [del, setDel] = React.useState<{ kind: "rule" | "promo"; id: string; label: string } | null>(null);
  return (
    <>
      <PageHeader title="Pricing" description="Prices are computed on the server from these rules; customers never send a price." crumbs={[{ label: "Admin", to: "/admin" }, { label: "Pricing" }]}
        actions={<Button onClick={() => (tab === "rules" ? setEditRule(null) : setEditPromo(null))}><Plus /> {tab === "rules" ? (rulesT.filters.space_kind === "parking" ? "New parking price" : "New price rule") : "New promo code"}</Button>} />
      <Tabs value={tab} onChange={setTab} items={[{ value: "rules", label: "Price rules" }, { value: "promos", label: "Promo codes" }]} />
      {tab === "rules" ? (
        <>
          <Toolbar>
            <SearchInput value={rulesT.search} onChange={rulesT.setSearch} />
            <Select className="sm:w-48" value={rulesT.filters.space_kind ?? ""} onChange={(e) => rulesT.setFilter("space_kind", e.target.value)} aria-label="Space"><option value="">Seats and parking</option><option value="seats">Seats</option><option value="parking">Parking bays</option></Select>
            <Select className="sm:w-40" value={rulesT.filters.duration_unit ?? ""} onChange={(e) => rulesT.setFilter("duration_unit", e.target.value)} aria-label="Unit"><option value="">Any unit</option>{BOOKING_UNITS.map((u) => <option key={u} value={u}>{UNIT_LABEL[u]}</option>)}</Select>
          </Toolbar>
          <DataTable data={rules.data} isLoading={rules.isLoading} error={rules.error} page={rulesT.page} pageSize={rulesT.pageSize} onPageChange={rulesT.setPage} ordering={rulesT.ordering} onOrderingChange={rulesT.setOrdering}
            empty={{ title: "No price rules", description: "Bookings cannot be priced until at least one rule exists for that duration." }}
            columns={[
              { key: "name", header: "Name", sortKey: "name", cell: (r) => <span className="font-medium">{r.name}</span> },
              { key: "applies", header: "Applies to", cell: (r) => [r.space_kind === "parking" ? "Parking bays" : "Seats", r.branch_name ?? "All branches", r.floor_name, r.room_label, r.seat_category_name, r.tier && titleCase(r.tier)].filter(Boolean).join(" · ") },
              { key: "price", header: "Price", sortKey: "price", cell: (r) => <span>{formatMoney(r.price, r.currency)} / {UNIT_NOUN[r.duration_unit] ?? r.duration_unit}{Number(r.tax_percent) ? <span className="text-xs text-muted-foreground"> + {r.tax_percent}% tax</span> : null}</span> },
              { key: "valid", header: "Valid", cell: (r) => (r.valid_from || r.valid_until ? `${formatDate(r.valid_from)} – ${formatDate(r.valid_until)}` : "Always") },
              { key: "active", header: "", cell: (r) => (r.is_active ? <Badge variant="success">Active</Badge> : <Badge variant="secondary">Off</Badge>) },
            ]}
            rowActions={(r) => <><Button variant="ghost" size="icon" onClick={() => setEditRule(r)} aria-label={`Edit ${r.name}`}><Pencil /></Button><Button variant="ghost" size="icon" onClick={() => setDel({ kind: "rule", id: r.id, label: r.name })} aria-label={`Delete ${r.name}`}><Trash2 /></Button></>}
          />
        </>
      ) : (
        <>
          <Toolbar><SearchInput value={promoT.search} onChange={promoT.setSearch} /></Toolbar>
          <DataTable data={promos.data} isLoading={promos.isLoading} error={promos.error} page={promoT.page} pageSize={promoT.pageSize} onPageChange={promoT.setPage}
            empty={{ title: "No promo codes" }}
            columns={[
              { key: "code", header: "Code", cell: (p) => <span className="font-mono font-medium">{p.code}</span> },
              { key: "discount", header: "Discount", cell: (p) => (p.discount_type === "percent" ? `${Number(p.value)}%` : formatMoney(p.value)) },
              { key: "branch", header: "Branch", cell: (p) => p.branch_name ?? "All" },
              { key: "valid", header: "Valid", cell: (p) => (p.valid_until ? `until ${formatDateTime(p.valid_until)}` : "No end") },
              { key: "used", header: "Used", cell: (p) => `${p.times_redeemed}${p.max_redemptions ? ` / ${p.max_redemptions}` : ""}` },
              { key: "active", header: "", cell: (p) => (p.is_active ? <Badge variant="success">Active</Badge> : <Badge variant="secondary">Off</Badge>) },
            ]}
            rowActions={(p) => <><Button variant="ghost" size="icon" onClick={() => setEditPromo(p)} aria-label={`Edit ${p.code}`}><Pencil /></Button><Button variant="ghost" size="icon" onClick={() => setDel({ kind: "promo", id: p.id, label: p.code })} aria-label={`Delete ${p.code}`}><Trash2 /></Button></>}
          />
        </>
      )}
      <Dialog open={editRule !== undefined} onOpenChange={(o) => !o && setEditRule(undefined)}>
        <DialogContent size="lg"><DialogHeader><DialogTitle>{editRule ? "Edit price rule" : "New price rule"}</DialogTitle></DialogHeader>{editRule !== undefined ? <RuleForm initial={editRule ?? undefined} kind={(rulesT.filters.space_kind as SpaceKind) || undefined} onDone={() => setEditRule(undefined)} /> : null}</DialogContent>
      </Dialog>
      <Dialog open={editPromo !== undefined} onOpenChange={(o) => !o && setEditPromo(undefined)}>
        <DialogContent size="lg"><DialogHeader><DialogTitle>{editPromo ? "Edit promo code" : "New promo code"}</DialogTitle></DialogHeader>{editPromo !== undefined ? <PromoForm initial={editPromo ?? undefined} onDone={() => setEditPromo(undefined)} /> : null}</DialogContent>
      </Dialog>
      <ConfirmDialog open={!!del} onOpenChange={(o) => !o && setDel(null)} title={`Delete ${del?.label}?`} description="Existing bookings keep the price they were quoted."
        pending={removeRule.isPending || removePromo.isPending}
        onConfirm={() => del && (del.kind === "rule" ? removeRule : removePromo).mutate(del.id, { onSuccess: () => setDel(null) })} />
    </>
  );
}
