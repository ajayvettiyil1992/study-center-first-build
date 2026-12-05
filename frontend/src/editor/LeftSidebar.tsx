import { LayoutTemplate, Shapes } from "lucide-react";
import * as React from "react";
import { cn } from "@/utils/cn";
import { CATALOG, createFromCatalog } from "./catalog";
import { DND_MIME } from "./Canvas";
import { nextSeatNumber } from "./operations";
import { useEditor } from "./store";
import { numberPrefix } from "./types";

/** A study room is furnished with seats; a parking area is marked out with bays, lanes and pillars. */
const GROUPS = {
  seats: ["Seats", "Furniture", "Structure", "Annotation"],
  parking: ["Parking", "Structure", "Annotation"],
} as const;
export type EditorMode = keyof typeof GROUPS;

/** Library of objects (drag onto the canvas, or click to add at the room centre) + optional templates tab. */
export function LeftSidebar({ templatesPanel, mode = "seats" }: { templatesPanel?: React.ReactNode; mode?: EditorMode }) {
  const [tab, setTab] = React.useState<"library" | "templates">("library");
  const tool = useEditor((s) => s.tool);
  const setTool = useEditor((s) => s.setTool);

  const addAtCenter = (key: string) => {
    const item = CATALOG.find((c) => c.key === key)!;
    const { doc, addObjects } = useEditor.getState();
    addObjects([createFromCatalog(item, doc.room.width / 2, doc.room.height / 2, nextSeatNumber(doc.objects, numberPrefix(item)))]);
  };

  return (
    <aside className="flex w-60 shrink-0 flex-col border-r bg-background">
      {templatesPanel ? (
        <div className="grid grid-cols-2 border-b text-xs font-medium">
          {(["library", "templates"] as const).map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={cn("flex items-center justify-center gap-1.5 py-2.5", tab === t ? "border-b-2 border-primary text-foreground" : "text-muted-foreground")}
            >
              {t === "library" ? <Shapes className="h-3.5 w-3.5" /> : <LayoutTemplate className="h-3.5 w-3.5" />}
              {t === "library" ? "Library" : "Templates"}
            </button>
          ))}
        </div>
      ) : null}
      <div className="flex-1 overflow-y-auto p-3">
        {tab === "templates" && templatesPanel ? (
          templatesPanel
        ) : (
          <div className="space-y-4">
            <div>
              <p className="mb-1.5 text-xs text-muted-foreground">Draw</p>
              <div className="grid grid-cols-2 gap-1.5">
                {(["wall", "partition"] as const).map((t) => (
                  <button
                    key={t}
                    onClick={() => setTool(tool === t ? "select" : t)}
                    className={cn("rounded-md border px-2 py-1.5 text-xs capitalize", tool === t ? "border-primary bg-primary/10 text-primary" : "hover:bg-accent")}
                    title={`Click and drag on the canvas to draw a ${t}`}
                    aria-pressed={tool === t}
                  >
                    Draw {t}
                  </button>
                ))}
              </div>
            </div>
            {GROUPS[mode].map((group) => (
              <div key={group}>
                <p className="mb-1.5 text-xs text-muted-foreground">{group}</p>
                <div className="grid grid-cols-2 gap-1.5">
                  {CATALOG.filter((c) => c.group === group).map((item) => (
                    <button
                      key={item.key}
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData(DND_MIME, item.key);
                        e.dataTransfer.effectAllowed = "copy";
                      }}
                      onClick={() => addAtCenter(item.key)}
                      className="flex cursor-grab flex-col items-center gap-1 rounded-md border bg-card px-1 py-2 text-[11px] hover:border-primary/50 hover:bg-accent active:cursor-grabbing"
                      title="Drag onto the canvas, or click to add"
                    >
                      <item.icon className="h-4 w-4 text-muted-foreground" />
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>
            ))}
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              Shortcuts: Del delete · Ctrl+D duplicate · Ctrl+C/V copy/paste · Ctrl+Z/Y undo/redo · arrows nudge (Shift ×10) · R rotate 90° · Ctrl+G group · Space+drag pan · wheel zoom
            </p>
          </div>
        )}
      </div>
    </aside>
  );
}
