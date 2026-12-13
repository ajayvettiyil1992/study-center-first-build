import { useQuery } from "@tanstack/react-query";
import { PenTool, Zap } from "lucide-react";
import * as React from "react";
import { Link, useSearchParams } from "react-router-dom";
import { EmptyState } from "@/components/data-table";
import { PageHeader, Toolbar } from "@/components/page";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { layoutApi, useCategoriesFor } from "@/features/designer/api";
import { isBay, isBookable, vehicleOf, type LayoutDocument } from "@/editor/types";
import { useOptions } from "@/hooks/useResource";
import { can, useAuth } from "@/stores/auth";
import { LazyRoom3D } from "@/three/LazyRoom3D";
import type { Branch, Room } from "@/types/api";
import { titleCase } from "@/utils/format";

type Source = "published" | "draft";

export function Preview3DPage() {
  const user = useAuth((s) => s.user);
  const [params, setParams] = useSearchParams();
  const branchId = params.get("branch") ?? "";
  const roomId = params.get("room") ?? "";
  const [source, setSource] = React.useState<Source>("published");
  const [picked, setPicked] = React.useState<string | null>(null);
  const branches = useOptions<Branch>("branches");
  const rooms = useOptions<Room>("rooms", { branch: branchId || undefined, ordering: "number" });

  const layout = useQuery({ queryKey: ["layout", roomId, "3d"], queryFn: () => layoutApi.get(roomId), enabled: !!roomId });
  const publishedNumber = layout.data?.published?.version_number;
  const published = useQuery({
    queryKey: ["layout", roomId, "version", publishedNumber],
    queryFn: () => layoutApi.version(roomId, publishedNumber as number),
    enabled: !!roomId && !!publishedNumber,
  });
  const categories = useCategoriesFor(layout.data?.room.organization, layout.data?.room.branch);
  const categoryColors = React.useMemo(() => Object.fromEntries((categories.data ?? []).map((c) => [c.code, c.color])), [categories.data]);

  const effectiveSource: Source = publishedNumber ? source : "draft";
  const doc: LayoutDocument | undefined = effectiveSource === "published" ? published.data?.document : layout.data?.draft.document;
  const seat = doc?.objects.find((o) => o.id === picked && isBookable(o));
  const bayCount = doc?.objects.filter(isBay).length ?? 0;
  const room = rooms.data?.find((r) => r.id === roomId);
  const heightM = room ? Number(room.height) * (room.unit === "ft" ? 0.3048 : room.unit === "cm" ? 0.01 : 1) : undefined;

  const set = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    if (key === "branch") next.delete("room");
    setParams(next, { replace: true });
    setPicked(null);
  };

  return (
    <>
      <PageHeader
        title="3D Preview"
        description="The 3D view is generated from the same layout document as the 2D floor plan."
        crumbs={[{ label: "Admin", to: "/admin" }, { label: "3D Preview" }]}
        actions={room && can(user, "layouts.manage", { branchId: room.branch }) ? (
          <Button variant="outline" asChild><Link to={`/admin/designer/${room.id}`}><PenTool /> Open in designer</Link></Button>
        ) : null}
      />
      <Toolbar>
        <Select className="sm:w-56" value={branchId} onChange={(e) => set("branch", e.target.value)} aria-label="Branch">
          <option value="">All branches</option>
          {branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </Select>
        <Select className="sm:w-72" value={roomId} onChange={(e) => set("room", e.target.value)} aria-label="Room">
          <option value="">Select a room…</option>
          {rooms.data?.map((r) => (
            <option key={r.id} value={r.id}>
              {r.number} · {r.name}{r.has_layout ? (r.layout_version ? ` (v${r.layout_version})` : " (draft only)") : " (not designed)"}
            </option>
          ))}
        </Select>
        {roomId ? (
          <div className="flex gap-1 rounded-2xl border p-0.5">
            {(["published", "draft"] as Source[]).map((s) => (
              <Button key={s} size="sm" variant={effectiveSource === s ? "default" : "ghost"} className="h-7" disabled={s === "published" && !publishedNumber} onClick={() => setSource(s)}>
                {s === "published" ? `Published${publishedNumber ? ` v${publishedNumber}` : ""}` : "Draft"}
              </Button>
            ))}
          </div>
        ) : null}
      </Toolbar>
      {!roomId ? (
        <Card><EmptyState title="Choose a room" description="Pick a branch and a room to explore its floor plan in 3D." /></Card>
      ) : layout.isLoading || (effectiveSource === "published" && published.isLoading) ? (
        <Skeleton className="h-[65vh] w-full" />
      ) : !doc ? (
        <Card><EmptyState title="Could not load this layout" /></Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_260px]">
          <div className="h-[65vh]">
            <LazyRoom3D doc={doc} roomHeight={heightM} categoryColors={categoryColors} selectedIds={picked ? new Set([picked]) : undefined} onSeatClick={(id) => setPicked((p) => (p === id ? null : id))} />
          </div>
          <Card className="h-fit">
            <CardHeader><CardTitle className="text-base">{seat ? `${isBay(seat) ? "Bay" : "Seat"} ${seat.seatNumber}` : bayCount ? "Parking area" : "Room"}</CardTitle></CardHeader>
            <CardContent className="space-y-2 text-sm">
              {seat && isBay(seat) ? (
                <>
                  <Row label="Vehicle">{vehicleOf(seat) === "car" ? "Car" : "Two-wheeler"}</Row>
                  <Row label="Size">{seat.width} × {seat.height} cm</Row>
                  <Button size="sm" variant="ghost" onClick={() => setPicked(null)}>Clear selection</Button>
                </>
              ) : seat ? (
                <>
                  <Row label="Category">{titleCase(seat.properties?.category ?? "standard")}</Row>
                  <Row label="Tier"><Badge variant={seat.properties?.tier === "premium" ? "default" : "secondary"}>{titleCase(seat.properties?.tier ?? "standard")}</Badge></Row>
                  <Row label="Power socket">{seat.properties?.hasPowerSocket ? <span className="flex items-center gap-1"><Zap className="h-3.5 w-3.5 text-amber-500" /> Yes</span> : "No"}</Row>
                  <Row label="Zone">{seat.properties?.zone ?? "—"}</Row>
                  <Row label="Size">{seat.width} × {seat.height} cm</Row>
                  <Button size="sm" variant="ghost" onClick={() => setPicked(null)}>Clear selection</Button>
                </>
              ) : (
                <>
                  <Row label="Size">{doc.room.width / 100} × {doc.room.height / 100} m</Row>
                  {bayCount ? <Row label="Bays">{bayCount}</Row> : <Row label="Seats">{doc.objects.filter((o) => o.type === "seat").length}</Row>}
                  <Row label="Objects">{doc.objects.length}</Row>
                  <p className="pt-2 text-xs text-muted-foreground">Click a {bayCount ? "bay" : "seat"} to see its details.</p>
                </>
              )}
            </CardContent>
          </Card>
        </div>
      )}
    </>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-right">{children}</span>
    </div>
  );
}
