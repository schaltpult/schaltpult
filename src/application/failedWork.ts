// Chat-owned failed work. A failed or
// uncertain submission keeps its full text, attachment descriptors and reason
// until an explicit recovery, an explicit discard, or runtime end. Recovery is
// synchronous and single-winner: the destination commit runs BEFORE the source
// item is released, so an interruption leaves exactly one complete owner.
//
// Lifetime is the server runtime. There is deliberately no eviction, cap or
// timer: a silent drop would lose owned work. A future bound must be a
// visible refusal, never a drop.

import type { AttachmentDescriptor } from "./submissionAcceptance.js";
import { errorMessage } from "../util/errorMessage.js";

type FailedOutcome = "failed" | "uncertain";

type FailedWorkInput = {
  projectId: string;
  chatId: string;
  actionId: string;
  agentName: string;
  text: string;
  attachments: readonly AttachmentDescriptor[];
  reason?: string;
  outcome: FailedOutcome;
  via: "queued" | "direct";
  /** v2 (D6c): the submission's key, kept host-side for an explicit Retry. */
  idempotencyKey?: string;
};

type FailedWorkItem = Readonly<FailedWorkInput & {
  itemId: string;
  sequence: number;
  failedAt: number;
}>;

/** Wire projection: no action id, no project, no agent name. */
export type FailedWorkRow = {
  itemId: string;
  chatId: string;
  sequence: number;
  text: string;
  attachments: readonly AttachmentDescriptor[];
  outcome: FailedOutcome;
  reason?: string;
};

export type RecoveryDestination = {
  text: string;
  attachments: readonly AttachmentDescriptor[];
  revision: number;
};

export type RecoveryResolution = "replace" | "append";

type RecoveryOutcome =
  | {
      kind: "recovered";
      recoveryId: string;
      itemId: string;
      chatId: string;
      resolution: "direct" | RecoveryResolution;
      receipt?: unknown;
    }
  | { kind: "conflict"; recoveryId: string; itemId: string; destinationRevision: number }
  | { kind: "failed"; recoveryId: string; itemId: string; reason: string }
  | { kind: "unknown"; recoveryId: string };

export type DiscardOutcome =
  | { kind: "discarded"; recoveryId: string; itemId: string; chatId: string }
  | { kind: "unknown"; recoveryId: string };

/** V9 (D6c): the row is released only after the agent accepted the resend. */
type RetryOutcome =
  | { kind: "retried"; recoveryId: string; itemId: string; chatId: string }
  | { kind: "unknown"; recoveryId: string; itemId?: string };

type AddOutcome =
  | { kind: "added"; item: FailedWorkItem }
  | { kind: "refused"; reason: "empty" };

type RecoverRequest = {
  tabId: string;
  chatId: string;
  itemId: string;
  recoveryId: string;
  destination: RecoveryDestination;
  resolution?: RecoveryResolution;
  expectedRevision?: number;
  commit: (destination: { text: string; attachments: readonly AttachmentDescriptor[] }) => unknown;
};

type DiscardRequest = {
  tabId: string;
  chatId: string;
  itemId: string;
  recoveryId: string;
};

/** A failed retry keeps the row and replaces its reason — no new item. */
type FailUpdateOutcome =
  | { kind: "failed"; itemId: string; chatId: string; reason: string }
  | { kind: "unknown"; itemId: string; chatId: string };

