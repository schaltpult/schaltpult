// What stands beside the displayed chat in the terminal and the web app: how
// full the context is, the usage limits of the account, the agent's plan, what
// runs, what waits to be sent, and what git sees changed. Each client only draws it. Empty sections are left out.

import { activeChildRows } from "../agentOverview/projectFeed.js";
import type { CardSummary } from "../agentOverview/contract.js";
import { BACKGROUND_KIND_LABELS } from "../presentation/backgroundText.js";
import { COMMAND_COPY, SHARED_TERMS } from "../presentation/commandCopy.js";
import { contextIsFull } from "../presentation/contextNotice.js";
import { queueActions, queueRowActions, type QueueAction } from "../presentation/queueActions.js";
import { queuedOnItsWay, queuedStateText, queuedText, queueSummary } from "../presentation/queueText.js";
import { missingAttachmentsText, momentText } from "../presentation/sendLater.js";
import { uncommittedList, type UncommittedList } from "../presentation/uncommittedChanges.js";
import { usageParts } from "../presentation/usageText.js";
import type { PlanEntryView, PlanItem, TimelineItem } from "../timeline/types.js";
import type { GitStatus } from "../wire/gitView.js";
import type { BackgroundItemView, QuotaView, UsageView } from "../wire/protocol.js";
import type { ChatFeed } from "./chatFeed.js";
import type { ChatModel } from "./chatModel.js";

type SidebarContext = {
  /** `42k/200k`, or a bare token count; empty when only the cost is known. */
  readonly tokens: string;
  /** From 0 to 1; absent when the agent did not say how large the window is. */
  readonly share?: number;
  readonly cost: string;
  readonly full: boolean;
};

/** One usage limit of the agent's account. */
type SidebarQuota = {
  readonly label: string;
  /** `42%`, or empty when only an amount is known. */
  readonly percent: string;
  /** From 0 to 1. */
  readonly share?: number;
  /** The amount and the reset time. */
  readonly about: string;
  /** Close to the limit, or there. */
  readonly warn: boolean;
};

type SidebarPlan = {
  /** The row of the conversation that shows it. */
  readonly rowId: string;
  /** `2 of 4`; empty for a plan without entries. */
  readonly progress: string;
  readonly entries: readonly Pick<PlanEntryView, "content" | "status" | "glyph" | "statusLabel">[];
  /** The first line of a plan the agent wrote as one text. */
  readonly text?: string;
};

/** Where a click leads: running work, the plan, or the uncommitted changes, at one file or at all of them. */
export type SidebarTarget =
  | { readonly kind: "child"; readonly childId: string }
  | { readonly kind: "row"; readonly rowId: string; readonly terminalId?: string }
  | { readonly kind: "changes"; readonly path?: string };

