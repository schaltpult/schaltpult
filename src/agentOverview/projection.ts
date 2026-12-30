// The pure host-side card/state projection from
// agentoverview.md §6.2 (precedence), §5.2 (titles, directory
// disambiguation), §6.4 (counts), §5.4 (attention ranking). Pure module:
// union types + pure functions only — no vscode, no DOM, no Date, no
// timers (browser-safe, WebviewBoundaryGate compatible).

import type { LifecycleState } from "../connection/lifecycle.js";
import { SHARED_TERMS } from "../presentation/commandCopy.js";
import type { SessionBinding } from "../connection/sessionBinding.js";
import { detectPathFamily, type PathFamily } from "../util/pathFamily.js";
import { splitSegments } from "../util/pathLexical.js";
import type { CardPrimaryState, PendingRequestKind, SummaryCounts } from "./contract.js";
import type { TurnState } from "../domain/turn.js";
import { ownerInScope, type PendingInteraction } from "../wire/interactionTypes.js";

/** §5.1 display words for the primary states — one source for the overview
 * renderer and the host Quick Pick (§5.4 shows the same state words). */
export const PRIMARY_STATE_LABELS: Record<CardPrimaryState, string> = {
  "stopping": "Stopping",
  "crashed": "Crashed",
  "error": "Error",
  "signing-in": "Signing in",
  "sign-in-required": "Sign-in required",
  "session-creation-failed": "Session creation failed",
  "session-unavailable": "Session unavailable",
  "open-failed": "Open failed",
  "restore-failed": "Restore failed",
  "connecting": "Connecting",
  "opening-session": "Opening session",
  "restoring-session": "Restoring session",
  "creating-session": "Creating session",
  "cancelling": "Cancelling",
  "needs-input": SHARED_TERMS.needsInput,
  "working": "Working",
  "ready": "Ready",
  "state-unavailable": "State unavailable",
};

/** `settled: true` marks a request answered or an accepted URL flow awaiting
 * external completion — never presented as unanswered. */
export type PendingRequest = {
  kind: PendingRequestKind;
  settled?: boolean;
};

/** The root's pending request kinds. Child-owned cards never claim the root
 * issued them (they ride the descendant tree). `interactions` is the fact's
 * array when present; otherwise the aggregate's read is consulted. */
export function pendingRequestKindsOf(
  interactions: readonly PendingInteraction[] | undefined,
  chatPending: () => readonly PendingInteraction[],
): PendingRequest[] {
  return (interactions ?? chatPending())
    .filter((card) => ownerInScope(card, undefined))
    .map((card) => ({
      kind: card.kind === "permission"
        ? ("permission" as const)
        : "mode" in card && card.mode === "url"
          ? ("elicitation-url" as const)
          : ("elicitation-form" as const),
    }));
}

export type ProjectionInput = {
  lifecycle: LifecycleState;
  turn: TurnState;
  binding: SessionBinding;
  /** The first-send `session/new` operation is in progress (§6.2 seam). */
  creatingSession: boolean;
  /** A stop-and-close operation owns the conversation's retirement. */
  stopping: boolean;
  pendingRequests: readonly PendingRequest[];
};

type ProjectedCard = {
  primary: CardPrimaryState;
  detail?: string;
};

/** §6.2 precedence, evaluated top-down; total — every input maps somewhere. */
export function projectCard(input: ProjectionInput): ProjectedCard {
  if (input.stopping) return { primary: "stopping", detail: "Closing chat" };

  if (input.lifecycle.phase === "crashed") {
    return { primary: "crashed", detail: "Open Chat to inspect the retained transcript and recovery options" };
  }

  // Closed entries are excluded from active cards; unreachable combinations
  // (a turn in flight without a ready connection) never fall through to Ready.
  if (input.lifecycle.phase === "closed" || !isProjectable(input.lifecycle.phase, input.turn.phase)) {
    return { primary: "state-unavailable" };
  }

  if (input.lifecycle.phase === "authenticating") {
    return { primary: "signing-in", detail: "Complete sign-in in terminal" };
  }

  if (input.lifecycle.phase === "auth-required" || input.binding.state === "auth-required") {
    return { primary: "sign-in-required", detail: "Open chat to sign in" };
  }

  if (input.binding.state === "failed-open") {
    return failedOpenCard(input.binding);
  }

  if (input.lifecycle.phase === "error") {
    return { primary: "error", detail: "Open Chat to inspect the failure and available recovery" };
  }

  if (input.lifecycle.phase === "initial" || input.lifecycle.phase === "connecting") {
    return { primary: "connecting" };
  }

  if (input.binding.state === "opening-existing") return { primary: "opening-session" };
  if (input.binding.state === "restoration-required") return { primary: "restoring-session" };

  if (input.creatingSession) {
    return { primary: "creating-session", detail: "Preparing the first message" };
  }

  if (input.turn.phase === "cancelRequested") {
    return { primary: "cancelling", detail: "Waiting for agent to finish cancelling" };
  }

  const unanswered = input.pendingRequests.filter((r) => r.settled !== true);
  if (unanswered.length > 0 || input.turn.phase === "waiting") {
    return { primary: "needs-input", detail: pendingDetail(unanswered) };
  }

  if (input.turn.phase === "running") return { primary: "working" };

  if (input.turn.phase === "idle" && (input.binding.state === "provisional" || input.binding.state === "established")) {
    return input.binding.state === "provisional"
      ? { primary: "ready", detail: "Send the first message to create a session" }
      : { primary: "ready" };
  }

  return { primary: "state-unavailable" };
}

