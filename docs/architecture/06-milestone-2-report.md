# Milestone 2 report: 2D floor-plan designer and seating templates

## Delivered

**Backend (`apps/layouts`)**
* Models:
  * `Layout`: one per room; holds the draft and an optimistic-concurrency revision.
  * `LayoutVersion`: immutable design history.
  * `LayoutObject`: relational index of each published version, linked to seats.
  * `SeatingTemplate` / `TemplateVersion`: platform, organization or branch owned.
* Layout document schema with two validation levels (see [05-layout-document.md](05-layout-document.md)).
* Atomic publish with seat sync: identity kept by `layout_key`, two-phase renumbering, soft-delete of removed seats behind pluggable removal guards (used by M4), room size written back.
* Endpoints, all keyed by room:
  * Under `/layouts/{room}/`: `draft/`, `validate/`, `publish/`, `versions/`, `versions/{n}/`, `versions/{n}/restore/`, `apply-template/`, `save-as-template/`.
  * `/seating-templates/`: CRUD, plus `versions/` and `duplicate/`.
  * `/public/room-layouts/{room}/`: published layout only, for the customer seat map and 3D view.
* 8 platform templates generated in code and seeded by migration. Template deletion is blocked once a template has been used.
* The Seats API defers to the designer for designed rooms. The room list exposes `has_layout` and `layout_version`.
* Permissions: `layouts.manage` (branch-scoped) to edit and publish. `templates.manage` to manage templates; org-wide templates need an org-wide grant, while branch managers can create branch-only templates.

**Frontend**
* CAD-style designer (`src/editor/`), React Konva, code-split (350 kB chunk, loaded only on designer routes). Features are listed in 05-layout-document.md.
* Room designer page: draft save, server preview, publish with summary, design history with restore, templates panel (apply or keep size), save-as-template.
* Seating templates library: SVG previews, filters, create (blank or from any template), rename, duplicate, versions, delete. Template designer: each save creates a new version.
* Floor designer index with layout status. Links from the Rooms page. Seats-page banner for designed rooms.

## Bugs and issues found and fixed during verification

| Found by | Issue | Fix |
|---|---|---|
| Backend tests | `LayoutObject` reverse accessor named `objects` shadowed the `LayoutVersion` manager | Renamed it to `layout_objects` (migration 0003) |
| Validation of seeded data | The U-shaped template had two overlapping seats | Generator fixed |
| Design review | Group-study seats faced away from their tables under the seat-orientation convention | Generator fixed; migration 0004 refreshes the stored platform templates |
| Playwright | Infinite render loop: a zustand selector returned a new array on every call | `useShallow` |
| Playwright | `/auth/refresh/` shared the strict 10/min login throttle, so normal navigation hit 429 and the SPA treated 429 as logged out | Separate `auth_refresh` scope (60/min). Client retries 429/5xx/network errors with backoff and only treats 401 as logout. |
| Playwright | A refresh response lost mid-flight (reload or tab close) left a blacklisted cookie, which logged the user out | 30 s reuse grace for *rotated* tokens; tokens revoked by logout are never revived (tested) |
| Playwright | The success toast covered the toolbar's Publish button | Toasts moved to the bottom-right |
| Visual review | The examination category was red, the same colour as error highlighting | Recoloured to teal (migration 0003, only if unchanged) |
| Housekeeping | E2E runs wrote into the development database | E2E now uses its own `study_center_e2e` database, created automatically; the test rows left in dev were removed |

## Verification

| Check | Result |
|---|---|
| `pytest` (PostgreSQL 16) | ✅ 79 passed (17 new layout/template tests, 2 new auth tests) |
| `ruff`, `makemigrations --check` | ✅ clean |
| `vitest` | ✅ 26 passed (14 editor: geometry, align/distribute, duplicate/group, grid generator, renumbering, problem detection, undo/redo, locking, clipboard; 1 refresh-retry test) |
| `tsc` strict, `vite build` | ✅ |
| **Playwright (real Chromium, Django, PostgreSQL)** | ✅ 2 passed, stable across repeated runs (~30 s) |
| Production compose stack rebuilt | ✅ migrations including template seeding; designer route and public layout endpoint served through Nginx |

### Playwright coverage
* **WF2:** drag a seat from the library onto the canvas → edit its number → generate a 2×3 grid → group → draw a wall → undo/redo → save → server preview → publish → API confirms 7 seats with the right numbers.
* **WF3:** save as template → history shows v1 → apply the template in another room → publish → identical seats → the templates library shows "Used 1×".
* All 8 platform templates are listed. Applying the exam hall with "keep size" flags out-of-room seats, and Publish stays disabled. The Seats page defers to the designer.

## Acceptance workflows

* **WF2 (Floor design, 2D part):** ✅. The 3D preview follows in M3; the toolbar shows a disabled "3D · M3" button.
* **WF3 (Template creation and reuse for another room):** ✅. Reuse for **events** arrives with M7; the immutability guarantee it relies on is already enforced and tested (`test_editing_template_does_not_change_published_rooms`).

## Notes

* Seat overlap uses a bounding-box approximation and is a warning, not an error, because rotated seats can legitimately sit close together.
* Template version notes in the template designer use a browser prompt. A proper dialog is a small polish item for M11.
* Development run commands: `npm run e2e` (needs the dev Postgres container); `npx playwright test --ui` for debugging.
