// The ONE conversation-scoped stop decision. A capture holds
// only structural consequence identities — never draft or queue text — so
// identical repeats share one pending decision and changed facts renew it
// before any destructive effect. Callers revalidate the live capture at
// confirmation; a stale generation or retired turn changes the set, it never
// silently targets replacement work.
//
// The draft policy is fixed at construction. The native VSIX uses the
// default "destructive" policy: its draft is destroyed with the chat, so a
// draft typed between the confirmation card and Stop must renew the decision.
// The browser runtime uses "retained" (each tab keeps its own draft privately),
// so one tab's draft presence can neither renew nor abort another tab's stop.

import { nextPromptIds, waitingPromptIds } from "../chat/promptQueue.js";
import type { ChatAggregate } from "../chat/chatTypes.js";

type StopDraftPolicy = "destructive" | "retained";

type StopTurn =
  | { kind: "absent" }
  | { kind: "present"; phase: "running" | "waiting" | "cancelling"; turnToken: number };

export type StopCapture = {
  chatId: string;
  generation: number;
  lifecycle: "establishing" | "ready" | "auth" | "crashed";
  turn: StopTurn;
  /** Sorted pending request identities, the root's and its subagents' (presence only). */
  requests: readonly string[];
  /** Sorted queued prompt identities (presence only). */
  queue: readonly string[];
  /** Sorted send-now next row identities (presence only). */
  queueNext: readonly string[];
  /** Sorted identities of the work still running in the background. */
  background: readonly string[];
  /** Presence only — the retained text is never part of a confirmation. */
  draft: "absent" | "present";
};

export type StopCaptureInput = {
  chatId: string;
  generation: number;
  lifecycle: string;
  turn: { phase: string; turnToken?: number };
  requests: readonly string[];
  queue: readonly string[];
  queueNext?: readonly string[];
  background?: readonly string[];
  /** Text or files that were not sent. */
  draft: { kind: "absent" } | { kind: "present"; text: string };
};

type StopVerdict =
  | { kind: "safe"; capture: StopCapture }
  | { kind: "confirmation"; capture: StopCapture; question: number }
  | { kind: "duplicate"; capture: StopCapture; question: number }
  | { kind: "renewed"; capture: StopCapture; question: number }
  | { kind: "confirmed"; capture: StopCapture; question: number }
  | { kind: "closing"; capture: StopCapture }
  | { kind: "stale" };

type StopRequestVerdict = Exclude<StopVerdict, { kind: "confirmed" }>;
type StopConfirmVerdict = Exclude<StopVerdict, { kind: "safe" } | { kind: "confirmation" } | { kind: "duplicate" }>;

type PendingDecision = { capture: StopCapture; question: number };

function lifecycleKind(phase: string): StopCapture["lifecycle"] {
  if (phase === "ready") return "ready";
  if (phase === "auth-required" || phase === "authenticating") return "auth";
  if (phase === "error" || phase === "crashed" || phase === "closed") return "crashed";
  return "establishing";
}

function turnOf(input: StopCaptureInput["turn"]): StopTurn {
  if (input.phase === "idle" || input.turnToken === undefined) return { kind: "absent" };
  switch (input.phase) {
    case "running": return { kind: "present", phase: "running", turnToken: input.turnToken };
    case "waiting": return { kind: "present", phase: "waiting", turnToken: input.turnToken };
    case "cancelRequested": return { kind: "present", phase: "cancelling", turnToken: input.turnToken };
    default: return { kind: "absent" };
  }
}

/** Normalize a live consequence set: sorted identities, presence-only draft. */
export function captureStop(input: StopCaptureInput): StopCapture {
  return {
    chatId: input.chatId,
    generation: input.generation,
    lifecycle: lifecycleKind(input.lifecycle),
    turn: turnOf(input.turn),
    requests: [...input.requests].sort(),
    queue: [...input.queue].sort(),
    queueNext: [...(input.queueNext ?? [])].sort(),
    background: [...(input.background ?? [])].sort(),
    draft: input.draft.kind,
  };
}

type ChatStopSource = Pick<
  ChatAggregate,
  "state" | "turnIdentity" | "connectionIdentity" | "pendingInteractions" | "queuedProjection"
>;

