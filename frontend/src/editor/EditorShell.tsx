import {
  ArrowLeft,
  Box,
  Copy,
  Grid2x2,
  Grid3x3,
  Hand,
  ListOrdered,
  Loader2,
  Magnet,
  PenLine,
  Maximize,
  MousePointer2,
  Redo2,
  RotateCw,
  Save,
  Trash2,
  Undo2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import * as React from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ApiError } from "@/services/api";
import type { SeatCategory } from "@/types/api";
import { LazyRoom3D } from "@/three/LazyRoom3D";
import { cn } from "@/utils/cn";
import { EditorCanvas } from "./Canvas";
import { GridGeneratorDialog, RenumberDialog } from "./GeneratorDialogs";
import { LeftSidebar, type EditorMode } from "./LeftSidebar";
import { PropertiesPanel } from "./PropertiesPanel";
import type { PlanImageControls } from "./RoomShapePanel";
import { useEditor } from "./store";
import type { LayoutDocument } from "./types";

export interface EditorShellProps {
  title: string;
  subtitle?: string;
  backTo: string;
  categories: SeatCategory[];
  zones?: { code: string; name: string }[];
  /** Persist the current document. Throw ApiError to surface server messages. */
  onSave: (doc: LayoutDocument) => Promise<void>;
  saveLabel?: string;
  /** Extra toolbar actions (publish, history, templates…). */
  actions?: React.ReactNode;
  templatesPanel?: React.ReactNode;
  status?: React.ReactNode;
  highlightIds?: Set<string>;
  /** "parking" lays out a parking area: bays, lanes and pillars in place of seats and furniture. */
  mode?: EditorMode;
  /** A floor-plan picture to trace (rooms only): where it's downloaded from, and how to change it. */
  plan?: PlanImageControls & { path: string | null };
}

function ToolButton({ label, onClick, disabled, active, children }: { label: string; onClick?: () => void; disabled?: boolean; active?: boolean; children: React.ReactNode }) {
  return (
    <Button
      variant="ghost"
      size="icon"
      className={cn("h-8 w-8", active && "bg-primary/10 text-primary")}
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
      aria-pressed={active}
    >
      {children}
    </Button>
  );
}

const isTyping = (e: KeyboardEvent) => !!(e.target as HTMLElement).closest("input,textarea,select,[contenteditable=true]");