export function createFailedWorkStore(options: { mintItemId?: () => string; now?: () => number } = {}) {
  let counter = 0;
  const mintItemId = options.mintItemId ?? (() => `failed-${++counter}`);
  const now = options.now ?? Date.now;
  const items = new Map<string, FailedWorkItem>();
  const itemKeys = new Map<string, string>();
  // One memo per intent: a recovery id replayed under another intent must not
  // return a foreign union member.
  const MEMO_INTENTS = ["recover", "discard", "retry"] as const;
  type MemoIntent = (typeof MEMO_INTENTS)[number];
  type OutcomeFor<I extends MemoIntent> =
    I extends "recover" ? RecoveryOutcome
      : I extends "discard" ? DiscardOutcome
        : RetryOutcome;
  const memos: { [I in MemoIntent]: Map<string, OutcomeFor<I>> } = {
    recover: new Map<string, RecoveryOutcome>(),
    discard: new Map<string, DiscardOutcome>(),
    retry: new Map<string, RetryOutcome>(),
  };
  const memoKey = (tabId: string, recoveryId: string): string => JSON.stringify([tabId, recoveryId]);
  const rememberedElsewhere = (key: string, intent: MemoIntent): boolean =>
    MEMO_INTENTS.some((other) => other !== intent && memos[other].has(key));
  const itemKey = (chatId: string, actionId: string): string => JSON.stringify([chatId, actionId]);
  let sequence = 0;

  const rowOf = (item: FailedWorkItem): FailedWorkRow => ({
    itemId: item.itemId,
    chatId: item.chatId,
    sequence: item.sequence,
    text: item.text,
    attachments: item.attachments,
    outcome: item.outcome,
    ...(item.reason !== undefined ? { reason: item.reason } : {}),
  });
  const itemOf = (chatId: string, itemId: string): FailedWorkItem | undefined => {
    const key = itemKeys.get(itemId);
    if (key === undefined) return undefined;
    const item = items.get(key);
    return item !== undefined && item.chatId === chatId ? item : undefined;
  };
  const release = (item: FailedWorkItem): void => {
    items.delete(itemKey(item.chatId, item.actionId));
    itemKeys.delete(item.itemId);
  };

  /** Shared consume path for discard/retry: intent-specific memo replay, owner
   * lookup, release and memoise. A remembered id under another intent answers
   * `differentIntent` instead of replaying a foreign outcome. */
  function consume<I extends MemoIntent>(
    intent: I,
    request: DiscardRequest,
    answers: {
      missing: () => OutcomeFor<I>;
      differentIntent: () => OutcomeFor<I>;
    },
    build: (item: FailedWorkItem) => OutcomeFor<I>,
  ): OutcomeFor<I> {
    const key = memoKey(request.tabId, request.recoveryId);
    const remembered = memos[intent].get(key);
    if (remembered !== undefined) return remembered;
    if (rememberedElsewhere(key, intent)) return answers.differentIntent();
    const item = itemOf(request.chatId, request.itemId);
    if (item === undefined) return answers.missing();
    release(item);
    const outcome = build(item);
    memos[intent].set(key, outcome);
    return outcome;
  }

  return {
    add(input: FailedWorkInput): AddOutcome {
      const existing = items.get(itemKey(input.chatId, input.actionId));
      if (existing !== undefined) return { kind: "added", item: existing };
      if (input.text.length === 0 && input.attachments.length === 0) {
        return { kind: "refused", reason: "empty" };
      }
      const item: FailedWorkItem = Object.freeze({
        projectId: input.projectId,
        chatId: input.chatId,
        actionId: input.actionId,
        agentName: input.agentName,
        text: input.text,
        attachments: Object.freeze([...input.attachments]) as readonly AttachmentDescriptor[],
        ...(input.reason !== undefined ? { reason: input.reason } : {}),
        ...(input.idempotencyKey !== undefined ? { idempotencyKey: input.idempotencyKey } : {}),
        outcome: input.outcome,
        via: input.via,
        itemId: mintItemId(),
        sequence: ++sequence,
        failedAt: now(),
      });
      const key = itemKey(item.chatId, item.actionId);
      items.set(key, item);
      itemKeys.set(item.itemId, key);
      return { kind: "added", item };
    },
    rows(chatId: string): FailedWorkRow[] {
      return [...items.values()]
        .filter(item => item.chatId === chatId)
        .sort((left, right) => left.sequence - right.sequence)
        .map(rowOf);
    },
    has(chatId: string, itemId: string): boolean {
      return itemOf(chatId, itemId) !== undefined;
    },
    itemOf(chatId: string, itemId: string): FailedWorkItem | undefined {
      return itemOf(chatId, itemId);
    },
    recover(request: RecoverRequest): RecoveryOutcome {
      const key = memoKey(request.tabId, request.recoveryId);
      const remembered = memos.recover.get(key);
      if (remembered !== undefined) return remembered;
      if (rememberedElsewhere(key, "recover")) return { kind: "unknown", recoveryId: request.recoveryId };
      const item = itemOf(request.chatId, request.itemId);
      if (item === undefined) return { kind: "unknown", recoveryId: request.recoveryId };
      const destination = request.destination;
      const resolution = request.resolution;
      const hasDestination = destination.text.length > 0 || destination.attachments.length > 0;
      if (hasDestination && (resolution === undefined || request.expectedRevision !== destination.revision)) {
        return {
          kind: "conflict",
          recoveryId: request.recoveryId,
          itemId: item.itemId,
          destinationRevision: destination.revision,
        };
      }

      let text: string;
      let attachments: readonly AttachmentDescriptor[];
      let applied: "direct" | RecoveryResolution;
      if (!hasDestination) {
        text = item.text;
        attachments = item.attachments;
        applied = "direct";
      } else if (resolution === "replace") {
        text = item.text;
        attachments = item.attachments;
        applied = "replace";
      } else {
        text = destination.text.length > 0 && item.text.length > 0
          ? `${destination.text}\n${item.text}`
          : destination.text.length > 0
            ? destination.text
            : item.text;
        const seen = new Set(destination.attachments.map(descriptor => descriptor.id));
        const merged: AttachmentDescriptor[] = [...destination.attachments];
        for (const descriptor of item.attachments) {
          if (seen.has(descriptor.id)) continue;
          seen.add(descriptor.id);
          merged.push(descriptor);
        }
        attachments = merged;
        applied = "append";
      }

      let receipt: unknown;
      try {
        receipt = request.commit({ text, attachments });
      } catch (error) {
        return {
          kind: "failed",
          recoveryId: request.recoveryId,
          itemId: item.itemId,
          reason: errorMessage(error),
        };
      }
      release(item);
      const outcome: RecoveryOutcome = {
        kind: "recovered",
        recoveryId: request.recoveryId,
        itemId: item.itemId,
        chatId: item.chatId,
        resolution: applied,
        receipt,
      };
      memos.recover.set(key, outcome);
      return outcome;
    },
    discard(request: DiscardRequest): DiscardOutcome {
      return consume("discard", request, {
        missing: () => ({ kind: "unknown", recoveryId: request.recoveryId }),
        differentIntent: () => ({ kind: "unknown", recoveryId: request.recoveryId }),
      }, (item) => ({
        kind: "discarded",
        recoveryId: request.recoveryId,
        itemId: item.itemId,
        chatId: item.chatId,
      }));
    },
    /** V9 (D6c): consume the row for a successful resend. */
    retry(request: DiscardRequest): RetryOutcome {
      return consume("retry", request, {
        missing: () => ({ kind: "unknown", recoveryId: request.recoveryId }),
        // A different intent under the same id is malformed; name the refused row.
        differentIntent: () => ({ kind: "unknown", recoveryId: request.recoveryId, itemId: request.itemId }),
      }, (item) => ({
        kind: "retried",
        recoveryId: request.recoveryId,
        itemId: item.itemId,
        chatId: item.chatId,
      }));
    },
    /** A failed resend keeps the row and names the new failure. */
    failRetry(chatId: string, itemId: string, reason: string): FailUpdateOutcome {
      const key = itemKeys.get(itemId);
      const item = key === undefined ? undefined : items.get(key);
      if (key === undefined || item === undefined || item.chatId !== chatId) {
        return { kind: "unknown", itemId, chatId };
      }
      const next: FailedWorkItem = Object.freeze({ ...item, reason });
      items.set(key, next);
      return { kind: "failed", itemId, chatId, reason };
    },
    outcomeOf(tabId: string, recoveryId: string): RecoveryOutcome | DiscardOutcome | RetryOutcome {
      const key = memoKey(tabId, recoveryId);
      return memos.recover.get(key) ?? memos.discard.get(key) ?? memos.retry.get(key) ?? { kind: "unknown", recoveryId };
    },
    forgetTab(tabId: string): void {
      for (const intent of MEMO_INTENTS) {
        const map = memos[intent];
        for (const key of [...map.keys()]) {
          const [owner] = JSON.parse(key) as [string, string];
          if (owner === tabId) map.delete(key);
        }
      }
    },
    size: (): number => items.size,
    dispose(): void {
      items.clear();
      itemKeys.clear();
      for (const intent of MEMO_INTENTS) memos[intent].clear();
    },
  };
}

export type FailedWorkStore = ReturnType<typeof createFailedWorkStore>;
