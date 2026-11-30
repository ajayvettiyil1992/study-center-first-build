import { create } from "zustand";
import type { DisplayUnit } from "./geometry";
import * as ops from "./operations";
import type { LayoutDocument, LayoutObject } from "./types";

export type Tool = "select" | "pan" | "wall" | "partition";

const HISTORY_LIMIT = 100;

interface EditorState {
  doc: LayoutDocument;
  selected: string[];
  past: LayoutDocument[];
  future: LayoutDocument[];
  dirty: boolean;
  tool: Tool;
  zoom: number; // screen px per cm
  pan: { x: number; y: number }; // stage offset in px
  snapToGrid: boolean;
  showGrid: boolean;
  unit: DisplayUnit;
  clipboard: LayoutObject[];

  load: (doc: LayoutDocument) => void;
  markSaved: () => void;
  /** Apply a document change as one undoable step. */
  commit: (update: (doc: LayoutDocument) => LayoutDocument) => void;
  undo: () => void;
  redo: () => void;

  select: (ids: string[], additive?: boolean) => void;
  clearSelection: () => void;
  selectAll: () => void;

  addObjects: (objects: LayoutObject[], select?: boolean) => void;
  updateObject: (id: string, patch: Partial<LayoutObject>) => void;
  updateSelected: (patch: (o: LayoutObject) => Partial<LayoutObject>) => void;
  deleteSelected: () => void;
  duplicateSelected: () => void;
  copySelected: () => void;
  paste: () => void;
  nudge: (dx: number, dy: number) => void;
  rotateSelected: (delta: number) => void;
  align: (mode: ops.Align) => void;
  distribute: (axis: "x" | "y") => void;
  group: () => void;
  ungroup: () => void;
  setRoomSize: (width: number, height: number) => void;
  setGridSize: (size: number) => void;

  setTool: (tool: Tool) => void;
  setView: (zoom: number, pan: { x: number; y: number }) => void;
  toggleSnap: () => void;
  toggleGrid: () => void;
  setUnit: (unit: DisplayUnit) => void;
}

const ids = (list: string[]) => new Set(list);

export const useEditor = create<EditorState>((set, get) => ({
  doc: { layout_version: 1, unit: "cm", room: { width: 1000, height: 800 }, grid: { size: 10 }, objects: [] },
  selected: [],
  past: [],
  future: [],
  dirty: false,
  tool: "select",
  zoom: 0.8,
  pan: { x: 40, y: 40 },
  snapToGrid: true,
  showGrid: true,
  unit: "m",
  clipboard: [],

  load: (doc) => set({ doc, selected: [], past: [], future: [], dirty: false }),
  markSaved: () => set({ dirty: false }),

  commit: (update) => {
    const { doc, past } = get();
    const next = update(doc);
    if (next === doc) return;
    set({ doc: next, past: [...past, doc].slice(-HISTORY_LIMIT), future: [], dirty: true });
  },
  undo: () => {
    const { past, doc, future } = get();
    if (!past.length) return;
    const prev = past[past.length - 1];
    const live = new Set(prev.objects.map((o) => o.id));
    set({ doc: prev, past: past.slice(0, -1), future: [doc, ...future], dirty: true,
          selected: get().selected.filter((id) => live.has(id)) });
  },
  redo: () => {
    const { past, doc, future } = get();
    if (!future.length) return;
    const next = future[0];
    const live = new Set(next.objects.map((o) => o.id));
    set({ doc: next, past: [...past, doc], future: future.slice(1), dirty: true,
          selected: get().selected.filter((id) => live.has(id)) });
  },

  select: (list, additive = false) => {
    const objects = get().doc.objects;
    const expanded = ops.expandGroups(objects, list);
    if (!additive) return set({ selected: expanded });
    const current = new Set(get().selected);
    const allIn = expanded.every((id) => current.has(id));
    expanded.forEach((id) => (allIn ? current.delete(id) : current.add(id)));
    set({ selected: Array.from(current) });
  },
  clearSelection: () => set({ selected: [] }),
  selectAll: () => set({ selected: get().doc.objects.map((o) => o.id) }),

  addObjects: (objects, select = true) => {
    get().commit((d) => ({ ...d, objects: [...d.objects, ...objects] }));
    if (select) set({ selected: objects.map((o) => o.id) });
  },
  updateObject: (id, patch) => get().commit((d) => ({ ...d, objects: ops.patchObjects(d.objects, ids([id]), () => patch) })),
  updateSelected: (patch) => {
    const sel = ids(get().selected);
    if (!sel.size) return;
    get().commit((d) => ({ ...d, objects: ops.patchObjects(d.objects, sel, patch) }));
  },
  deleteSelected: () => {
    const sel = ids(get().selected);
    if (!sel.size) return;
    get().commit((d) => ({ ...d, objects: d.objects.filter((o) => !sel.has(o.id) || o.locked) }));
    set({ selected: [] });
  },
  duplicateSelected: () => {
    const { doc, selected } = get();
    const source = doc.objects.filter((o) => selected.includes(o.id));
    if (!source.length) return;
    const { objects, copies } = ops.duplicateObjects(doc.objects, source);
    get().commit((d) => ({ ...d, objects }));
    set({ selected: copies.map((c) => c.id) });
  },
  copySelected: () => {
    const { doc, selected } = get();
    set({ clipboard: doc.objects.filter((o) => selected.includes(o.id)) });
  },
  paste: () => {
    const { clipboard, doc } = get();
    if (!clipboard.length) return;
    const { objects, copies } = ops.duplicateObjects(doc.objects, clipboard, 40);
    get().commit((d) => ({ ...d, objects }));
    set({ selected: copies.map((c) => c.id), clipboard: copies });
  },
  nudge: (dx, dy) => {
    const sel = ids(get().selected);
    if (!sel.size) return;
    get().commit((d) => ({ ...d, objects: ops.moveObjects(d.objects, sel, dx, dy) }));
  },
  rotateSelected: (delta) => {
    const sel = ids(get().selected);
    if (!sel.size) return;
    get().commit((d) => ({ ...d, objects: ops.rotateObjects(d.objects, sel, delta) }));
  },
  align: (mode) => get().commit((d) => ({ ...d, objects: ops.alignObjects(d.objects, ids(get().selected), mode) })),
  distribute: (axis) =>
    get().commit((d) => ({ ...d, objects: ops.distributeObjects(d.objects, ids(get().selected), axis) })),
  group: () => get().commit((d) => ({ ...d, objects: ops.groupObjects(d.objects, ids(get().selected)) })),
  ungroup: () => get().commit((d) => ({ ...d, objects: ops.ungroupObjects(d.objects, ids(get().selected)) })),
  setRoomSize: (width, height) => get().commit((d) => ({ ...d, room: { width, height } })),
  setGridSize: (size) => get().commit((d) => ({ ...d, grid: { size } })),

  setTool: (tool) => set({ tool }),
  setView: (zoom, pan) => set({ zoom: Math.min(8, Math.max(0.05, zoom)), pan }),
  toggleSnap: () => set({ snapToGrid: !get().snapToGrid }),
  toggleGrid: () => set({ showGrid: !get().showGrid }),
  setUnit: (unit) => set({ unit }),
}));

export const selectSelectedObjects = (s: EditorState) => s.doc.objects.filter((o) => s.selected.includes(o.id));
