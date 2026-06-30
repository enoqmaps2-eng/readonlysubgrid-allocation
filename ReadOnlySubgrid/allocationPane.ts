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