/** A turn can only be in flight on a ready connection (§6.2 fallback gate). */
function isProjectable(lifecycle: LifecycleState["phase"], turn: TurnState["phase"]): boolean {
  return lifecycle === "ready" || turn === "idle";
}

/** Intent-specific failed-open presentation — beats the generic Error state. */
function failedOpenCard(binding: Extract<SessionBinding, { state: "failed-open" }>): ProjectedCard {
  if (binding.reason === "gone") {
    return { primary: "session-unavailable", detail: "Previous session no longer exists" };
  }
  if (binding.reason === "unsupported") {
    return { primary: "session-unavailable", detail: "Agent cannot restore this session" };
  }
  switch (binding.intent.kind) {
    case "first-send":
      return { primary: "session-creation-failed" };
    case "historical-open":
      return { primary: "open-failed" };
    case "reconnect-restore":
      return { primary: "restore-failed" };
  }
}

/** §6.3 queue summary, e.g. `2 permissions · 1 question`. */
function pendingDetail(unanswered: readonly PendingRequest[]): string | undefined {
  if (unanswered.length === 0) return "Agent is waiting for a response";
  const permissions = unanswered.filter((r) => r.kind === "permission").length;
  const questions = unanswered.filter((r) => r.kind !== "permission").length;
  const parts: string[] = [];
  if (permissions > 0) parts.push(`${permissions} ${permissions === 1 ? "permission" : "permissions"}`);
  if (questions > 0) parts.push(`${questions} ${questions === 1 ? "question" : "questions"}`);
  return parts.join(" · ");
}

/** §5.2 title precedence: user > session > historical > `Chat N`. */
type TitleSources = {
  userTitle?: string;
  sessionTitle?: string;
  historicalTitle?: string;
  /** Stable ordinal assigned at registration in this host lifetime. */
  fallbackOrdinal: number;
};

export function resolveTitle(sources: TitleSources): string {
  const rungs = [sources.userTitle, sources.sessionTitle, sources.historicalTitle];
  for (const rung of rungs) {
    if (rung !== undefined && rung !== "") return rung;
  }
  return `Chat ${sources.fallbackOrdinal}`;
}

/** The coordinator's title precedence: local (custom) title, then the agent's
 * session title, then the persisted historical title, then the catalog display
 * name (no ordinal fallback — unlike resolveTitle's card title). */
export function resolveOverviewTitle(sources: {
  custom: string | undefined;
  session: string | undefined;
  historical: string | undefined;
  displayName: string;
}): string {
  if (sources.custom !== undefined) return sources.custom;
  if (sources.session !== undefined) return sources.session;
  if (sources.historical !== undefined && sources.historical !== "") return sources.historical;
  return sources.displayName;
}

/** The validator's announced-child-id map, one entry per live root. */
export function childIdsByChat(
  entries: readonly { chatId: string; childIds: readonly string[] }[],
): Record<string, readonly string[]> {
  const ids: Record<string, readonly string[]> = {};
  for (const entry of entries) ids[entry.chatId] = entry.childIds;
  return ids;
}

type DirEntry = { original: string; family: PathFamily; segs: string[] };

/**
 * §5.2 directory labels over the complete set of open working directories:
 * the basename when unique, otherwise the shortest distinguishing parent
 * path (family separators). Identical paths are one directory: they keep the
 * basename and identity falls back to the stable ordinals.
 */
export function disambiguateDirectories(cwds: readonly string[]): string[] {
  const entries: DirEntry[] = cwds.map((original) => ({
    original,
    family: detectPathFamily(original),
    segs: splitSegments(original),
  }));

  return entries.map((entry) => {
    const basename = entry.segs[entry.segs.length - 1] ?? entry.original;
    const key = entry.segs.join("\u0000");
    // Only a different path can make this label ambiguous; repeated entries
    // for the same directory never need a label that separates them.
    const collisions = entries.filter(
      (other) =>
        other.family === entry.family &&
        other.segs.length > 0 &&
        other.segs[other.segs.length - 1] === entry.segs[entry.segs.length - 1] &&
        other.segs.join("\u0000") !== key,
    );
    if (collisions.length === 0) return basename;

    const sep = entry.family === "windows" ? "\\" : "/";
    for (let depth = 2; depth <= entry.segs.length; depth++) {
      const suffix = entry.segs.slice(entry.segs.length - depth).join(sep);
      const ambiguous = collisions.some(
        (other) => other.segs.length >= depth &&
          other.segs.slice(other.segs.length - depth).join(sep) === suffix,
      );
      if (!ambiguous) return suffix;
    }
    // Different originals that normalize to colliding segment suffixes.
    return entry.original;
  });
}

