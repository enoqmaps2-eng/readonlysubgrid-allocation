# Allocation Panel Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make clicking a Project row in the ReadOnlySubgrid open the native Dataverse Allocation form in a right-docked side pane (create if none exists, edit if present), and auto-refresh the grid's Allocation columns after the allocation is saved.

**Architecture:** Add an "allocation mode" that follows the codebase's existing layering — pure, unit-tested helpers in a new `allocationPane.ts` (mirroring `gridLogic.ts`), side effects (`webAPI`, `Xrm.App.sidePanes`, polling, `dataset.refresh`) isolated in `index.ts`, and a one-line behavioral swap in the React component (row-click calls `onAssignProject` instead of `onOpenRecord`; lookup links keep `onOpenRecord`).

**Tech Stack:** PCF (virtual/React control), TypeScript 4.9 (strict), React 16, FluentUI 8, `pcf-scripts` (build/lint), Jest + Testing Library.

## Global Constraints

- TypeScript strict mode; no `any` in production code (ESLint runs inside `npm run build`). Test files may use a localized `// eslint-disable-next-line @typescript-eslint/no-explicit-any` exactly where the existing tests already do.
- The pure module `allocationPane.ts` must NOT import React, FluentUI, the DOM, or `Xrm`. Only ambient `ComponentFramework` types are allowed (same rule as `gridLogic.ts`).
- All side effects (`context.webAPI`, `Xrm`, timers, `dataset.refresh`) live only in `index.ts`.
- The existing 44 tests must stay green at every commit.
- Build command: `npm run build` (must end with `Succeeded`). Test command: `npm test` (Jest).
- Allocation table + project-lookup logical names are control configuration, never hardcoded.
- Project Data is never written — only the Allocation record.

---

## File Structure

- **Create** `ReadOnlySubgrid/allocationPane.ts` — pure helpers + shared types (config, project ref, baseline, page input; query/decision/navigation builders).
- **Create** `tests/allocationPane.test.ts` — unit tests for every pure helper.
- **Modify** `ReadOnlySubgrid/ControlManifest.Input.xml` — add `WebAPI` feature + 5 input properties.
- **Modify** `ReadOnlySubgrid/components/ReadOnlySubgridComponent.tsx` — add `onAssignProject` prop; row handlers call it instead of `onOpenRecord`.
- **Modify** `tests/ReadOnlySubgridComponent.test.tsx` — wire `onAssignProject` mock; update row-click test; assert it does not fire on link click.
- **Modify** `ReadOnlySubgrid/index.ts` — config reader, `getXrm()`, `onAssignProject` wiring, side-pane open/reuse, save-poller, `destroy()` cleanup.

---

## Task 1: Manifest — Web API feature + input properties

**Files:**
- Modify: `ReadOnlySubgrid/ControlManifest.Input.xml`
- (Regenerated) `ReadOnlySubgrid/generated/ManifestTypes.d.ts`

**Interfaces:**
- Produces: 5 input properties accessible as `context.parameters.allocationEntityName`, `.allocationProjectLookup`, `.paneTitle`, `.paneWidth`, `.allocationFormId` (the first four/fifth are `StringProperty`; `paneWidth` is `WholeNumberProperty`).

- [ ] **Step 1: Add the input properties and WebAPI feature**

In `ReadOnlySubgrid/ControlManifest.Input.xml`, insert the following `<property>` elements immediately AFTER the closing `</data-set>` tag (line ~36) and BEFORE `<resources>`:

```xml
    <property
      name="allocationEntityName"
      display-name-key="Allocation table logical name"
      description-key="Logical name of the Allocation table to create/edit (e.g. jj_allocation)."
      of-type="SingleLine.Text"
      usage="input"
      required="true" />
    <property
      name="allocationProjectLookup"
      display-name-key="Allocation-to-Project lookup field"
      description-key="Logical name of the lookup on the Allocation that points to the Project (e.g. jj_projectid)."
      of-type="SingleLine.Text"
      usage="input"
      required="true" />
    <property
      name="paneTitle"
      display-name-key="Side pane title"
      description-key="Title shown on the allocation side pane. Defaults to 'Allocation'."
      of-type="SingleLine.Text"
      usage="input"
      required="false" />
    <property
      name="paneWidth"
      display-name-key="Side pane width (px)"
      description-key="Width of the allocation side pane in pixels. Defaults to 420."
      of-type="Whole.None"
      usage="input"
      required="false" />
    <property
      name="allocationFormId"
      display-name-key="Allocation form id"
      description-key="Optional specific Allocation form GUID to open; uses the default form when blank."
      of-type="SingleLine.Text"
      usage="input"
      required="false" />
```

