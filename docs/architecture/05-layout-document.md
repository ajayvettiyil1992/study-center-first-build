# Layout document and floor designer

The layout document is the single source of truth for a room's floor plan. The 2D designer edits it, the 3D view (M3) renders it, and publishing turns it into bookable `Seat` rows. The server validates every save; the frontend is never trusted.

* Backend: `backend/apps/layouts/document.py` (JSON Schema plus semantic checks)
* Frontend types: `frontend/src/editor/types.ts`

## Format (`layout_version: 1`)

```json
{
  "layout_version": 1,
  "unit": "cm",
  "room": { "width": 1000, "height": 800 },
  "grid": { "size": 10 },
  "objects": [
    { "id": "seat-a01", "type": "seat", "seatNumber": "A01",
      "x": 120, "y": 180, "width": 60, "height": 60, "rotation": 0,
      "groupId": null, "locked": false,
      "properties": { "category": "premium", "tier": "premium", "hasPowerSocket": true, "zone": null } },
    { "id": "wall-n", "type": "wall", "x": 0, "y": 0, "width": 1000, "height": 15, "rotation": 0 },
    { "id": "door-1", "type": "door", "x": 800, "y": 785, "width": 90, "height": 10, "rotation": 0,
      "properties": { "swing": "right" } }
  ]
}
```

| Field | Rule |
|---|---|
| `type` | `seat`, `desk`, `chair`, `table`, `round_table`, `wall`, `door`, `window`, `partition`, `cabinet`, `label` |
| `id` | `^[A-Za-z0-9_-]{1,64}$`, unique within the document. For seats it is the stable identity, stored as `Seat.layout_key`. |
| `seatNumber` | Required for seats, 1–20 characters, unique within the room (case-insensitive) |
| `properties` | Closed set: `category` (seat category code), `tier`, `hasPowerSocket`, `zone` (study zone code), `color`, `swing`, `fontSize` |
| Limits | At most 3000 objects; room between 50 cm and 1 km |

## Canonical geometry

* Units are **centimetres**. The origin is the room's top-left corner; +x points right, +y points down.
* `(x, y)` is the top-left corner of the **unrotated** box. `rotation` is degrees clockwise about the **box centre**, in the range [0, 360).
* Walls, partitions, doors and windows are boxes too: `width` is the length, `height` is the thickness.
* **Seat orientation:** a seat's front (desk side) is its local top edge (−y). Rotation 0 faces the top of the room.
* Conversions:
  * 2D (Konva): the stage is scaled by `zoom` (px per cm). Each object is a `Group` at its centre with `offset = (w/2, h/2)`.
  * 3D (M3): world metres = cm / 100, with world `z` = document `y`.

## Validation levels

| When | Checks |
|---|---|
| Every draft save (`PUT /layouts/{room}/draft/`) | JSON Schema, unique object ids, unique seat numbers |
| Preview (`POST …/validate/`) and publish | The above, plus: object centres inside the room, seat categories exist (system or organization), zones exist in the room. Warnings (not blocking): seat overlap (bounding-box approximation), more seats than the room capacity, no seats. |

## Lifecycle

```
open designer ──► computed draft (revision 0, nothing stored; the room is not yet "designed")
      │ first save / apply template / publish
      ▼
Layout.draft_document  ──save (optimistic concurrency: base_revision)──►  revision n+1
      │ publish (one transaction, Layout and Room rows locked)
      ▼
LayoutVersion vN (immutable) + LayoutObject index + Seat sync + Room size updated
```

**Seat sync on publish:**
* Seats are matched by `layout_key == object.id`, so a seat keeps its database identity (and, from M4, its booking history) when it is moved, re-categorised or renumbered.
* Renumbering runs in two phases (temporary numbers first), so swapping A01 and A02 never violates the unique constraint.
* New seat objects become new `Seat` rows.
* Live seats missing from the drawing are soft-deleted, **unless a registered removal guard objects** (`apps/layouts/hooks.py`). The M4 booking engine registers a guard that refuses to remove seats with future reservations; publishing then fails with 409 and lists them.
* Once a room has a layout, the designer owns its seat inventory. The Seats API refuses to create or delete seats there, and refuses to change number, geometry, category or zone (409/400). Operational fields (maintenance status, active flag, notes, facilities) stay editable.

## Templates

* `SeatingTemplate` has an owner: the platform (`organization = NULL`, read-only), an organization, or a single branch. Its content lives in immutable `TemplateVersion` rows.
* **Apply** copies a pinned template version into the room draft and records `draft_source_template_version`. Publishing stores that reference on the `LayoutVersion`. Creating a new template version therefore never changes rooms (or, in M7, events) that already used the template.
* A template that has been used cannot be deleted (409). It can be renamed, and new versions can be added.
* 8 platform templates are generated in code (`system_templates.py`): standard rows, examination hall, group study, U-shaped, classroom, premium cubicles, conference, blank.

## Designer features (frontend `src/editor/`)

| Area | Features |
|---|---|
| Library | Study, premium, cubicle and exam seats; desk; chair; table; round table; cabinet; wall; partition; door; window; text label. Add by drag-and-drop or by click. |
| Drawing | Wall and partition tools (click-drag, snaps orthogonal near 0°/90°) |
| Editing | Select, shift-select, marquee select; drag with multi-select and snap-to-grid; resize and rotate (Transformer with 45° snaps); arrow-key nudge; duplicate; copy/paste; delete; lock; group/ungroup; align ×6; distribute ×2 |
| Generators | Row and column grid (size, spacing, facing, category, numbering pattern, clash detection, live preview); auto-numbering in reading order with row tolerance |
| View | Zoom (wheel around the cursor, buttons, fit), pan (Space+drag, H tool), grid, rulers, metres or feet |
| Safety | Undo/redo (100 steps), unsaved-changes guard, live highlighting of duplicate numbers and out-of-room objects, server preview with "Show" links to offending objects, revision-conflict handling |
| Room workflow | Save draft, Preview, Publish (with notes and a summary), History (preview and restore any version), Apply template (replace or keep room size), Save as template |

Shortcuts: Del, Ctrl+D, Ctrl+C/V, Ctrl+Z/Y, Ctrl+A, Ctrl+G / Ctrl+Shift+G, R / Shift+R, V, H, Esc, arrows (Shift ×10), Ctrl+S.