type SidebarWork = {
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

type SidebarQueueRow = {
  readonly id: string;
  readonly text: string;
  /** Only the beginning of it. */
  readonly truncated: boolean;
  /** Empty: it waits for its turn. */
  readonly state: string;
  /** Not sent by itself any more. */
  readonly held: boolean;
  readonly actions: readonly QueueAction[];
};

/** Messages that wait to be sent, with their buttons. While the sidebar stands
 * beside the chat they are not listed above the message box too. */
type SidebarQueue = {
  /** `2 queued, paused, 1 scheduled`; empty when they only go out next. */
  readonly total: string;
  readonly actions: readonly QueueAction[];
  readonly rows: readonly SidebarQueueRow[];
};

export type ChatSidebar = {
  readonly title: string;
  /** Agent, branch and state, as far as they are known. */
  readonly facts: readonly string[];
  readonly context?: SidebarContext;
  readonly quota?: readonly SidebarQuota[];
  readonly plan?: SidebarPlan;
  readonly running: readonly SidebarWork[];
  readonly queue?: SidebarQueue;
  /** Of the whole project, not only of this chat. */
  readonly changes?: UncommittedList;
};

export type SidebarSectionId = "context" | "quota" | "queue" | "plan" | "running" | "changes";

/** One heading of "This chat": what is present, in the order it is drawn. */
export type SidebarSection = {
  /** The same id the fold state uses. */
  readonly id: SidebarSectionId;
  readonly label: string;
  readonly fact: string;
  /** Shown with the heading only while the section is folded; the body shows it otherwise. */
  readonly warning?: string;
  /** The fact says it all: there is no body, and nothing to fold. */
  readonly bare?: true;
};

/** The headings of the sections that are present, in order. */
export function sidebarSections(sidebar: ChatSidebar): readonly SidebarSection[] {
  const sections: SidebarSection[] = [];
  if (sidebar.context !== undefined) {
    const { share, full } = sidebar.context;
    sections.push({
      id: "context", label: SHARED_TERMS.sidebar.context,
      fact: share === undefined ? "" : `${Math.round(share * 100)}%`,
      ...(full ? { warning: SHARED_TERMS.sidebar.nearlyFull } : {}),
    });
  }
  if (sidebar.quota !== undefined) {
    let highest = "";
    let highestValue = -Infinity;
    for (const { percent } of sidebar.quota) {
      const value = Number.parseFloat(percent);
      if (Number.isFinite(value) && value > highestValue) {
        highestValue = value;
        highest = percent;
      }
    }
    sections.push({
      id: "quota", label: SHARED_TERMS.sidebar.planUsage, fact: highest,
      ...(sidebar.quota.some(({ warn }) => warn) ? { warning: SHARED_TERMS.sidebar.nearLimit } : {}),
    });
  }
  if (sidebar.queue !== undefined) {
    const { total, rows } = sidebar.queue;
    sections.push({
      id: "queue", label: SHARED_TERMS.sidebar.queued,
      fact: total !== "" ? total : String(rows.length),
      ...(rows.some(({ held }) => held) ? { warning: SHARED_TERMS.sidebar.held } : {}),
    });
  }
  if (sidebar.plan !== undefined) {
    sections.push({ id: "plan", label: SHARED_TERMS.sidebar.plan, fact: sidebar.plan.progress });
  }
  if (sidebar.running.length > 0) {
    sections.push({
      id: "running", label: SHARED_TERMS.sidebar.running, fact: String(sidebar.running.length),
      ...(sidebar.running.some(({ needsInput }) => needsInput) ? { warning: SHARED_TERMS.needsInput } : {}),
    });
  }
  if (sidebar.changes !== undefined) {
    const { fact, files, more, worktrees = [] } = sidebar.changes;
    sections.push({ id: "changes", label: COMMAND_COPY["transcript.uncommittedChanges"].label, fact, ...(files.length + more + worktrees.length === 0 ? { bare: true } : {}) });
  }
  return sections;
}

/** There is something to follow, not only numbers. Uncommitted changes do not
 * count: most projects have some nearly always. */
export const sidebarIsBusy = ({ plan, running }: ChatSidebar): boolean => plan !== undefined || running.length > 0;

function contextOf(usage: UsageView | null): SidebarContext | undefined {
  if (usage === null) return undefined;
  const { tokens, share, cost } = usageParts(usage);
  if (tokens === "" && cost === "") return undefined;
  return { tokens, cost, full: contextIsFull(usage), ...(share === undefined ? {} : { share }) };
}

function quotaOf(quota: QuotaView | null | undefined, now: number): SidebarQuota[] {
  return (quota?.pools ?? []).flatMap(({ label: pool, note, meters }, _at, { length }) => meters.map(({ label, percent, amount, resetsAt, level }): SidebarQuota => {
    const named = length === 1 || label === pool ? label : `${pool}: ${label}`;
    // The numbers are those of the window before; the agent has not reported since.
    if (resetsAt !== undefined && resetsAt <= now) return { label: named, percent: "", about: "Has reset", warn: false };
    return {
      label: named, warn: level !== undefined,
      percent: percent === undefined ? "" : `${percent}%`,
      ...(percent === undefined ? {} : { share: Math.min(1, percent / 100) }),
      about: [note, amount, resetsAt === undefined ? undefined : `Resets ${momentText(resetsAt, now)}`].filter(part => part !== undefined).join(" · "),
    };
  }));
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
      about: about(BACKGROUND_KIND_LABELS.subagent, child.needsInput ? SHARED_TERMS.needsInput : child.stateLabel),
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

function queueOf({ compose: { queuedPrompts }, session }: ChatModel, now: number): SidebarQueue | undefined {
  const items = queuedPrompts.items.filter(item => !queuedOnItsWay(item));
  if (items.length === 0) return undefined;
  const { total, shown } = queueSummary({ ...queuedPrompts, items }, items.length);
  return {
    total, actions: queueActions(queuedPrompts),
    rows: shown.map(item => ({
      id: item.id, text: queuedText(item), truncated: item.truncated, held: item.held !== undefined,
      state: [queuedStateText(item, now), ...(item.missingAttachments === undefined ? [] : [missingAttachmentsText(item.missingAttachments)])].filter(part => part !== "").join(" · "),
      actions: queueRowActions(item, session),
    })),
  };
}

/** Undefined while no chat or subagent is shown. In a subagent's view context
 * and plan are its own, and the running work is the subagents of the chat: the
 * server does not report the rest there, and the queue belongs to the chat. The
 * page of uncommitted changes opens in a chat only, so they are listed there. */
export function chatSidebar(feed: Pick<ChatFeed, "model" | "transcript" | "surface" | "header" | "child">, card: CardSummary | undefined, branch: string | undefined, git: GitStatus | undefined, now = Date.now()): ChatSidebar | undefined {
  const surface = feed.surface();
  if (surface !== "chat" && surface !== "child") return undefined;
  const child = surface === "child" ? feed.child() : undefined;
  const header = feed.header();
  const state = child === undefined ? header?.stateWord : card?.children?.find(row => row.childId === feed.model.session.childSelection?.childId)?.stateLabel;
  const context = contextOf(child === undefined ? feed.model.session.currentUsage : child.usage);
  const quota = quotaOf(header?.quota, now);
  const plan = planOf(feed.transcript.items());
  const queue = child === undefined && surface === "chat" ? queueOf(feed.model, now) : undefined;
  const changes = surface === "chat" ? uncommittedList(git) : undefined;
  return {
    // A rename reaches the card at once, the header with the next frame of the session.
    title: child?.designation ?? card?.title ?? header?.title ?? "",
    facts: [header?.agent ?? card?.agentDisplayName, branch, state].filter((fact): fact is string => fact !== undefined && fact !== ""),
    ...(context === undefined ? {} : { context }),
    ...(quota.length === 0 ? {} : { quota }),
    ...(plan === undefined ? {} : { plan }),
    running: runningOf(card, header?.backgroundItems ?? []),
    ...(queue === undefined ? {} : { queue }),
    ...(changes === undefined ? {} : { changes }),
  };
}
