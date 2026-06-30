# Allocation Panel — Design

- **Date:** 2026-06-30
- **Control:** `jj_Grids.ReadOnlySubgrid` (Power Apps Component Framework, virtual/React)
- **Status:** Approved (pending spec review)

## Background

`ReadOnlySubgrid` is a read-only dataset PCF control for model-driven apps. It
renders a bound subgrid/view in a FluentUI `DetailsList`, hides the command bar,
and supports sort/group/filter/column tools plus click-through navigation. Today,
clicking a row opens that row's record via `context.navigation.openForm`.

This feature adds an **allocation workflow** on top of the existing grid. The grid
lists **Project Data** rows (with some related **Allocation** columns shown).
Clicking a Project row opens the **native Allocation form in a right-docked side
pane**, letting the user assign the project to a crew/contractor — creating the
allocation if none exists, or editing it if one does. **Project Data is never
written; only the Allocation record changes.**

## Decisions (confirmed with user)

1. **Cardinality:** Project → Allocation is **1:1**. The panel always targets that
   single allocation (create if missing, edit if present).
2. **Crew vs contractor:** Both internal crews and external contractors live in a
   **single shared Resource table** with an Internal/External type column; the
   Allocation has **one lookup** to it. The form's resource picker is a field on
   the native Allocation form (not rebuilt by this control).
3. **Form fields:** Many fields, mapped later by the user — all defined on the
   **native Dataverse Allocation form**, so no control change is needed when fields
   change.
4. **Host:** **Model-driven app** — the full Xrm client API (`Xrm.App.sidePanes`)
   and `context.webAPI` are available.
5. **Approach:** **Native Allocation form in a right-docked side pane**
   (`Xrm.App.sidePanes`). Chosen over a custom Fluent panel (would rebuild every
   field + validation) and over `openForm` modal (not right-docked).
6. **Row-click behavior:** **Replace entirely.** Row-click opens the Allocation
   panel only; the Project record is no longer opened from this grid. Lookup-cell
   links keep their existing navigation to related records.
7. **Configurable, not hardcoded:** Allocation table + project-lookup names are
   **manifest input properties** so the control stays reusable and testable.
8. **Auto-refresh:** After the allocation is saved in the pane, the grid's
   Allocation columns **auto-refresh** via a `modifiedon` poller (no form script
   required).

## Goals

- Click a Project row → native Allocation form opens in a right-docked side pane.
- No existing allocation → create form, pre-linked to the clicked Project.
- Existing allocation → edit that record.
- Only the Allocation table is ever written; Project Data stays read-only.
- After a save, the grid's Allocation columns refresh automatically.
- Grid's existing read-only rendering and column tools are unchanged.

## Non-goals (v1 / YAGNI)

- No custom-built allocation form fields, validation, or business rules — all
  delegated to the native form.
- No support for >1 allocation per project (1:1 only).
- No bulk assignment / multi-row selection.
- No offline behavior for the panel (requires the model-driven host).

## Architecture & module boundaries

Follows the codebase's existing layering: `index.ts` = PCF lifecycle + side
effects; pure logic in its own module; component = rendering.

### `ReadOnlySubgrid/allocationPane.ts` (new — pure, unit-tested)

Framework-agnostic helpers, mirroring `gridLogic.ts` (no React/DOM/Xrm):

- `buildAllocationFilter(projectLookup: string, projectId: string): string`
  — OData `$filter` to find an allocation for a project
  (`_<projectLookup>_value eq <guid>`; GUID braces stripped).
- `pickExistingAllocationId(records): string | null`
  — returns the single allocation id, or `null`; if multiple exist (shouldn't
  under 1:1), returns the first deterministically.
- `buildPaneNavigation(config, projectRef, existingAllocationId): PageInput`
  — builds the side-pane navigation object: **edit** (`entityId` set) when an id
  is supplied, otherwise **create** with the Project pre-linked via the lookup.
  Honors optional `allocationFormId`. No side effects.
- `buildAllocationProbe(config, projectId, existingAllocationId): string`
  — OData query used by the save-poller: reads `modifiedon` of the existing
  record (edit) or detects a newly created record by the project lookup (create).
- `detectSaveChange(baseline, latest): { changed: boolean; nextBaseline }`
  — pure comparison: a save happened when a record appears (create) or
  `modifiedon` advances past the baseline (edit). Returns the next baseline.

### `ReadOnlySubgrid/index.ts` (changed — side effects only)

- New `onAssignProject(projectEntity, projectId, projectName)` callback replaces
  the row-open wiring. It:
  1. Reads config (`allocationEntityName`, `allocationProjectLookup`, optional
     `paneTitle`/`paneWidth`/`allocationFormId`). If required config is missing →
     `console.error` and no-op.
  2. `context.webAPI.retrieveMultipleRecords(allocationEntityName,
     "?$select=<id>&$filter=" + buildAllocationFilter(...) + "&$top=1")`.
  3. `existingId = pickExistingAllocationId(result.entities)`.
  4. `pageInput = buildPaneNavigation(config, projectRef, existingId)`.
  5. Opens/reuses a **single** right-docked pane (fixed `paneId`) via a small
     `getXrm()` wrapper around `Xrm.App.sidePanes`; sets title/width;
     `pane.navigate(pageInput)`.
  6. Starts the save-poller (below).
