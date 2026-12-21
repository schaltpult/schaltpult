// Pure extraction of the native panel's child view builder.
// `buildChildFacts` is childFactsOf's field construction with its dependencies
// passed in (owning root id/title, tree row, node facts, root binding state).
// No vscode, node:fs, path or network imports; the renderer never derives a
// string.

import type { ChildFactsView } from "../wire/protocol.js";
import { childCostLine } from "../presentation/backgroundText.js";
import type { SubagentTreeRow } from "../agentOverview/treeProjection.js";
import type { ChildUsageRecord } from "../subagents/childNode.js";
import type { SessionBinding } from "../connection/sessionBinding.js";

/** The host-built view-level historical banner copy. */
export const HISTORICAL_BANNER_COPY = "Agent-reported history — may be incomplete";

/** The narrow node surface the child view reads (ChildNode satisfies it). */
type ChildFactsNode = {
  usageRecord(): ChildUsageRecord;
  effectiveDirs(): { cwd?: string; additionalDirectories?: readonly string[] };
  snapshot(): { historical: boolean; items: readonly unknown[] };
  cancelPending(): boolean;
};

export type ChildFactsInput = {
  /** The owning root chat id (breadcrumb linking target). */
  rootChatId: string;
  /** The owning root's display title (breadcrumb rung 1). */
  rootTitle: string;
  row: SubagentTreeRow;
  node: ChildFactsNode;
  /** The owning root's live binding state (the staging fact). */
  bindingState: SessionBinding["state"];
};

export type ChildFactsResult = {
  facts: ChildFactsView;
  /** Historical with no retained content: the dedicated empty state replaces
   * the timeline. */
  unavailable: boolean;
};

export function buildChildFacts(input: ChildFactsInput): ChildFactsResult {
  const { rootChatId, rootTitle, row, node } = input;
  const ancestorIds = row.ancestorIds ?? [];
  const breadcrumb = [
    { label: rootTitle, chatId: rootChatId },
    ...row.ancestorTitles.map((label, i) =>
      ancestorIds[i] !== undefined
        ? { label, chatId: rootChatId, childId: ancestorIds[i] as string }
        : { label, chatId: rootChatId },
    ),
    // The last crumb is the current child and still selects its
    // own persisted view.
    { label: row.title, chatId: rootChatId, childId: row.childId },
  ];
  const parentTitle =
    row.ancestorTitles.length > 0 ? row.ancestorTitles[row.ancestorTitles.length - 1]! : rootTitle;
  const usage = node.usageRecord();
  const dirs = node.effectiveDirs();
  const snap = node.snapshot();
  const historical = snap.historical;
  const unavailable = historical && snap.items.length === 0;
  const staging =
    input.bindingState === "restoration-required" || input.bindingState === "opening-existing";
  const facts: ChildFactsView = {
    designation: `Subagent · ${row.title}`,
    breadcrumb,
    pinnedNotice: `This subagent's work is assigned by ${parentTitle}.`,
    cancelPermitted: row.cancelPermitted,
    cancelPending: node.cancelPending(),
    historical,
    usage: usage.reported ? usage.usage : null,
    usageHistorical: usage.reported && usage.historical,
    ...(usage.reported ? { costLine: childCostLine(usage.usage) } : {}),
    dirs: {
      ...(dirs.cwd !== undefined ? { cwd: dirs.cwd } : {}),
      ...(dirs.additionalDirectories !== undefined
        ? { additionalDirectories: [...dirs.additionalDirectories] }
        : {}),
    },
    ...(historical ? { historicalBanner: HISTORICAL_BANNER_COPY } : {}),
    ...(staging ? { staging: true as const } : {}),
  };
  return { facts, unavailable };
}
