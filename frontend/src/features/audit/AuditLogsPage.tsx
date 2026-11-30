import * as React from "react";
import { DataTable, SearchInput, useTableState } from "@/components/data-table";
import { PageHeader, Toolbar } from "@/components/page";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select } from "@/components/ui/input";
import { useList } from "@/hooks/useResource";
import type { AuditLog } from "@/types/api";
import { formatDateTime } from "@/utils/format";

export function AuditLogsPage() {
  const t = useTableState({ ordering: "-created_at" });
  const list = useList<AuditLog>("audit-logs", t.query);
  const [open, setOpen] = React.useState<AuditLog | null>(null);
  return (
    <>
      <PageHeader title="Audit logs" description="Every change made through the platform, newest first." crumbs={[{ label: "Admin", to: "/admin" }, { label: "Audit logs" }]} />
      <Toolbar>
        <SearchInput value={t.search} onChange={t.setSearch} placeholder="Entity, actor or action…" />
        <Select className="sm:w-40" value={t.filters.action ?? ""} onChange={(e) => t.setFilter("action", e.target.value)} aria-label="Filter by action">
          <option value="">All actions</option>
          <option value="create">Create</option>
          <option value="update">Update</option>
          <option value="delete">Delete</option>
          <option value="bulk_generate_seats">Bulk seats</option>
        </Select>
      </Toolbar>
      <DataTable
        data={list.data}
        isLoading={list.isLoading}
        error={list.error}
        page={t.page}
        pageSize={t.pageSize}
        onPageChange={t.setPage}
        ordering={t.ordering}
        onOrderingChange={t.setOrdering}
        empty={{ title: "No activity yet" }}
        columns={[
          { key: "when", header: "When", sortKey: "created_at", cell: (l) => <span className="whitespace-nowrap">{formatDateTime(l.created_at)}</span> },
          { key: "actor", header: "Actor", cell: (l) => l.actor_email ?? "System" },
          { key: "action", header: "Action", cell: (l) => <Badge variant={l.action === "delete" ? "destructive" : "secondary"}>{l.action}</Badge> },
          { key: "entity", header: "Entity", cell: (l) => <div><div>{l.entity_repr}</div><div className="text-xs text-muted-foreground">{l.entity_type}</div></div> },
          { key: "changes", header: "", cell: (l) => (Object.keys(l.changes).length ? <button className="text-xs text-primary hover:underline" onClick={() => setOpen(l)}>View changes</button> : null) },
        ]}
      />
      <Dialog open={!!open} onOpenChange={(o) => !o && setOpen(null)}>
        <DialogContent size="lg">
          <DialogHeader><DialogTitle>{open?.action} · {open?.entity_repr}</DialogTitle></DialogHeader>
          <pre className="max-h-[60vh] overflow-auto rounded-md bg-muted p-3 text-xs">{JSON.stringify(open?.changes, null, 2)}</pre>
        </DialogContent>
      </Dialog>
    </>
  );
}