/** §6.4 counts input — membership flags come from the same host snapshot as
 * the projected primaries. */
/** The folder a chat row names beside its agent. Undefined: the chat runs in the
 * directory of the project shown, which the surroundings name already. */
export function cardFolderLabel(
  card: { readonly directoryLabel: string; readonly directoryFull: string },
  projectDirectory: string | undefined,
): string | undefined {
  const project = projectDirectory?.trim();
  return project !== undefined && project !== "" && card.directoryFull === project ? undefined : card.directoryLabel;
}

type CountedCard = {
  primary: CardPrimaryState;
  /** Selectable registered conversation (retained failures included). */
  open: boolean;
  /** Temporary closing presentation card during teardown. */
  closing?: boolean;
  /** A descendant's unresolved request makes the ROOT count as
   * needing input (the shipped attention summary's effective needs-input).
   * Native callers omit it, so their counts stay byte-identical. */
  descendantNeedsInput?: boolean;
};

export const ERROR_STATES: readonly CardPrimaryState[] = [
  "crashed", "error", "session-creation-failed", "session-unavailable", "open-failed", "restore-failed",
];

/** Primary states that count as waiting for the user (needs input or sign-in). */
export function isWaitingState(state: CardPrimaryState): boolean {
  return state === "needs-input" || state === "sign-in-required";
}

/** §5.4 urgency tiers over primary states alone: waiting > error/recovery >
 * any other active state > ready/state-unavailable. Shared by Quick Pick
 * ranking and the Chats pane's most-urgent summary. */
export function stateUrgencyTier(state: CardPrimaryState): number {
  if (isWaitingState(state)) return 0;
  if (ERROR_STATES.includes(state)) return 1;
  return state === "ready" || state === "state-unavailable" ? 3 : 2;
}

export function projectCounts(cards: readonly CountedCard[]): SummaryCounts {
  const active = cards.filter((c) => c.open && !c.closing);
  const counts: SummaryCounts = { open: active.length };
  const working = active.filter((c) => c.primary === "working").length;
  const needsInput = active.filter((c) =>
    isWaitingState(c.primary) || c.descendantNeedsInput === true,
  ).length;
  const errors = active.filter((c) => ERROR_STATES.includes(c.primary)).length;
  const closing = cards.filter((c) => c.closing).length;
  if (working > 0) counts.working = working;
  if (needsInput > 0) counts.needsInput = needsInput;
  if (errors > 0) counts.errors = errors;
  if (closing > 0) counts.closing = closing;
  return counts;
}

/** Host-computed descendant-summary copy — the renderer
 * never formats strings. Undefined = omit the row entirely (no descendant
 * pending input and none unread); never an error count. */
export function formatDescendantSummary(
  rollup: { pendingRequests: number; unreadChildren: number; errorChildren?: number },
): string | undefined {
  const parts: string[] = [];
  if (rollup.pendingRequests > 0) {
    parts.push(
      rollup.pendingRequests === 1
        ? "1 subagent needs input"
        : `${rollup.pendingRequests} subagents need input`,
    );
  }
  if (rollup.unreadChildren > 0) {
    parts.push(
      rollup.unreadChildren === 1
        ? "1 with new activity"
        : `${rollup.unreadChildren} with new activity`,
    );
  }
  // A grouped child's reported error outcome rides the
  // parent card — never the group row, never counts.errors (root-only).
  if ((rollup.errorChildren ?? 0) > 0) {
    parts.push(
      rollup.errorChildren === 1
        ? "1 with a reported error"
        : `${rollup.errorChildren} with reported errors`,
    );
  }
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

/** §5.4 Quick Pick attention groups: needs-input/sign-in > crash/recovery >
 * unread > other; creation order within a group; highest group only. */
type AttentionCard = {
  primary: CardPrimaryState;
  unread: boolean;
};

function attentionGroup(card: AttentionCard): number {
  const tier = stateUrgencyTier(card.primary);
  if (tier < 2) return tier;
  return card.unread ? 2 : 3;
}

export function rankByAttention<T extends AttentionCard>(cards: readonly T[]): T[] {
  return [...cards].sort((a, b) => attentionGroup(a) - attentionGroup(b));
}