Then change the `<feature-usage>` block (line ~46-48) from:

```xml
    <feature-usage>
      <uses-feature name="Utility" required="true" />
    </feature-usage>
```

to:

```xml
    <feature-usage>
      <uses-feature name="Utility" required="true" />
      <uses-feature name="WebAPI" required="true" />
    </feature-usage>
```

- [ ] **Step 2: Rebuild to regenerate the manifest types**

Run: `npm run build`
Expected: ends with `[build]  Succeeded` (ESLint clean, webpack `compiled successfully`).

- [ ] **Step 3: Confirm the generated types include the new properties**

Run: `grep -E "allocationEntityName|allocationProjectLookup|paneWidth" ReadOnlySubgrid/generated/ManifestTypes.d.ts`
Expected: all three names appear (as `StringProperty` / `WholeNumberProperty` members on `IInputs`).

- [ ] **Step 4: Commit**

```bash
git add ReadOnlySubgrid/ControlManifest.Input.xml ReadOnlySubgrid/generated/ManifestTypes.d.ts
git commit -m "feat(manifest): add allocation config properties and WebAPI feature"
```

---

## Task 2: Pure allocation helpers (`allocationPane.ts`) — TDD

**Files:**
- Create: `ReadOnlySubgrid/allocationPane.ts`
- Test: `tests/allocationPane.test.ts`

**Interfaces:**
- Consumes: ambient `ComponentFramework.WebApi.Entity` only.
- Produces (used by Task 4):
  - `interface IAllocationConfig { allocationEntityName: string; allocationProjectLookup: string; paneTitle: string; paneWidth: number; allocationFormId: string }`
  - `interface IProjectRef { entityName: string; id: string; name: string }`
  - `interface IAllocationBaseline { id: string | null; modifiedOn: string | null }`
  - `interface IEntityRecordPageInput { pageType: "entityrecord"; entityName: string; entityId?: string; formId?: string; data?: Record<string, string> }`
  - `normalizeGuid(id: string): string`
  - `primaryIdAttribute(entityName: string): string`
  - `buildAllocationQuery(config: IAllocationConfig, projectId: string): string`
  - `readAllocationState(records: ComponentFramework.WebApi.Entity[] | undefined, idAttribute: string): IAllocationBaseline`
  - `detectSaveChange(baseline: IAllocationBaseline, current: IAllocationBaseline): boolean`
  - `buildPaneNavigation(config: IAllocationConfig, projectRef: IProjectRef, existingAllocationId: string | null): IEntityRecordPageInput`

- [ ] **Step 1: Write the failing tests**

Create `tests/allocationPane.test.ts`:

```typescript
import {
    normalizeGuid,
    primaryIdAttribute,
    buildAllocationQuery,
    readAllocationState,
    detectSaveChange,
    buildPaneNavigation,
    IAllocationConfig,
    IProjectRef,
} from "../ReadOnlySubgrid/allocationPane";

const config: IAllocationConfig = {
    allocationEntityName: "jj_allocation",
    allocationProjectLookup: "jj_projectid",
    paneTitle: "Allocation",
    paneWidth: 420,
    allocationFormId: "",
};

const projectRef: IProjectRef = {
    entityName: "jj_project",
    id: "11111111-1111-1111-1111-111111111111",
    name: "High River Gate",
};

describe("normalizeGuid", () => {
    it("strips braces and lowercases", () => {
        expect(normalizeGuid("{ABCDEF12-0000-0000-0000-000000000000}")).toBe(
            "abcdef12-0000-0000-0000-000000000000"
        );
    });
    it("passes a clean guid through", () => {
        expect(normalizeGuid("abc")).toBe("abc");
    });
});

describe("primaryIdAttribute", () => {
    it("appends 'id' to the entity logical name", () => {
        expect(primaryIdAttribute("jj_allocation")).toBe("jj_allocationid");
    });
});

describe("buildAllocationQuery", () => {
    it("selects id + modifiedon and filters by the project lookup", () => {
        expect(buildAllocationQuery(config, "{ABC}")).toBe(
            "?$select=jj_allocationid,modifiedon&$filter=_jj_projectid_value eq abc&$top=1"
        );
    });
});

describe("readAllocationState", () => {
    it("returns nulls for an empty / undefined result", () => {
        expect(readAllocationState([], "jj_allocationid")).toEqual({
            id: null,
            modifiedOn: null,
        });
        expect(readAllocationState(undefined, "jj_allocationid")).toEqual({
            id: null,
            modifiedOn: null,
        });
    });
    it("reads id and modifiedon from the first record", () => {
        const records = [
            { jj_allocationid: "a1", modifiedon: "2026-06-30T10:00:00Z" },
        ] as unknown as ComponentFramework.WebApi.Entity[];
        expect(readAllocationState(records, "jj_allocationid")).toEqual({
            id: "a1",
            modifiedOn: "2026-06-30T10:00:00Z",
        });
    });
});

describe("detectSaveChange", () => {
    it("is true when a record is newly created", () => {
        expect(
            detectSaveChange(
                { id: null, modifiedOn: null },
                { id: "a1", modifiedOn: "t1" }
            )
        ).toBe(true);
    });
    it("is true when modifiedon advances on an existing record", () => {
        expect(
            detectSaveChange(
                { id: "a1", modifiedOn: "t1" },
                { id: "a1", modifiedOn: "t2" }
            )
        ).toBe(true);
    });
    it("is false when nothing changed", () => {
        expect(
            detectSaveChange(
                { id: "a1", modifiedOn: "t1" },
                { id: "a1", modifiedOn: "t1" }
            )
        ).toBe(false);
    });
    it("is false when a previously-existing record disappears", () => {
        expect(
            detectSaveChange(
                { id: "a1", modifiedOn: "t1" },
                { id: null, modifiedOn: null }
            )
        ).toBe(false);
    });
});

describe("buildPaneNavigation", () => {
    it("builds an EDIT input when an allocation id is supplied", () => {
        expect(buildPaneNavigation(config, projectRef, "a1")).toEqual({
            pageType: "entityrecord",
            entityName: "jj_allocation",
            entityId: "a1",
        });
    });
    it("builds a CREATE input pre-linking the project when no id", () => {
        expect(buildPaneNavigation(config, projectRef, null)).toEqual({
            pageType: "entityrecord",
            entityName: "jj_allocation",
            data: {
                jj_projectid: "11111111-1111-1111-1111-111111111111",
                jj_projectidname: "High River Gate",
                jj_projectidtype: "jj_project",
            },
        });
    });
    it("includes the form id when configured", () => {
        const withForm = { ...config, allocationFormId: "form-guid" };
        expect(buildPaneNavigation(withForm, projectRef, "a1").formId).toBe(
            "form-guid"
        );
    });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx jest tests/allocationPane.test.ts`
Expected: FAIL — `Cannot find module '../ReadOnlySubgrid/allocationPane'`.

- [ ] **Step 3: Implement the module**

Create `ReadOnlySubgrid/allocationPane.ts`:

```typescript
/*
 * Author: Jeroen Jonckheer
 * Module: allocationPane
 *
 * Pure, framework-agnostic helpers for the allocation side-pane workflow.
 * No React / FluentUI / DOM / Xrm. Only ambient ComponentFramework types,
 * read-only. Side effects (webAPI, Xrm.App.sidePanes, timers,
 * dataset.refresh) live in index.ts; everything here is a plain function
 * and is unit-tested in tests/allocationPane.test.ts.
 */

/** Static configuration read from the control's input properties. */
export interface IAllocationConfig {
    allocationEntityName: string;
    allocationProjectLookup: string;
    paneTitle: string;
    paneWidth: number;
    allocationFormId: string;
}

/** The clicked Project row, used to link a new allocation back to it. */
export interface IProjectRef {
    entityName: string;
    id: string;
    name: string;
}

/** Snapshot of the allocation used to detect a save (create or update). */
export interface IAllocationBaseline {
    id: string | null;
    modifiedOn: string | null;
}

/** The entityrecord PageInput handed to Xrm side-pane navigate(). */
export interface IEntityRecordPageInput {
    pageType: "entityrecord";
    entityName: string;
    entityId?: string;
    formId?: string;
    data?: Record<string, string>;
}

/** Strip GUID braces and lowercase, so it is safe in an OData filter. */
export function normalizeGuid(id: string): string {
    return (id || "").replace(/[{}]/g, "").toLowerCase();
}

/** Dataverse primary-key attribute name for a custom table: <name>id. */
export function primaryIdAttribute(entityName: string): string {
    return entityName + "id";
}

/**
 * OData query that finds the (single) allocation for a project and selects
 * its id + modifiedon. Used both for the initial existence check and for
 * the save-detection poll.
 */
export function buildAllocationQuery(
    config: IAllocationConfig,
    projectId: string
): string {
    const idAttr = primaryIdAttribute(config.allocationEntityName);
    const guid = normalizeGuid(projectId);
    return (
        "?$select=" +
        idAttr +
        ",modifiedon&$filter=_" +
        config.allocationProjectLookup +
        "_value eq " +
        guid +
        "&$top=1"
    );
}

/** Extract { id, modifiedOn } from the first record (or nulls if none). */
export function readAllocationState(
    records: ComponentFramework.WebApi.Entity[] | undefined,
    idAttribute: string
): IAllocationBaseline {
    if (!records || records.length === 0) {
        return { id: null, modifiedOn: null };
    }
    const first = records[0] as Record<string, unknown>;
    const idVal = first[idAttribute];
    const modVal = first["modifiedon"];
    return {
        id: typeof idVal === "string" && idVal.length > 0 ? idVal : null,
        modifiedOn:
            typeof modVal === "string" && modVal.length > 0 ? modVal : null,
    };
}

/**
 * True when a save happened since the baseline: a record newly appeared
 * (create) or modifiedon advanced (update). A record disappearing
 * (delete) is not a save.
 */
export function detectSaveChange(
    baseline: IAllocationBaseline,
    current: IAllocationBaseline
): boolean {
    if (baseline.id === null) {
        return current.id !== null;
    }
    if (current.id === null) {
        return false;
    }
    return current.modifiedOn !== baseline.modifiedOn;
}

/**
 * Build the side-pane navigation target: EDIT (entityId) when an existing
 * allocation id is supplied, otherwise CREATE with the Project lookup
 * pre-set via the openForm lookup-default triple (<lookup>, <lookup>name,
 * <lookup>type).
 */
export function buildPaneNavigation(
    config: IAllocationConfig,
    projectRef: IProjectRef,
    existingAllocationId: string | null
): IEntityRecordPageInput {
    const input: IEntityRecordPageInput = {
        pageType: "entityrecord",
        entityName: config.allocationEntityName,
    };
    if (config.allocationFormId) {
        input.formId = config.allocationFormId;
    }
    if (existingAllocationId) {
        input.entityId = existingAllocationId;
        return input;
    }
    const lk = config.allocationProjectLookup;
    input.data = {
        [lk]: projectRef.id,
        [lk + "name"]: projectRef.name,
        [lk + "type"]: projectRef.entityName,
    };
    return input;
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx jest tests/allocationPane.test.ts`
Expected: PASS (all describe blocks green).

Then run the full suite: `npm test`
Expected: `Tests: 58 passed, 58 total` (44 existing + 14 new), 3 suites.

- [ ] **Step 5: Commit**

```bash
git add ReadOnlySubgrid/allocationPane.ts tests/allocationPane.test.ts
git commit -m "feat: add pure allocation-pane helpers with unit tests"
```

---

## Task 3: Component row-click → `onAssignProject` — TDD

**Files:**
- Modify: `ReadOnlySubgrid/components/ReadOnlySubgridComponent.tsx`
- Test: `tests/ReadOnlySubgridComponent.test.tsx`

**Interfaces:**
- Consumes: nothing new (callback is supplied by `index.ts` in Task 4).
- Produces: `IReadOnlySubgridComponentProps` gains `onAssignProject: (entityName: string, entityId: string) => void`. Row click/Enter now invokes `onAssignProject`; lookup links still invoke `onOpenRecord`.

- [ ] **Step 1: Update the tests to expect `onAssignProject`**

In `tests/ReadOnlySubgridComponent.test.tsx`, edit `renderGrid` (lines ~28-75):

1. Add to the `overrides` Partial type (after `onOpenRecord: jest.Mock;`):

```typescript
        onAssignProject: jest.Mock;
```

