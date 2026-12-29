// 06.3-10 (§16.2 browser group): load the REAL production overview renderer
// in a Chromium page — dist/src/webview/agentOverview.js + OVERVIEW_STYLES,
// under the same acquireVsCodeApi capture shell as rendererHarness (T-06.2-06:
// no app logic in the fixture, no claim of real VS Code CSP).
import { resolve } from "node:path";
import type { BrowserContext, Page } from "@playwright/test";
import { OVERVIEW_STYLES } from "../../../src/webview/overviewStyles.js";
import type { CardSummary, ChildRowSummary, OverviewSnapshot } from "../../../src/agentOverview/contract.js";
import { bootBundleRenderer, type BootedBundleRenderer } from "./rendererHarness.js";
import { VSCODE_WEBVIEW_DEFAULT_BODY_STYLE } from "./vscodeShim.js";

export type { CardSummary, OverviewSnapshot };

export interface OverviewRenderer {
  page: Page;
  pageErrors(): string[];
  sent(): Promise<Record<string, unknown>[]>;
  receive(msg: Record<string, unknown>): Promise<void>;
  snapshot(snap: OverviewSnapshot): Promise<void>;
}

const OVERVIEW_JS = resolve(__dirname, "../../../dist/src/webview/agentOverview.js");

export async function openOverviewRenderer(context: BrowserContext): Promise<OverviewRenderer> {
  const base: BootedBundleRenderer = await bootBundleRenderer(context, {
    host: "http://overview.local/",
    scriptPath: OVERVIEW_JS,
    scriptName: "agentOverview.js",
    shellHtml: () => `<!doctype html><html><head><meta charset="utf-8"><style>${VSCODE_WEBVIEW_DEFAULT_BODY_STYLE}</style><style>${OVERVIEW_STYLES}</style></head><body><div id="app"></div><script src="/agentOverview.js"></script></body></html>`,
  });
  const snapshot = (snap: OverviewSnapshot) => base.receive({ t: "overview", snapshot: snap });
  return { ...base, snapshot };
}

export function makeCard(chatId: string, extra: Partial<CardSummary> = {}): CardSummary {
  return {
    chatId,
    title: `Conversation ${chatId}`,
    agentDisplayName: "demo-agent",
    agentKey: "demo-agent",
    directoryLabel: "ws",
    directoryFull: "/home/buz/code/some-rather-long-workspace-path/ws",
    primary: "working",
    unread: false,
    draft: false,
    permittedActions: ["rename", "cancel-turn", "stop-and-close", "new-with-agent"],
    ...extra,
  };
}

/** 21-06 (INSP-05): a nested child-row fixture — host-computed fields only. */
export function makeChild(
  childId: string,
  extra: Partial<ChildRowSummary> = {},
): ChildRowSummary {
  return {
    childId,
    title: `Subagent ${childId}`,
    stateLabel: "Running",
    workStateTag: "running",
    errorTag: false,
    unread: false,
    needsInput: false,
    cancelPermitted: false,
    depth: 1,
    ancestorTitles: [],
    ancestorIds: [],
    hidden: false,
    ...extra,
  };
}

export function makeSnapshot(rev: number, cards: readonly CardSummary[], extra: Partial<OverviewSnapshot> = {}): OverviewSnapshot {
  return {
    overviewRev: rev,
    selection: { t: "none" },
    cards,
    counts: { open: cards.length },
    ...extra,
  };
}

/** Browser-surface overview snapshot: the host surface fact suppresses the
 * row-level cancel (the browser refuses overview/child-cancel). */
export function makeBrowserSnapshot(
  rev: number,
  cards: readonly CardSummary[],
  extra: Partial<OverviewSnapshot> = {},
): OverviewSnapshot {
  return makeSnapshot(rev, cards, { surface: "browser", ...extra });
}

/** The idle-group disclosure row: count-only label, no state slot, its group
 * facts ride the host summary. */
export function makeIdleGroupRow(
  label = "Inactive subagents (2)",
  count = 2,
  extra: Partial<ChildRowSummary> = {},
): ChildRowSummary {
  return makeChild("ig:root", {
    title: label,
    stateLabel: undefined,
    workStateTag: "idle",
    idleGroupId: "ig:root",
    idleGroup: { groupId: "ig:root", label, count },
    ...extra,
  });
}

/** One child grouped under the `ig:root` idle group. */
export function makeIdleGroupedChild(
  id: string,
  extra: Partial<ChildRowSummary> = {},
): ChildRowSummary {
  return makeChild(id, {
    stateLabel: "Idle · finished",
    workStateTag: "idle",
    idleGroupId: "ig:root",
    ...extra,
  });
}

/** The parent card a set of child rows sits in, with the rollup copy. */
export function makeIdleGroupCards(
  children: ReturnType<typeof makeChild>[],
  descendantSummary = "1 subagent needs input · 1 with new activity · 1 with a reported error",
): CardSummary[] {
  return [makeCard("root", { children, descendantSummary })];
}

/** An idle-group fixture: the group row plus its two grouped children. */
export function makeIdleGroupFixture(
  groupHidden: boolean,
  groupedChildIds: readonly string[] = ["g1", "g2"],
): CardSummary[] {
  return makeIdleGroupCards([
    makeIdleGroupRow(),
    ...groupedChildIds.map((id) => makeIdleGroupedChild(id, {
      stateLabel: id === "g2" ? "Idle · error" : "Idle · finished",
      errorTag: id === "g2",
      unread: id === "g1",
      hidden: groupHidden,
    })),
  ]);
}
