import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, UserPlus } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, ApiError } from "@/services/api";
import type { Paginated } from "@/types/api";
import type { Customer } from "@/types/domain";

/**
 * Staff customer lookup: customers known to your branches, or an exact email match for anyone,
 * with inline registration for walk-ins.
 */
export function CustomerPicker({ value, onChange }: { value: Customer | null; onChange: (c: Customer | null) => void }) {
  const qc = useQueryClient();
  const [term, setTerm] = React.useState("");
  const [debounced, setDebounced] = React.useState("");
  const [creating, setCreating] = React.useState(false);
  const [form, setForm] = React.useState({ full_name: "", email: "", phone: "" });
  React.useEffect(() => {
    const t = setTimeout(() => setDebounced(term.trim()), 250);
    return () => clearTimeout(t);
  }, [term]);
  const looksLikeEmail = /\S+@\S+\.\S+/.test(debounced);
  const q = useQuery({
    queryKey: ["customers", "pick", debounced],
    queryFn: () => api.get<Paginated<Customer>>("/customers/", { search: looksLikeEmail ? undefined : debounced, email: looksLikeEmail ? debounced : undefined, page_size: 8 }),
    enabled: !value && debounced.length >= 2,
  });

  if (value) {
    return (
      <div className="flex items-center justify-between rounded-2xl border px-3 py-2 text-sm">
        <div><div className="font-medium">{value.full_name}</div><div className="text-muted-foreground">{value.email}{value.phone ? ` · ${value.phone}` : ""}</div></div>
        <Button variant="ghost" size="sm" onClick={() => onChange(null)}>Change</Button>
      </div>
    );
  }
  const create = async () => {
    try {
      const c = await api.post<Customer>("/customers/", form);
      qc.invalidateQueries({ queryKey: ["customers"] });
      toast.success("Customer registered");
      onChange(c);
      setCreating(false);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.summary : "Could not register the customer");
    }
  };
  return (
    <div className="space-y-2">
      <Input placeholder="Search by name, phone, or exact email…" value={term} onChange={(e) => setTerm(e.target.value)} aria-label="Find customer" />
      {q.isFetching ? <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /> : null}
      {q.data?.results.length ? (
        <div className="max-h-48 divide-y overflow-y-auto rounded-2xl border">
          {q.data.results.map((c) => (
            <button key={c.id} type="button" className="block w-full px-3 py-2 text-left text-sm hover:bg-muted" onClick={() => onChange(c)}>
              <div className="font-medium">{c.full_name}</div><div className="text-xs text-muted-foreground">{c.email}{c.phone ? ` · ${c.phone}` : ""}</div>
            </button>
          ))}
        </div>
      ) : debounced.length >= 2 && !q.isFetching ? <p className="text-xs text-muted-foreground">No match. Type the full email to find an existing account, or register a new customer.</p> : null}
      {creating ? (
        <div className="space-y-2 rounded-2xl border p-3">
          <Input placeholder="Full name" value={form.full_name} onChange={(e) => setForm({ ...form, full_name: e.target.value })} aria-label="Full name" />
          <Input placeholder="Email" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} aria-label="Email" />
          <Input placeholder="Phone (optional)" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} aria-label="Phone" />
          <div className="flex justify-end gap-2"><Button variant="ghost" size="sm" onClick={() => setCreating(false)}>Cancel</Button><Button size="sm" onClick={create} disabled={!form.full_name || !form.email}>Register</Button></div>
        </div>
      ) : (
        <Button type="button" variant="outline" size="sm" onClick={() => setCreating(true)}><UserPlus /> New customer</Button>
      )}
    </div>
  );
}