2. Add the mock (after `const onOpenRecord = overrides.onOpenRecord || jest.fn();`):

```typescript
    const onAssignProject = overrides.onAssignProject || jest.fn();
```

3. Pass the prop in the JSX (after `onOpenRecord={onOpenRecord}`):

```typescript
            onAssignProject={onAssignProject}
```

4. Return it (change the return to include `onAssignProject`):

```typescript
    return { ...utils, onOpenRecord, onAssignProject, onLoadMore, onSort, dataset };
```

Then replace the "opens the row record on row click" test (lines ~102-108) with:

```typescript
    it("assigns (opens the allocation panel) on row click", () => {
        const { container, onAssignProject, onOpenRecord } = renderGrid();
        const rows = container.querySelectorAll(".jj-readonly-subgrid-row");
        expect(rows.length).toBe(2);
        fireEvent.click(rows[0]);
        expect(onAssignProject).toHaveBeenCalledWith("account", "r1");
        expect(onOpenRecord).not.toHaveBeenCalled();
    });
```

And in the "opens the looked-up record on link click, not the row" test (lines ~110-122), add this assertion after the existing `onOpenRecord` checks (so the row's assign handler must not fire because the link stops propagation):

```typescript
        const { onAssignProject } = renderGrid();
        // NOTE: replace the whole test body's destructure to include
        // onAssignProject — see full version below.
```

Replace that entire test with:

```typescript
    it("opens the looked-up record on link click, not the row", () => {
        const { container, onOpenRecord, onAssignProject } = renderGrid();
        const link = container.querySelector(
            ".jj-readonly-subgrid-link"
        ) as HTMLElement;
        expect(link).toBeTruthy();
        expect(link.textContent).toBe("Jane Doe");
        fireEvent.click(link);
        // Lookup target (contact / c1), exactly once; the row's assign
        // handler must not fire because the link stops propagation.
        expect(onOpenRecord).toHaveBeenCalledTimes(1);
        expect(onOpenRecord).toHaveBeenCalledWith("contact", "c1");
        expect(onAssignProject).not.toHaveBeenCalled();
    });
```

- [ ] **Step 2: Run the component tests to verify they fail**

Run: `npx jest tests/ReadOnlySubgridComponent.test.tsx`
Expected: FAIL — the new test sees `onAssignProject` undefined / not called (row still calls `onOpenRecord`), and TypeScript/prop wiring for `onAssignProject` is missing.

- [ ] **Step 3: Add the prop and switch the row handlers**

In `ReadOnlySubgrid/components/ReadOnlySubgridComponent.tsx`:

1. In `IReadOnlySubgridComponentProps` (after the `onOpenRecord` line, ~106) add:

```typescript
    onAssignProject: (entityName: string, entityId: string) => void;
```

2. In the destructure (~114) add `onAssignProject`:

```typescript
    const { dataset, width, height, onOpenRecord, onAssignProject, onLoadMore, onSort } = props;
```

3. In `onRenderRow`'s `handleClick` and `handleKeyDown` (~466-475), change both `onOpenRecord(item._entityName, item._entityId)` calls to:

```typescript
            onAssignProject(item._entityName, item._entityId);
```

(There are two occurrences in that block — the click handler and the Enter/Space key handler. Leave the lookup-cell `onOpenRecord` calls in `renderLookupCell` untouched.)

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm test`
Expected: `Tests: 58 passed, 58 total`, 3 suites.

- [ ] **Step 5: Commit**

```bash
git add ReadOnlySubgrid/components/ReadOnlySubgridComponent.tsx tests/ReadOnlySubgridComponent.test.tsx
git commit -m "feat: row click opens allocation panel instead of the project record"
```

---

## Task 4: `index.ts` wiring — webAPI check, side pane, save-poller

**Files:**
- Modify: `ReadOnlySubgrid/index.ts`

**Interfaces:**
- Consumes: from `allocationPane.ts` — `IAllocationConfig`, `IProjectRef`, `IAllocationBaseline`, `primaryIdAttribute`, `buildAllocationQuery`, `readAllocationState`, `detectSaveChange`, `buildPaneNavigation`. From the component (Task 3) — supplies the `onAssignProject` prop.
- Produces: end-to-end behavior. No unit tests (browser/Xrm side effects), consistent with `index.ts` having no existing tests. Verified via `npm run build` + `npm test` here, and manually in the model-driven app.

- [ ] **Step 1: Add imports, constants, and the host/Xrm types at the top of `index.ts`**

After the existing imports (below the `ReadOnlySubgridComponent` import, ~line 30), add:

```typescript
import {
    IAllocationConfig,
    IProjectRef,
    IAllocationBaseline,
    IEntityRecordPageInput,
    primaryIdAttribute,
    buildAllocationQuery,
    readAllocationState,
    detectSaveChange,
    buildPaneNavigation,
} from "./allocationPane";

/** Fixed id so repeated clicks reuse one pane instead of stacking. */
const ALLOCATION_PANE_ID = "jj_allocation_pane";
/** Save-poll cadence and a safety cap so nothing runs forever. */
const POLL_INTERVAL_MS = 2500;
const POLL_MAX_TICKS = 120; // ~5 minutes at 2.5s

/** Minimal shape of the host Xrm side-panes API we depend on. */
interface ISidePane {
    navigate(pageInput: unknown): Promise<unknown>;
    select?(): void;
    close?(): void;
}
interface IXrmHost {
    App: {
        sidePanes: {
            getPane(paneId: string): ISidePane | undefined;
            createPane(paneOptions: {
                paneId?: string;
                title?: string;
                canClose?: boolean;
                width?: number;
            }): Promise<ISidePane>;
        };
    };
}

/**
 * Resolve the host Xrm (model-driven apps expose Xrm.App.sidePanes).
 * Tries window / parent / top / opener, guarding cross-origin access.
 * Returns undefined when unavailable (e.g. the PCF test harness), so the
 * caller can no-op gracefully.
 */
function getXrm(): IXrmHost | undefined {
    const w = window as unknown as {
        Xrm?: unknown;
        parent?: { Xrm?: unknown };
        top?: { Xrm?: unknown };
        opener?: { Xrm?: unknown };
    };
    const candidates: unknown[] = [];
    try {
        if (w.Xrm) candidates.push(w.Xrm);
    } catch (e) {
        /* ignore */
    }
    try {
        if (w.parent && w.parent.Xrm) candidates.push(w.parent.Xrm);
    } catch (e) {
        /* ignore */
    }
    try {
        if (w.top && w.top.Xrm) candidates.push(w.top.Xrm);
    } catch (e) {
        /* ignore */
    }
    try {
        if (w.opener && w.opener.Xrm) candidates.push(w.opener.Xrm);
    } catch (e) {
        /* ignore */
    }
    for (const c of candidates) {
        const x = c as IXrmHost;
        if (
            x &&
            x.App &&
            x.App.sidePanes &&
            typeof x.App.sidePanes.createPane === "function"
        ) {
            return x;
        }
    }
    return undefined;
}

/** Read the allocation config from input properties; null if not set. */
function readAllocationConfig(
    context: ComponentFramework.Context<IInputs>
): IAllocationConfig | null {
    const p = context.parameters;
    const entity = ((p.allocationEntityName && p.allocationEntityName.raw) || "").trim();
    const lookup = ((p.allocationProjectLookup && p.allocationProjectLookup.raw) || "").trim();
    if (!entity || !lookup) {
        return null;
    }
    const title = ((p.paneTitle && p.paneTitle.raw) || "").trim();
    const widthRaw = p.paneWidth && p.paneWidth.raw;
    const formId = ((p.allocationFormId && p.allocationFormId.raw) || "").trim();
    return {
        allocationEntityName: entity,
        allocationProjectLookup: lookup,
        paneTitle: title || "Allocation",
        paneWidth: typeof widthRaw === "number" && widthRaw > 0 ? widthRaw : 420,
        allocationFormId: formId,
    };
}
```

- [ ] **Step 2: Add the poll-timer field and wire the `onAssignProject` prop**

Inside the `ReadOnlySubgrid` class, add a private field next to the existing ones (after `private notifyOutputChanged`):

```typescript
    private pollTimer: number | undefined;
```

In `updateView`, in the `props` object passed to `ReadOnlySubgridComponent`, keep `onOpenRecord` as-is (lookup links use it) and ADD an `onAssignProject` callback right after the `onOpenRecord` property:

```typescript
            onAssignProject: (entityName: string, entityId: string): void => {
                this.openAllocationPane(context, entityName, entityId);
            },
```

- [ ] **Step 3: Add the pane-open, show, and poller methods**

Add these methods to the `ReadOnlySubgrid` class (e.g. just before `getOutputs`):

```typescript
    /**
     * Row-click entry point: find the existing allocation for the clicked
     * project (if any), open the native allocation form in a right-docked
     * side pane (create or edit), and start polling for a save so the grid
     * can refresh. No-ops gracefully when config or the host Xrm is absent.
     */
    private openAllocationPane(
        context: ComponentFramework.Context<IInputs>,
        projectEntity: string,
        projectId: string
    ): void {
        const config = readAllocationConfig(context);
        if (!config) {
            console.error(
                "ReadOnlySubgrid: allocation config missing (set allocationEntityName and allocationProjectLookup)"
            );
            return;
        }
        const xrm = getXrm();
        if (!xrm) {
            console.warn(
                "ReadOnlySubgrid: Xrm.App.sidePanes unavailable; allocation panel not opened"
            );
            return;
        }

        let projectName = "";
        try {
            const record = context.parameters.dataset.records[projectId];
            const ref =
                record && typeof record.getNamedReference === "function"
                    ? (record.getNamedReference() as { name?: string })
                    : null;
            projectName = ref && ref.name ? String(ref.name) : "";
        } catch (e) {
            /* keep empty name on failure */
        }
        const projectRef: IProjectRef = {
            entityName: projectEntity,
            id: projectId,
            name: projectName,
        };
        const idAttr = primaryIdAttribute(config.allocationEntityName);

        context.webAPI
            .retrieveMultipleRecords(
                config.allocationEntityName,
                buildAllocationQuery(config, projectId)
            )
            .then(
                (res) => {
                    const baseline = readAllocationState(res.entities, idAttr);
                    const pageInput = buildPaneNavigation(
                        config,
                        projectRef,
                        baseline.id
                    );
                    this.showPane(xrm, config, pageInput);
                    this.startSavePoller(context, config, projectId, baseline);
                },
                (err) => {
                    console.error(
                        "ReadOnlySubgrid: failed to query existing allocation",
                        err
                    );
                }
            );
    }

    /** Open the side pane, reusing the single fixed pane if it exists. */
    private showPane(
        xrm: IXrmHost,
        config: IAllocationConfig,
        pageInput: IEntityRecordPageInput
    ): void {
        try {
            const existing = xrm.App.sidePanes.getPane(ALLOCATION_PANE_ID);
            if (existing) {
                existing.navigate(pageInput);
                if (typeof existing.select === "function") {
                    existing.select();
                }
                return;
            }
            xrm.App.sidePanes
                .createPane({
                    paneId: ALLOCATION_PANE_ID,
                    title: config.paneTitle,
                    canClose: true,
                    width: config.paneWidth,
                })
                .then(
                    (pane) => {
                        pane.navigate(pageInput);
                    },
                    (err) => {
                        console.error(
                            "ReadOnlySubgrid: createPane failed",
                            err
                        );
                    }
                );
        } catch (e) {
            console.error("ReadOnlySubgrid: showPane failed", e);
        }
    }

    /**
     * Poll the allocation while the pane is open; on a detected save,
     * refresh the grid so its allocation columns update. Stops when the
     * pane closes (with a final refresh-if-changed), on a new assign, in
     * destroy(), or after POLL_MAX_TICKS.
     */
    private startSavePoller(
        context: ComponentFramework.Context<IInputs>,
        config: IAllocationConfig,
        projectId: string,
        baseline: IAllocationBaseline
    ): void {
        this.stopSavePoller();
        const idAttr = primaryIdAttribute(config.allocationEntityName);
        let base = baseline;
        let ticks = 0;
        this.pollTimer = window.setInterval(() => {
            ticks++;
            const xrm = getXrm();
            const paneGone =
                !xrm || !xrm.App.sidePanes.getPane(ALLOCATION_PANE_ID);
            context.webAPI
                .retrieveMultipleRecords(
                    config.allocationEntityName,
                    buildAllocationQuery(config, projectId)
                )
                .then(
                    (res) => {
                        const current = readAllocationState(
                            res.entities,
                            idAttr
                        );
                        if (detectSaveChange(base, current)) {
                            base = current;
                            try {
                                context.parameters.dataset.refresh();
                            } catch (e) {
                                console.error(
                                    "ReadOnlySubgrid: dataset.refresh failed",
                                    e
                                );
                            }
                        }
                    },
                    () => {
                        /* ignore transient poll errors */
                    }
                );
            if (paneGone || ticks >= POLL_MAX_TICKS) {
                this.stopSavePoller();
            }
        }, POLL_INTERVAL_MS);
    }

    /** Clear the save poller if running. */
    private stopSavePoller(): void {
        if (this.pollTimer !== undefined) {
            window.clearInterval(this.pollTimer);
            this.pollTimer = undefined;
        }
    }
```

- [ ] **Step 4: Clear the poller on destroy**

Replace the body of the existing `destroy()` method with:

```typescript
    public destroy(): void {
        // Virtual controls unmount their React tree automatically; we only
        // need to stop the allocation save-poller so it does not outlive
        // the control.
        this.stopSavePoller();
    }
```

- [ ] **Step 5: Build, lint, and run the full test suite**

Run: `npm run build`
Expected: ends with `[build]  Succeeded`, ESLint clean (no `no-explicit-any` or unused-var errors).

Run: `npm test`
Expected: `Tests: 58 passed, 58 total`, 3 suites (the 14 allocation-helper tests + the 44 existing, with the row-click test updated).

- [ ] **Step 6: Commit**

```bash
git add ReadOnlySubgrid/index.ts
git commit -m "feat: open allocation side pane on row click and auto-refresh on save"
```

---

## Task 5: README configuration note

**Files:**
- Modify: `README.md`

**Interfaces:** none (documentation only).

- [ ] **Step 1: Document the new behavior and properties**

In `README.md`, under the "Configure on a form" section, append:

```markdown
### Allocation side panel (optional)

When the **Allocation table logical name** and **Allocation-to-Project lookup
field** properties are set, clicking a row opens the native Allocation form in a
right-docked side pane instead of opening the row's record: it creates a new
allocation pre-linked to the clicked project when none exists, or edits the
existing one. Only the Allocation record is written; the Project row is never
changed. After the allocation is saved, the grid's allocation columns refresh
automatically. Leave these two properties blank to keep the plain read-only grid
behavior. The side panel requires a model-driven app host (it does not render in
the PCF test harness).
```

- [ ] **Step 2: Commit**

```bash
git add README.md
git commit -m "docs: document the allocation side panel configuration"
```

---

## Self-Review

**Spec coverage:**
- 1:1 create-or-edit → Task 2 `buildPaneNavigation` (edit vs create) + Task 4 existence check. ✓
- Shared Resource lookup / many fields → delegated to the native form (Approach A); nothing to build. ✓
- Model-driven host + side pane → Task 4 `getXrm` + `showPane`. ✓
- Row-click replaces open-Project → Task 3. ✓
- Configurable (not hardcoded) → Task 1 properties + Task 4 `readAllocationConfig`. ✓
- WebAPI feature → Task 1. ✓
- Auto-refresh via modifiedon poll → Task 2 `buildAllocationQuery`/`readAllocationState`/`detectSaveChange` + Task 4 `startSavePoller`. ✓
- Error handling (missing config, no Xrm, query failure, multiple records, pane reuse) → Task 4 methods + `readAllocationState` taking the first record. ✓
- Testing: pure helpers unit-tested (Task 2), component behavior test updated (Task 3), index.ts verified via build/test/manual (Task 4). ✓

**Placeholder scan:** No TBD/TODO; every code step shows complete code. ✓

**Type consistency:** `IAllocationConfig`, `IProjectRef`, `IAllocationBaseline`, `IEntityRecordPageInput`, and the helper signatures defined in Task 2 are used verbatim in Task 4. `onAssignProject(entityName, entityId)` matches between Task 3 (component prop) and Task 4 (index wiring). `primaryIdAttribute`/`buildAllocationQuery`/`readAllocationState`/`detectSaveChange`/`buildPaneNavigation` names match across tasks. ✓

**Note for the implementer:** the create-time lookup prefill uses the openForm lookup-default triple (`<lookup>`, `<lookup>name`, `<lookup>type`) inside `pageInput.data`. If a given org/runtime does not honor it on the side-pane create form, fall back to `createFromEntity` — this is the one spot flagged for debugging during execution.
