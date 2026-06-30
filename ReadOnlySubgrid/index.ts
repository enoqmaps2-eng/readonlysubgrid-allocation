/*
 * Author: Jeroen Jonckheer
 * Control: ReadOnlySubgrid
 *
 * Virtual PCF dataset control. Acts as a thin bridge between the PCF
 * framework and the React component that owns rendering. Responsibilities
 * kept here:
 *   - relay the dataset context and allocated dimensions on every
 *     updateView so the component can re-layout on resize;
 *   - bridge row-open and lookup-link clicks to context.navigation.openForm;
 *   - bridge paging requests to dataset.paging.loadNextPage();
 *   - bridge header-menu sort requests to dataset.sorting + refresh.
 *
 * No state-mutating dataset calls (setPageSize / refresh) happen during
 * updateView itself - those caused a freeze where the loading state
 * never resolved. Eager paging beyond the host's default page size is
 * driven from inside the React component via the loadNextPage callback.
 *
 * Layering:
 *   - index.ts (this file)          : PCF lifecycle + side effects only;
 *   - components/ReadOnlySubgridComponent.tsx : all rendering + UI state;
 *   - gridLogic.ts                  : pure data shaping, unit-tested.
 */

import * as React from "react";
import { IInputs, IOutputs } from "./generated/ManifestTypes";
import {
    ReadOnlySubgridComponent,
    IReadOnlySubgridComponentProps,
} from "./components/ReadOnlySubgridComponent";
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

export class ReadOnlySubgrid
    implements ComponentFramework.ReactControl<IInputs, IOutputs> {
    private context: ComponentFramework.Context<IInputs>;
    private notifyOutputChanged: () => void;
    private pollTimer: number | undefined;

    /**
     * One-time setup. We opt into container-resize tracking so the host
     * re-invokes updateView (with fresh allocatedWidth/Height) whenever the
     * control's slot changes size, letting the component re-layout.
     */
    public init(
        context: ComponentFramework.Context<IInputs>,
        notifyOutputChanged: () => void,
        _state: ComponentFramework.Dictionary
    ): void {
        this.context = context;
        this.notifyOutputChanged = notifyOutputChanged;
        context.mode.trackContainerResize(true);
    }

    /**
     * Called on every data/size change. Builds the props (dataset, current
     * allocated dimensions, and the three callbacks) and returns the React
     * element; the React rendering is owned by the host for virtual controls.
     */
    public updateView(
        context: ComponentFramework.Context<IInputs>
    ): React.ReactElement {
        this.context = context;

        const dataset = context.parameters.dataset;

        const props: IReadOnlySubgridComponentProps = {
            dataset: dataset,
            width: context.mode.allocatedWidth,
            height: context.mode.allocatedHeight,
            onOpenRecord: (entityName: string, entityId: string): void => {
                if (!entityName || !entityId) {
                    return;
                }
                context.navigation
                    .openForm({
                        entityName: entityName,
                        entityId: entityId,
                    })
                    .then(
                        () => {
                            /* no-op on success */
                        },
                        (error: unknown) => {
                            console.error(
                                "ReadOnlySubgrid: openForm failed",
                                error
                            );
                        }
                    );
            },
            onAssignProject: (entityName: string, entityId: string): void => {
                this.openAllocationPane(context, entityName, entityId);
            },
            onLoadMore: (): void => {
                if (
                    dataset &&
                    dataset.paging &&
                    dataset.paging.hasNextPage &&
                    !dataset.loading
                ) {
                    try {
                        dataset.paging.loadNextPage();
                    } catch (e) {
                        console.error(
                            "ReadOnlySubgrid: loadNextPage failed",
                            e
                        );
                    }
                }
            },
            onSort: (
                columnName: string,
                descending: boolean
            ): void => {
                try {
                    dataset.sorting.length = 0;
                    dataset.sorting.push({
                        name: columnName,
                        sortDirection: descending ? 1 : 0,
                    });
                    dataset.refresh();
                } catch (e) {
                    console.error("ReadOnlySubgrid: sort refresh failed", e);
                }
            },
        };

        return React.createElement(ReadOnlySubgridComponent, props);
    }

    /**
     * This control is read-only and binds no output properties, so there is
     * nothing to hand back to the framework.
     */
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

    public getOutputs(): IOutputs {
        return {};
    }

    public destroy(): void {
        // Virtual controls unmount their React tree automatically; we only
        // need to stop the allocation save-poller so it does not outlive
        // the control.
        this.stopSavePoller();
    }
}