- A small `getXrm()` helper resolves the host `Xrm` (e.g. `window.Xrm` /
  `window.parent.Xrm` / `window.top.Xrm`), returning `undefined` when unavailable.
- The poller interval is cleared on a new assign and in `destroy()`.

### `ReadOnlySubgrid/components/ReadOnlySubgridComponent.tsx` (minimal change)

- The row-click handler calls `props.onAssignProject(entityName, entityId, name)`
  instead of `props.onOpenRecord(...)`.
- Lookup-cell links keep calling `onOpenRecord` (unchanged navigation to the
  looked-up record).

### `ReadOnlySubgrid/ControlManifest.Input.xml` (changed)

- Add `<uses-feature name="WebAPI" required="true" />`.
- Add input properties (see Configuration).

## Configuration (manifest input properties)

| Property | Type | Required | Purpose |
|---|---|---|---|
| `allocationEntityName` | SingleLine.Text | Yes | Logical name of the Allocation table (e.g. `jj_allocation`). |
| `allocationProjectLookup` | SingleLine.Text | Yes | Logical name of the lookup on Allocation pointing to the Project. Used to find the existing allocation (`_<lookup>_value eq <projectId>`) and to pre-set the Project on create. |
| `paneTitle` | SingleLine.Text | No | Side-pane title (default `"Allocation"`). |
| `paneWidth` | Whole.None | No | Pane width in px (default `420`). |
| `allocationFormId` | SingleLine.Text | No | Specific Allocation form to open; default form if blank. |

The parent Project's entity name, id, and primary name come from the clicked
row's `getNamedReference()` (already read in `index.ts`); no property needed.

## Data flow

1. User clicks a Project row → component calls
   `onAssignProject(projectEntity, projectId, projectName)`.
2. `index.ts` reads config, builds the filter, and queries `webAPI` for an
   existing allocation; computes `existingId`.
3. Builds the pane `pageInput` (edit vs create) and opens/reuses the right-docked
   side pane, navigating it to the native Allocation form.
4. User fills/edits the form and **saves** → Dataverse writes only the Allocation,
   honoring its validation/business rules. (On create, the Project lookup is
   pre-set.)
5. The save-poller detects the change and calls
   `context.parameters.dataset.refresh()`, reloading the grid's Allocation columns.

## Auto-refresh mechanism

- On pane open, capture a **baseline**: existing allocation's `modifiedon` (edit),
  or "none exists" (create).
- A poller (~every 2500 ms, only while the pane is open) re-queries via
  `buildAllocationProbe` + `detectSaveChange`:
  - **Create:** an allocation now exists for the project → saved.
  - **Edit:** `modifiedon` advanced past baseline → saved.
- On change → `dataset.refresh()`, then advance the baseline so subsequent saves
  in the same session are also caught.
- Poller stops when: the pane is closed (with one final check-and-refresh as a
  safety net), a new row-click starts a new assign, `destroy()` runs, or an
  inactivity cap (a few minutes) elapses — so nothing runs forever.

## Error handling & edge cases

- **Xrm / side panes unavailable** (PCF harness or non-model-driven host) →
  `console.warn` and no-op. The panel therefore cannot be exercised in the local
  harness; it is verified in the model-driven app.
- **Web API retrieve fails** → log and abort (do **not** blindly open create —
  avoids accidental duplicate allocations).
- **Multiple allocations found** (shouldn't under 1:1) → take the first
  deterministically; logged.
- **Row with no resolvable id/reference** → no-op.
- **Pane reuse:** a single fixed `paneId`; repeated clicks navigate/replace the
  same pane rather than stacking panes.

## Testing strategy

- **Pure helpers (`allocationPane.ts`)** — full Jest unit tests mirroring
  `gridLogic.test.ts`:
  - `buildAllocationFilter` formats `_<lookup>_value eq <guid>` (braces stripped).
  - `pickExistingAllocationId`: none → `null`; one → id; many → first.
  - `buildPaneNavigation`: existing id → edit shape (`entityId`, no create data);
    `null` → create shape (Project pre-linked, no `entityId`); optional `formId`.
  - `buildAllocationProbe` query shape (edit vs create).
  - `detectSaveChange`: create (record appears) → changed; edit (`modifiedon`
    advances) → changed; unchanged → not changed; baseline advances correctly.
- **Component test** — the existing row-open test is updated to assert
  `onAssignProject` fires with the correct reference; lookup-link click still
  calls `onOpenRecord`.
- **`index.ts`** side effects (webAPI, sidePanes, timer, `dataset.refresh`) are
  not unit-tested — consistent with the current codebase (index.ts has no unit
  tests). Verified manually in the model-driven app.

## Deployment note

The control already requires the Power Platform CLI (`pac`) + .NET SDK to package
and import the solution. This feature adds the `WebAPI` feature usage and new input
properties; the control must be rebuilt and the solution re-imported, and the
control re-configured on the grid with the new properties.
