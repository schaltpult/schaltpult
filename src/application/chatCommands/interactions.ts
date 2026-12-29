// Interaction answers, chat-scoped auto-approve and tool-row cancel.

import { validateFormAnswer } from "../../presentation/elicitationForm.js";
import type { ChatAggregate } from "../../chat/chatTypes.js";
import type { PermissionRuleDraft } from "../../chat/permissionRules.js";
import { parseUrlView } from "../../protocol/elicitationRequest.js";
import { ownerInScope } from "../../wire/interactionTypes.js";
import type { NoticeFrame } from "../../messages/noticeFrames.js";
import { noticeFrame } from "../../messages/noticeFrames.js";

// ---------------------------------------------------------------------------
// Turn health, auto-approve, tool rows
// ---------------------------------------------------------------------------

/** `chat/dismiss-health`: the aggregate is the only dismissal authority; the
 * generation and turn token travel together or not at all. */
export function dismissTurnHealth(
  chat: Pick<ChatAggregate, "dismissHealth">,
  payload: { generation?: number; turnToken?: number },
): ReturnType<ChatAggregate["dismissHealth"]> {
  const expected = payload.generation !== undefined && payload.turnToken !== undefined
    ? { generation: payload.generation, turnToken: payload.turnToken }
    : undefined;
  return chat.dismissHealth(expected);
}

/** `chat/auto-approve-toggle`: one chat-scoped boolean on the owning aggregate. */
export function setChatAutoApprove(chat: Pick<ChatAggregate, "setAutoApprove">, enabled: boolean): void {
  chat.setAutoApprove(enabled);
}

/** `tool/cancel-item`: the aggregate re-reads the advertised marker and owns the refusal notice. */
export function cancelToolItem(
  chat: Pick<ChatAggregate, "cancelItem">,
  toolRowId: string,
): ReturnType<ChatAggregate["cancelItem"]> {
  return chat.cancelItem(toolRowId);
}

// ---------------------------------------------------------------------------
// Interaction answers
// ---------------------------------------------------------------------------

/** Who owns the card an answer targets: `childId` undefined is the root. */
type InteractionOwnerScope = { childId: string | undefined };

type PermissionAnswerOutcome =
  /** `rule`: the user confirmed it with this answer; the host saves it. */
  | { settled: true; rule?: PermissionRuleDraft }
  | {
      settled: false;
      /** `no-pending-card`: no pending permission card for this owner.
       * `not-pending`: the tracker refused (raced or duplicate).
       * `no-rule`: a rule was asked for that this card does not offer. */
      reason: "no-pending-card" | "not-pending" | "no-rule";
    };

/** `chat/permission-answer`: the card is looked up filtered by its owner, so a root card and a
 * child card never alias; then it resolves through the owning aggregate's exactly-once tracker. */
export function answerPermission(
  chat: Pick<ChatAggregate, "pendingInteractions" | "resolveInteraction">,
  answer: { interactionId: string; optionId: string; remember?: true },
  owner: InteractionOwnerScope,
): PermissionAnswerOutcome {
  const card = chat.pendingInteractions().find(
    (c) => c.interactionId === answer.interactionId && ownerInScope(c, owner.childId),
  );
  if (card === undefined || card.kind !== "permission") return { settled: false, reason: "no-pending-card" };
  // The rule is the host's own, made from the card; a view only confirms it.
  const { rule } = card;
  if (answer.remember === true && rule?.offer.optionId !== answer.optionId) {
    return { settled: false, reason: "no-rule" };
  }
  const settled = chat.resolveInteraction(answer.interactionId, {
    outcome: { outcome: "selected", optionId: answer.optionId },
  });
  if (!settled) return { settled: false, reason: "not-pending" };
  return answer.remember === true && rule !== undefined ? { settled: true, rule: rule.draft } : { settled: true };
}

/** Save the rule of an answered card; the notice says why it was not saved. */
export async function saveAnsweredRule(
  save: ((rule: PermissionRuleDraft) => Promise<{ problem?: string }>) | undefined,
  rule: PermissionRuleDraft,
  chatId: string,
): Promise<NoticeFrame | undefined> {
  const { problem } = save === undefined ? { problem: "This server keeps no rules." } : await save(rule);
  return problem === undefined ? undefined : noticeFrame("permission-rule.not-saved", { reason: problem }, { chatId, tone: "error" });
}

