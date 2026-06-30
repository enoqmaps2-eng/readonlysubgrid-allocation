/*
 * Unit tests for the pure allocation-pane helpers. These cover the OData
 * query/state shaping and the create-vs-edit / save-detection decisions
 * with no React, DOM or Xrm involved.
 */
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