/** Capture the live chat consequence set for the shared stop decision. */
export function captureChatStop(
  chatId: string,
  chat: ChatStopSource,
  draft: { kind: "absent" } | { kind: "present"; text: string },
): StopCapture {
  const state = chat.state();
  const identity = chat.turnIdentity();
  return captureStop({
    chatId,
    generation: chat.connectionIdentity()?.generation ?? 0,
    lifecycle: state.lifecycle.phase,
    turn: { phase: state.turn.phase, ...(identity.status === "active" ? { turnToken: identity.turnToken } : {}) },
    // Subagents' requests count too: closing cancels them all.
    requests: chat.pendingInteractions().map(card => card.interactionId),
    queue: waitingPromptIds(chat.queuedProjection().items),
    queueNext: nextPromptIds(chat.queuedProjection().items),
    background: state.background.map(item => item.key),
    draft,
  });
}

function normalize(capture: StopCapture): StopCapture {
  return {
    ...capture,
    requests: [...capture.requests].sort(),
    queue: [...capture.queue].sort(),
    queueNext: [...capture.queueNext].sort(),
    background: [...capture.background].sort(),
  };
}

function sameConsequences(a: StopCapture, b: StopCapture): boolean {
  return JSON.stringify(normalize(a)) === JSON.stringify(normalize(b));
}

type SharedCapture = Omit<StopCapture, "draft">;

function sharedOf(capture: StopCapture): SharedCapture {
  const { draft: _draft, ...shared } = normalize(capture);
  return shared;
}

/**
 * Compare only consequences shared across connections. Draft presence is
 * tab-private under the retained policy; every other field still differs.
 */
function sameSharedConsequences(a: StopCapture, b: StopCapture): boolean {
  return JSON.stringify(sharedOf(a)) === JSON.stringify(sharedOf(b));
}

/** Background work ends on its own at any time. Having less of it than was
 * confirmed is no reason to ask again; anything new is. */
function withFinishedBackground(confirmed: StopCapture, live: StopCapture): StopCapture {
  return live.background.every(key => confirmed.background.includes(key))
    ? { ...confirmed, background: live.background }
    : confirmed;
}

/** Nothing at risk: no unsent text, live turn, pending request, waiting row or background work. */
function hasNoWork(capture: StopCapture): boolean {
  return capture.draft === "absent" && capture.turn.kind === "absent" && capture.requests.length === 0 && capture.queue.length === 0 && capture.queueNext.length === 0 && capture.background.length === 0;
}

export function createStopGuard(options?: { draft?: StopDraftPolicy }) {
  const same = options?.draft === "retained" ? sameSharedConsequences : sameConsequences;
  const pending = new Map<string, PendingDecision>();
  const closing = new Set<string>();
  let questionSeq = 0;
  return {
    /** Ask for a decision; `safe` means stop immediately with no confirmation. */
    request(input: StopCapture): StopRequestVerdict {
      const capture = normalize(input);
      if (closing.has(capture.chatId)) return { kind: "closing", capture };
      if (hasNoWork(capture)) {
        pending.delete(capture.chatId);
        return { kind: "safe", capture };
      }
      const current = pending.get(capture.chatId);
      if (current !== undefined && same(current.capture, capture)) {
        return { kind: "duplicate", capture, question: current.question };
      }
      const renewed = current !== undefined;
      const question = ++questionSeq;
      pending.set(capture.chatId, { capture, question });
      return { kind: renewed ? "renewed" : "confirmation", capture, question };
    },
    /** Revalidate the LIVE capture against the pending decision. */
    confirm(input: StopCapture): StopConfirmVerdict {
      const capture = normalize(input);
      if (closing.has(capture.chatId)) return { kind: "closing", capture };
      const current = pending.get(capture.chatId);
      if (current === undefined) return { kind: "stale" };
      if (!same(withFinishedBackground(current.capture, capture), capture)) {
        const question = ++questionSeq;
        pending.set(capture.chatId, { capture, question });
        return { kind: "renewed", capture, question };
      }
      const question = current.question;
      pending.delete(capture.chatId);
      return { kind: "confirmed", capture, question };
    },
    /** Mark the destructive effect as started; repeats never re-enter. */
    beginClosing(chatId: string): void { closing.add(chatId); },
    cancel(chatId: string): boolean { return pending.delete(chatId); },
    settle(chatId: string): void { pending.delete(chatId); closing.delete(chatId); },
    pending(chatId: string): StopCapture | undefined { return pending.get(chatId)?.capture; },
    pendingQuestion(chatId: string): number | undefined { return pending.get(chatId)?.question; },
    isClosing(chatId: string): boolean { return closing.has(chatId); },
  };
}