type ElicitationAnswer = {
  interactionId: string;
  action: "accept" | "decline" | "cancel";
  content?: Record<string, unknown>;
};

type ElicitationAnswerOutcome =
  | { kind: "settled" }
  /** The tracker refused (raced or duplicate). */
  | { kind: "not-pending" }
  /** No pending elicitation card for this owner. */
  | { kind: "no-pending-card" }
  /** An accept for a card that is not a form (the URL path is its own command). */
  | { kind: "not-a-form" }
  /** A forged accept for a malformed/no-renderable form: settled cancelled, never answered empty. */
  | { kind: "cancelled-unconstructable"; cancelled: boolean }
  /** An accept that failed re-validation: settled cancelled so the card never freezes pending. */
  | { kind: "cancelled-invalid"; cancelled: boolean; errorFields: string[]; unsupportedRequired: boolean };

type ElicitationAnswerOptions = {
  /** Called when an accept failed re-validation, BEFORE the forced cancel resolves, so a host
   * log keeps its original place relative to the cancel's own effects. */
  onRejected?: (rejection: { errorFields: string[]; unsupportedRequired: boolean }) => void;
};

/** `chat/elicitation-answer`: the webview is untrusted. The card must exist for the owner, an
 * accept needs a pending form card (otherwise inert), unsupported required fields reject the
 * answer, and an accept is re-validated against the captured schema before it reaches the
 * tracker: the settled content is always the re-validated values, rebuilt from primitives. */
export function answerElicitation(
  chat: Pick<ChatAggregate, "pendingInteractions" | "resolveInteraction">,
  answer: ElicitationAnswer,
  owner: InteractionOwnerScope,
  options: ElicitationAnswerOptions = {},
): ElicitationAnswerOutcome {
  const card = chat.pendingInteractions().find(
    (c) => c.interactionId === answer.interactionId && c.kind === "elicitation"
      && ownerInScope(c, owner.childId),
  );
  if (card?.kind !== "elicitation") return { kind: "no-pending-card" };
  let content = answer.content;
  if (answer.action === "accept") {
    if (card.mode !== "form") return { kind: "not-a-form" };
    if (card.unconstructable !== undefined) {
      const cancelled = chat.resolveInteraction(answer.interactionId, { action: "cancel" });
      return { kind: "cancelled-unconstructable", cancelled };
    }
    const unsupportedRequired = (card.unsupportedRequired ?? []).length > 0;
    const verdict = validateFormAnswer(card.fields ?? [], card.required ?? [], content ?? {});
    if (unsupportedRequired || !verdict.ok) {
      const errorFields = verdict.ok ? [] : Object.keys(verdict.errors);
      options.onRejected?.({ errorFields, unsupportedRequired });
      const cancelled = chat.resolveInteraction(answer.interactionId, { action: "cancel" });
      return { kind: "cancelled-invalid", cancelled, errorFields, unsupportedRequired };
    }
    content = verdict.values;
  }
  const result = answer.action === "accept" && content !== undefined
    ? { action: "accept", content }
    : { action: answer.action };
  return chat.resolveInteraction(answer.interactionId, result) ? { kind: "settled" } : { kind: "not-pending" };
}

type UrlCardResolution =
  | { kind: "openable"; url: string }
  /** No pending URL-mode card for this interaction owned by `childId` (undefined = root). */
  | { kind: "no-card" }
  /** The card's URL does not re-parse as an openable http(s) URL. */
  | { kind: "not-openable" };

/** `chat/url-open` / `chat/url-open-result`: the pending URL card must belong to the
 * answering scope — a root card and a child card never alias — and its URL must
 * re-parse as an openable http(s) URL before any opener or acceptance runs. */
export function resolveUrlCard(
  chat: Pick<ChatAggregate, "pendingInteractions"> | undefined,
  interactionId: string,
  childId: string | undefined,
): UrlCardResolution {
  const card = chat?.pendingInteractions().find(
    (c) => c.interactionId === interactionId && c.kind === "elicitation"
      && ownerInScope(c, childId) && c.mode === "url",
  );
  if (card?.kind !== "elicitation" || card.url === undefined) return { kind: "no-card" };
  const urlView = parseUrlView(card.url);
  if (urlView === undefined || !urlView.urlOpenable) return { kind: "not-openable" };
  return { kind: "openable", url: urlView.url };
}
