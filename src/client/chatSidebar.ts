// What stands beside the displayed chat in the terminal and the web app: how
// full the context is, the agent's plan, and what runs. Each client only draws
// it. Empty sections are left out.

import { activeChildRows } from "../agentOverview/projectFeed.js";
import type { CardSummary } from "../agentOverview/contract.js";
import { BACKGROUND_KIND_LABELS } from "../presentation/backgroundText.js";
import { contextIsFull } from "../presentation/contextNotice.js";
import { usageParts } from "../presentation/usageText.js";
import type { PlanEntryView, PlanItem, TimelineItem } from "../timeline/types.js";
import type { BackgroundItemView, UsageView } from "../wire/protocol.js";
import type { ChatFeed } from "./chatFeed.js";

export const SIDEBAR_COPY = {
  title: "This chat",
  context: "Context",
  plan: "Plan",
  running: "Running",
  stop: "Stop",
  full: "Nearly full",
  empty: "The agent has reported no context use, plan or running work yet.",
  gone: "This is not shown in the conversation. Its display may be set to hidden.",
} as const;

export type SidebarContext = {
  /** `42k/200k`, or a bare token count; empty when only the cost is known. */
  readonly tokens: string;
  /** From 0 to 1; absent when the agent did not say how large the window is. */
  readonly share?: number;
  readonly cost: string;
  readonly full: boolean;
};

export type SidebarPlan = {
  /** The row of the conversation that shows it. */
  readonly rowId: string;
  /** `2 of 4`; empty for a plan without entries. */
  readonly progress: string;
  readonly entries: readonly Pick<PlanEntryView, "content" | "status" | "glyph" | "statusLabel">[];
  /** The first line of a plan the agent wrote as one text. */
  readonly text?: string;
};

/** Where a click on running work leads. */
export type SidebarTarget =
  | { readonly kind: "child"; readonly childId: string }
  | { readonly kind: "row"; readonly rowId: string; readonly terminalId?: string };

export type SidebarWork = {
  readonly key: string;
  readonly label: string;
  /** What it is and how it is doing. */
  readonly about: string;
  readonly needsInput: boolean;
  /** 0, or more for a subagent of a subagent. */
  readonly depth: number;
  readonly target?: SidebarTarget;
  /** The row to stop, where the agent offers that. */
  readonly stopRowId?: string;
};

export type ChatSidebar = {
  readonly title: string;
  /** Agent, branch and state, as far as they are known. */
  readonly facts: readonly string[];
  readonly context?: SidebarContext;
  readonly plan?: SidebarPlan;
  readonly running: readonly SidebarWork[];
};

/** There is something to follow, not only numbers. */
export const sidebarIsBusy = ({ plan, running }: ChatSidebar): boolean => plan !== undefined || running.length > 0;

function contextOf(usage: UsageView | null): SidebarContext | undefined {
  if (usage === null) return undefined;
  const { tokens, share, cost } = usageParts(usage);
  if (tokens === "" && cost === "") return undefined;
  return { tokens, cost, full: contextIsFull(usage), ...(share === undefined ? {} : { share }) };
}

/** The last plan counts: an agent that plans anew adds another row. */
function planOf(items: readonly TimelineItem[]): SidebarPlan | undefined {
  let plan: PlanItem | undefined;
  for (let at = items.length - 1; at >= 0 && plan === undefined; at--) {
    const item = items[at]!;
    if (item.type === "plan") plan = item;
  }
  if (plan === undefined) return undefined;
  const { id: rowId, entries } = plan;
  if (entries.length > 0) {
    const done = entries.filter(entry => entry.status === "completed").length;
    return { rowId, progress: `${done} of ${entries.length}`, entries };
  }
  const text = plan.markdown?.split("\n").map(line => line.replace(/^[\s#>*-]+/, "").trim()).find(line => line !== "");
  return text === undefined ? undefined : { rowId, progress: "", entries: [], text };
}

function runningOf(card: CardSummary | undefined, background: readonly BackgroundItemView[]): SidebarWork[] {
  const children = activeChildRows(card?.children ?? []);
  const listed = new Set(children.map(child => child.childId));
  const about = (...parts: (string | undefined)[]): string => parts.filter(part => part !== undefined && part !== "").join(" · ");
  const stopOf = (item: BackgroundItemView | undefined) => item?.canStop === true && item.rowId !== undefined ? { stopRowId: item.rowId } : {};
  return [
    ...children.map((child): SidebarWork => ({
      key: `child:${child.childId}`, label: child.title, depth: child.depth - 1, needsInput: child.needsInput,
      about: about(BACKGROUND_KIND_LABELS.subagent, child.needsInput ? "Needs input" : child.stateLabel),
      target: { kind: "child", childId: child.childId },
      ...stopOf(background.find(item => item.childId === child.childId)),
    })),
    // The agent may list the same subagent among its background work.
    ...background.filter(item => item.childId === undefined || !listed.has(item.childId)).map((item): SidebarWork => ({
      key: `work:${item.key}`, label: item.label, depth: 0, needsInput: false,
      about: about(BACKGROUND_KIND_LABELS[item.kind], item.status, item.detail),
      ...(item.childId !== undefined ? { target: { kind: "child", childId: item.childId } as const }
        : item.rowId !== undefined ? { target: { kind: "row", rowId: item.rowId, ...(item.terminalId === undefined ? {} : { terminalId: item.terminalId }) } as const }
        : {}),
      ...stopOf(item),
    })),
  ];
}

/** Undefined while no chat or subagent is shown. In a subagent's view context
 * and plan are its own, and the running work is the subagents of the chat: the
 * server does not report the rest there. */
export function chatSidebar(feed: Pick<ChatFeed, "model" | "transcript" | "surface" | "header" | "child">, card: CardSummary | undefined, branch: string | undefined): ChatSidebar | undefined {
  const surface = feed.surface();
  if (surface !== "chat" && surface !== "child") return undefined;
  const child = surface === "child" ? feed.child() : undefined;
  const header = feed.header();
  const state = child === undefined ? header?.stateWord : card?.children?.find(row => row.childId === feed.model.session.childSelection?.childId)?.stateLabel;
  const context = contextOf(child === undefined ? feed.model.session.currentUsage : child.usage);
  const plan = planOf(feed.transcript.items());
  return {
    title: child?.designation ?? header?.title ?? card?.title ?? "",
    facts: [header?.agent ?? card?.agentDisplayName, branch, state].filter((fact): fact is string => fact !== undefined && fact !== ""),
    ...(context === undefined ? {} : { context }),
    ...(plan === undefined ? {} : { plan }),
    running: runningOf(card, header?.backgroundItems ?? []),
  };
}
