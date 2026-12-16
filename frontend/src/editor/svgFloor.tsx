import { bentPolyline, BENDABLE, flatten, pathOf, roomOutline } from "./outline";
import type { LayoutDocument, LayoutObject } from "./types";

/** viewBox for a plan: the room plus its outer wall and a margin. */
export function viewBoxOf(doc: LayoutDocument, margin = 10): string {
  const wall = doc.room.outline?.length ? doc.room.wall?.thickness ?? 0 : 0;
  const pad = margin + wall;
  return `${-pad} ${-pad} ${doc.room.width + pad * 2} ${doc.room.height + pad * 2}`;
}

/** The floor (any shape) with its outer wall; a plain rectangle with a border for unshaped rooms. */
export function FloorSvg({ doc, fill }: { doc: LayoutDocument; fill: string }) {
  const shaped = !!doc.room.outline?.length;
  const d = pathOf(flatten(roomOutline(doc)));
  const wall = shaped ? doc.room.wall?.thickness ?? 0 : 0;
  const border = Math.max(2, doc.room.width / 300);
  return (
    <>
      {wall ? <path d={d} fill="none" stroke="#334155" strokeWidth={wall * 2} strokeLinejoin="miter" /> : null}
      <path d={d} fill={fill} stroke={wall ? "none" : "#0f172a"} strokeWidth={wall ? 0 : border} strokeLinejoin="round" />
    </>
  );
}

/** A curved wall, partition or lane, drawn along its bent centre line. Null for straight ones. */
export function BentSvg({ o, color, dash }: { o: LayoutObject; color: string; dash?: string }) {
  if (!BENDABLE.has(o.type) || !o.properties?.bend) return null;
  const pts = bentPolyline(o);
  const d = `M${pts.map((p) => `${p.x} ${p.y}`).join("L")}`;
  return <path d={d} fill="none" stroke={color} strokeWidth={Math.min(o.width, o.height)} strokeDasharray={dash} />;
}
