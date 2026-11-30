import { PenTool } from "lucide-react";
import { Link } from "react-router-dom";
import { DataTable, SearchInput, useTableState } from "@/components/data-table";
import { PageHeader, Toolbar } from "@/components/page";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/input";
import { useList, useOptions } from "@/hooks/useResource";
import { can, useAuth } from "@/stores/auth";
import type { Branch, Room } from "@/types/api";

export function DesignerIndexPage() {
  const user = useAuth((s) => s.user);
  const t = useTableState({ ordering: "number" });
  const branches = useOptions<Branch>("branches");
  const rooms = useList<Room>("rooms", t.query);
  return (
    <>
      <PageHeader
        title="Floor designer"
        description="Choose a room to design its floor plan. Publishing a layout updates the room's bookable seats."
        crumbs={[{ label: "Admin", to: "/admin" }, { label: "Floor designer" }]}
      />
      <Toolbar>
        <SearchInput value={t.search} onChange={t.setSearch} placeholder="Room…" />
        <Select className="sm:w-56" value={t.filters.branch ?? ""} onChange={(e) => t.setFilter("branch", e.target.value)} aria-label="Filter by branch">
          <option value="">All branches</option>
          {branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </Select>
      </Toolbar>
      <DataTable
        data={rooms.data}
        isLoading={rooms.isLoading}
        error={rooms.error}
        page={t.page}
        pageSize={t.pageSize}
        onPageChange={t.setPage}
        ordering={t.ordering}
        onOrderingChange={t.setOrdering}
        empty={{ title: "No rooms", description: "Create a room first, then design its floor plan here.", action: <Button size="sm" asChild><Link to="/admin/rooms">Go to rooms</Link></Button> }}
        columns={[
          { key: "room", header: "Room", sortKey: "number", cell: (r) => <div><div className="font-medium">{r.number} · {r.name}</div><div className="text-xs text-muted-foreground">{r.branch_name} · {r.floor_name}</div></div> },
          { key: "size", header: "Size", cell: (r) => `${Number(r.length)} × ${Number(r.width)} ${r.unit}` },
          { key: "seats", header: "Seats", cell: (r) => r.seat_count },
          {
            key: "layout",
            header: "Layout",
            cell: (r) =>
              r.layout_version ? <Badge variant="success">v{r.layout_version} published</Badge> : r.has_layout ? <Badge variant="warning">Draft</Badge> : <Badge variant="secondary">Not designed</Badge>,
          },
        ]}
        rowActions={(r) => (
          <Button size="sm" variant={can(user, "layouts.manage", { branchId: r.branch }) ? "default" : "outline"} asChild>
            <Link to={`/admin/designer/${r.id}`}><PenTool /> {can(user, "layouts.manage", { branchId: r.branch }) ? "Design" : "View"}</Link>
          </Button>
        )}
      />
    </>
  );
}