export function EditorShell(props: EditorShellProps) {
  const { title, subtitle, backTo, categories, zones, onSave, saveLabel = "Save", actions, templatesPanel, status, highlightIds, mode = "seats", plan } = props;
  const dirty = useEditor((s) => s.dirty);
  const canUndo = useEditor((s) => s.past.length > 0);
  const canRedo = useEditor((s) => s.future.length > 0);
  const hasSelection = useEditor((s) => s.selected.length > 0);
  const zoom = useEditor((s) => s.zoom);
  const tool = useEditor((s) => s.tool);
  const snapOn = useEditor((s) => s.snapToGrid);
  const showGrid = useEditor((s) => s.showGrid);
  const st = useEditor.getState();
  const [saving, setSaving] = React.useState(false);
  const [gridOpen, setGridOpen] = React.useState(false);
  const [renumberOpen, setRenumberOpen] = React.useState(false);
  const [threeDOpen, setThreeDOpen] = React.useState(false);
  const threeDRef = React.useRef(false);
  threeDRef.current = threeDOpen;

  const categoryColors = React.useMemo(() => Object.fromEntries(categories.map((c) => [c.code, c.color])), [categories]);

  const save = React.useCallback(async () => {
    setSaving(true);
    try {
      await onSave(useEditor.getState().doc);
      useEditor.getState().markSaved();
      toast.success("Saved");
    } catch (e) {
      toast.error(e instanceof ApiError ? e.summary : "Could not save");
    } finally {
      setSaving(false);
    }
  }, [onSave]);

  const zoomBy = (factor: number) => {
    const { zoom: z, pan } = useEditor.getState();
    const el = document.querySelector("[data-testid=editor-canvas]") as HTMLElement | null;
    const cx = (el?.clientWidth ?? 800) / 2;
    const cy = (el?.clientHeight ?? 600) / 2;
    const nz = Math.min(8, Math.max(0.05, z * factor));
    st.setView(nz, { x: cx - ((cx - pan.x) / z) * nz, y: cy - ((cy - pan.y) / z) * nz });
  };

  // Keyboard shortcuts
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e) || threeDRef.current) return;
      const mod = e.ctrlKey || e.metaKey;
      const s = useEditor.getState();
      const k = e.key.toLowerCase();
      if (mod && k === "s") { e.preventDefault(); void save(); return; }
      if (mod && k === "z" && !e.shiftKey) { e.preventDefault(); s.undo(); return; }
      if ((mod && k === "y") || (mod && k === "z" && e.shiftKey)) { e.preventDefault(); s.redo(); return; }
      if (mod && k === "d") { e.preventDefault(); s.duplicateSelected(); return; }
      if (mod && k === "c") { s.copySelected(); return; }
      if (mod && k === "v") { e.preventDefault(); s.paste(); return; }
      if (mod && k === "a") { e.preventDefault(); s.selectAll(); return; }
      if (mod && k === "g") { e.preventDefault(); if (e.shiftKey) s.ungroup(); else s.group(); return; }
      if ((k === "delete" || k === "backspace") && s.tool === "shape") {
        e.preventDefault();
        const outline = s.doc.room.outline;
        if (s.shapeSel?.kind === "corner" && outline && outline.length > 3) {
          s.setOutline(outline.filter((_, i) => i !== s.shapeSel!.index));
          s.setShapeSel(null);
        }
        return;
      }
      if (k === "delete" || k === "backspace") { e.preventDefault(); s.deleteSelected(); return; }
      if (k === "escape") { s.clearSelection(); s.cancelCalibration(); s.setTool("select"); return; }
      if (k === "r" && !mod) { s.rotateSelected(e.shiftKey ? -90 : 90); return; }
      if (k === "v" && !mod) { s.setTool("select"); return; }
      if (k === "h" && !mod) { s.setTool("pan"); return; }
      const step = e.shiftKey ? 10 : 1;
      const grid = s.snapToGrid ? (s.doc.grid?.size ?? 10) : 1;
      const d = step * grid;
      if (k === "arrowleft") { e.preventDefault(); s.nudge(-d, 0); }
      if (k === "arrowright") { e.preventDefault(); s.nudge(d, 0); }
      if (k === "arrowup") { e.preventDefault(); s.nudge(0, -d); }
      if (k === "arrowdown") { e.preventDefault(); s.nudge(0, d); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [save]);

  // Warn about unsaved changes when leaving the page.
  React.useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (useEditor.getState().dirty) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, []);

  return (
    <div className="flex h-screen flex-col bg-background">
      <header className="flex h-12 shrink-0 items-center gap-1 border-b px-2">
        <Button variant="ghost" size="icon" className="h-8 w-8" asChild aria-label="Back">
          <Link to={backTo} onClick={(e) => dirty && !window.confirm("You have unsaved changes. Leave anyway?") && e.preventDefault()}>
            <ArrowLeft />
          </Link>
        </Button>
        <div className="mr-2 min-w-0">
          <div className="truncate text-sm font-semibold leading-tight">{title}</div>
          {subtitle ? <div className="truncate text-[11px] leading-tight text-muted-foreground">{subtitle}</div> : null}
        </div>
        {status}
        <div className="mx-1 h-6 w-px bg-border" />
        <Button size="sm" className="h-8" onClick={save} disabled={saving || !dirty}>
          {saving ? <Loader2 className="animate-spin" /> : <Save />} {saveLabel}
        </Button>
        <span className="w-16 text-[11px] text-muted-foreground">{dirty ? "Unsaved" : "All saved"}</span>
        <ToolButton label="Undo (Ctrl+Z)" onClick={st.undo} disabled={!canUndo}><Undo2 /></ToolButton>
        <ToolButton label="Redo (Ctrl+Y)" onClick={st.redo} disabled={!canRedo}><Redo2 /></ToolButton>
        <div className="mx-1 h-6 w-px bg-border" />
        <ToolButton label="Select (V)" active={tool === "select"} onClick={() => st.setTool("select")}><MousePointer2 /></ToolButton>
        <ToolButton label="Pan (H, or hold Space)" active={tool === "pan"} onClick={() => st.setTool("pan")}><Hand /></ToolButton>
        <ToolButton label="Edit room shape" active={tool === "shape"} onClick={() => st.setTool(tool === "shape" ? "select" : "shape")}><PenLine /></ToolButton>
        <ToolButton label="Duplicate (Ctrl+D)" onClick={st.duplicateSelected} disabled={!hasSelection}><Copy /></ToolButton>
        <ToolButton label="Rotate 90° (R)" onClick={() => st.rotateSelected(90)} disabled={!hasSelection}><RotateCw /></ToolButton>
        <ToolButton label="Delete (Del)" onClick={st.deleteSelected} disabled={!hasSelection}><Trash2 /></ToolButton>
        <div className="mx-1 h-6 w-px bg-border" />
        <ToolButton label="Zoom out" onClick={() => zoomBy(1 / 1.25)}><ZoomOut /></ToolButton>
        <span className="w-12 text-center text-xs tabular-nums text-muted-foreground">{Math.round(zoom * 100)}%</span>
        <ToolButton label="Zoom in" onClick={() => zoomBy(1.25)}><ZoomIn /></ToolButton>
        <ToolButton label="Fit room" onClick={() => window.dispatchEvent(new Event("editor:fit"))}><Maximize /></ToolButton>
        <ToolButton label="Snap to grid" active={snapOn} onClick={st.toggleSnap}><Magnet /></ToolButton>
        <ToolButton label="Show grid" active={showGrid} onClick={st.toggleGrid}><Grid2x2 /></ToolButton>
        <div className="mx-1 h-6 w-px bg-border" />
        <Button variant="ghost" size="sm" className="h-8" onClick={() => setGridOpen(true)}><Grid3x3 /> {mode === "parking" ? "Rows of bays" : <>Rows &amp; columns</>}</Button>
        <Button variant="ghost" size="sm" className="h-8" onClick={() => setRenumberOpen(true)}><ListOrdered /> {mode === "parking" ? "Number bays" : "Number seats"}</Button>
        <div className="flex-1" />
        <Button variant="ghost" size="sm" className="h-8" onClick={() => setThreeDOpen(true)} title="Preview the current drawing in 3D">
          <Box /> 3D
        </Button>
        {actions}
      </header>
      <div className="flex min-h-0 flex-1">
        <LeftSidebar templatesPanel={templatesPanel} mode={mode} />
        <main className="min-w-0 flex-1">
          <EditorCanvas categoryColors={categoryColors} highlightIds={highlightIds} planImagePath={plan?.has ? plan.path : null} />
        </main>
        <PropertiesPanel categories={categories} zones={zones} mode={mode} plan={plan} />
      </div>
      <GridGeneratorDialog open={gridOpen} onOpenChange={setGridOpen} categories={categories} mode={mode} />
      <RenumberDialog open={renumberOpen} onOpenChange={setRenumberOpen} />
      <Dialog open={threeDOpen} onOpenChange={setThreeDOpen}>
        <DialogContent size="xl" className="max-w-[min(1200px,calc(100vw-2rem))]">
          <DialogHeader>
            <DialogTitle>3D preview</DialogTitle>
            <DialogDescription>Generated from the current drawing, including unsaved changes. Click a seat to highlight it.</DialogDescription>
          </DialogHeader>
          {threeDOpen ? <ThreeDPreview categoryColors={categoryColors} /> : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ThreeDPreview({ categoryColors }: { categoryColors: Record<string, string> }) {
  const doc = useEditor((s) => s.doc);
  const [picked, setPicked] = React.useState<Set<string>>(new Set());
  return (
    <div className="h-[70vh]">
      <LazyRoom3D
        doc={doc}
        categoryColors={categoryColors}
        selectedIds={picked}
        onSeatClick={(id) => setPicked((p) => (p.has(id) ? new Set() : new Set([id])))}
      />
    </div>
  );
}
