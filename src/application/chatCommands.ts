// N-1: the host-neutral chat command layer. The VS Code panel and the browser
// server both handle these commands against a resolved `ChatAggregate`; the
// domain part (lookups, membership checks, aggregate calls, answer
// re-validation) lives here once. Presentation stays in each host: frames,
// `post(...)`, re-rendering, focus, native dialogs, log prefixes and the
// message-center failures that follow an outcome.
//
// Every function takes the already resolved aggregate (each host resolves it
// the way it always did) plus the typed payload, and returns a small outcome.
// Where the two hosts differ on purpose or by drift the difference is an
// explicit named option; each option is listed in docs/CHAT-COMMANDS-DRIFT.md.
// No `vscode`, no `server/` modules, no DOM, no presentation imports.

import type { PromptHistory } from "../chat/promptHistory.js";
import type { ChatAggregate } from "../chat/chatTypes.js";
import { nextPromptIds, queuedPromptIds, waitingPromptIds } from "../chat/promptQueue.js";
import { validateFormAnswer } from "../presentation/elicitationForm.js";
import { messageText } from "../messages/catalog.js";
import type { CatalogEntry } from "../discovery/catalog.js";
import { sameLaunchIdentity, type ConsentStore } from "../discovery/consent.js";
import type { RestartOutcome } from "../host/conversationRecovery.js";
import { recoveryKindOf } from "../host/recoveryProjection.js";
import { noticeFrame, type NoticeFrame } from "../messages/noticeFrames.js";
import { parseUrlView } from "../protocol/elicitationRequest.js";
import type { CancelActivation } from "../subagents/cancellation.js";
import { errorMessage } from "../util/errorMessage.js";
import type { ChatService, ReconnectConsentOutcome, StartOutcome } from "./chatService.js";
import type { ChatDisplayStore } from "../wire/panelState.js";
import type { AutoContinue, HostMessage } from "../wire/protocol.js";
import type { AnsweredPermission } from "../wire/interactionTypes.js";
import type { PermissionRuleDraft } from "../chat/permissionRules.js";
import { optionFailure, type FieldFailure } from "../messages/optionFailures.js";
import { optionNameFor } from "../presentation/sessionOptionName.js";
import { missingAgentDefinitionReason, MISSING_AGENT_DEFINITION_HINT } from "../messages/missingAgentDefinition.js";

// ---------------------------------------------------------------------------
// Queue
// ---------------------------------------------------------------------------

export type QueueRemoveOutcome =
  | { acted: true }
  /** `unknown-id`: the aggregate refused the remove (not a queued or delivering row). */
  | { acted: false; reason: "unknown-id" };

/** `chat/queue-remove`: a waiting row is removed, a delivering row asks the agent to cancel it.
 * `removeQueued` already refuses an id that is not in the queue; the host logs `acted: false`. */
export function removeQueuedPrompt(chat: Pick<ChatAggregate, "removeQueued">, id: string): QueueRemoveOutcome {
  return chat.removeQueued(id) ? { acted: true } : { acted: false, reason: "unknown-id" };
}

export type QueueShowOutcome =
  | { present: true; text: string }
  | { present: false };

/** `chat/queue-show`: read the full text of one queued/handoff row. Unknown or
 * forged ids are absent, never an error surface. */
export function readQueuedPromptText(
  chat: Pick<ChatAggregate, "queuedPromptText">,
  id: string,
): QueueShowOutcome {
  const result = chat.queuedPromptText(id);
  return result.found ? { present: true, text: result.text } : { present: false };
}

/** `chat/prompts`: what was sent earlier in this project, with the chat's title. */
export function earlierPromptsFrame(
  chatId: string,
  prompts: Pick<PromptHistory, "list" | "enabled">,
  titleOf: (agentName: string, cwd: string, sessionId: string) => string | undefined,
): Extract<HostMessage, { t: "chat-prompts" }> {
  return {
    t: "chat-prompts", chatId, saving: prompts.enabled(),
    prompts: prompts.list().map(({ text, at, agentName, cwd, sessionId }) => {
      const title = titleOf(agentName, cwd, sessionId);
      return { text, at, ...(title === undefined ? {} : { title }) };
    }),
  };
}

export type QueueClearOutcome = { acted: true } | { acted: false; reason: "none-queued" };

export type SelectSessionOptionResult = { ok: false; failure: FieldFailure } | undefined;

/** `chat/option-select`: clear the old failure, name the option, set it, and
 * answer a rejection on the acting connection. Host differences stay explicit
 * callbacks (the message-center clear and the frame channel). */
export async function selectSessionOption(
  chat: Pick<ChatAggregate, "sessionOptions" | "setOption">,
  request: { chatId: string; configId: string; value: string; tabId?: string },
  host: {
    clearFailure?(): void;
    post(frame: HostMessage): void;
  },
): Promise<SelectSessionOptionResult> {
  host.clearFailure?.();
  const optionName = optionNameFor(chat.sessionOptions(), request.configId);
  const result = await chat.setOption(request.configId, request.value);
  if (!result.ok) {
    host.post({ t: "option-error", chatId: request.chatId, optionName, reason: result.reason });
    return {
      ok: false as const,
      failure: optionFailure(request.chatId, request.configId, optionName, result.reason, request.tabId),
    };
  }
  return undefined;
}

export type QueueResumeOutcome = { acted: true } | { acted: false; reason: "not-paused" };

/** `chat/queue-clear`: Clear all clears only still-queued rows (`state === undefined`);
 * Discard (`includeNext: true`) also clears next rows. The delivering/sent row left
 * the queue at shift(), so an empty clear never fires the queue notify. */
export function clearQueuedPrompts(
  chat: Pick<ChatAggregate, "clearQueued" | "queuedProjection">,
  includeNext = false,
): QueueClearOutcome {
  const items = chat.queuedProjection().items;
  const stillQueued = queuedPromptIds(items).length;
  const stillNext = includeNext ? nextPromptIds(items).length : 0;
  if (stillQueued === 0 && stillNext === 0) return { acted: false, reason: "none-queued" };
  chat.clearQueued(includeNext);
  return { acted: true };
}

/** `chat/queue-resume`: Send queued clears a Stop pause; not paused is a no-op. */
export function resumeQueuedPrompts(chat: Pick<ChatAggregate, "resumeQueue">): QueueResumeOutcome {
  return chat.resumeQueue() ? { acted: true } : { acted: false, reason: "not-paused" };
}

export type ScheduledEditOutcome = { acted: true } | { acted: false; reason: "unknown-id" };

/** `chat/queue-update`: a new text or time for a scheduled message. */
export function updateScheduledPrompt(
  chat: Pick<ChatAggregate, "updateScheduled">,
  { id, text, sendAt }: { id: string; text?: string; sendAt?: number },
): ScheduledEditOutcome {
  const change = { ...(text !== undefined ? { text } : {}), ...(sendAt !== undefined ? { sendAt } : {}) };
  return chat.updateScheduled(id, change) ? { acted: true } : { acted: false, reason: "unknown-id" };
}

/** `chat/queue-send`: send a scheduled or queued message now. */
export function sendWaitingPrompt(chat: Pick<ChatAggregate, "sendWaiting">, id: string): ScheduledEditOutcome {
  return chat.sendWaiting(id) ? { acted: true } : { acted: false, reason: "unknown-id" };
}

/** `chat/limit-continue` and `chat/limit-dismiss`: answer the offer to go on
 * after a usage limit. */
export function answerUsageLimit(
  chat: Pick<ChatAggregate, "continueAfterLimit" | "dismissLimit">,
  intent: { command: "chat/limit-continue"; sendAt?: number } | { command: "chat/limit-dismiss" },
): { acted: boolean } {
  return { acted: intent.command === "chat/limit-dismiss" ? chat.dismissLimit() : chat.continueAfterLimit(intent.sendAt) };
}

/** `chat/limit-auto`: go on after a usage limit without being asked. */
export function setChatAutoContinue(chat: Pick<ChatAggregate, "setAutoContinue">, mode: "off" | AutoContinue): void {
  chat.setAutoContinue(mode === "off" ? undefined : mode);
}

/** Teardown of a chat (close, stop): queued and next rows die with the chat, visibly.
 * The notice rows are appended BEFORE the clear so they are posted while the view still
 * shows the chat; an empty queue stays silent. Returns the counts it cleared. */
export function clearQueueForTeardown(
  chat: Pick<ChatAggregate, "appendNotice" | "clearQueued" | "queuedProjection">,
): { cleared: number; clearedNext: number } {
  const items = chat.queuedProjection().items;
  const cleared = waitingPromptIds(items).length; // scheduled rows go with the chat itself
  const clearedNext = nextPromptIds(items).length;
  if (cleared === 0 && clearedNext === 0) return { cleared, clearedNext };
  if (cleared > 0) chat.appendNotice(messageText("queue.cleared-closed"));
  if (clearedNext > 0) chat.appendNotice(messageText("queue.cleared-next", { count: clearedNext }));
  chat.clearQueued(true);
  return { cleared, clearedNext };
}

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
export type InteractionOwnerScope = { childId: string | undefined };

export type PermissionAnswerOutcome =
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
    (c) => c.interactionId === answer.interactionId && (c.child?.childId ?? undefined) === owner.childId,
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

export type ElicitationAnswer = {
  interactionId: string;
  action: "accept" | "decline" | "cancel";
  content?: Record<string, unknown>;
};

export type ElicitationAnswerOutcome =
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

export type ElicitationAnswerOptions = {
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
      && (c.child?.childId ?? undefined) === owner.childId,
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

export type UrlCardResolution =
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
      && (c.child?.childId ?? undefined) === childId && c.mode === "url",
  );
  if (card?.kind !== "elicitation" || card.url === undefined) return { kind: "no-card" };
  const urlView = parseUrlView(card.url);
  if (urlView === undefined || !urlView.urlOpenable) return { kind: "not-openable" };
  return { kind: "openable", url: urlView.url };
}

// ---------------------------------------------------------------------------
// Tool locations
// ---------------------------------------------------------------------------

/** A bounded `tool/open-location` target: a stored tool row, or a permission card's
 * location (a pending card, or a settled card's frozen location list). */
export type ToolLocationTarget =
  | { toolCallId: string; locationIndex: number }
  | { interactionId: string; index: number };

export type LocatedToolLocation = {
  location: { path: string; line?: number } | undefined;
  cwd: string;
};

export type ToolLocationOptions = {
  /** The child the view displays, or undefined for the root chat. The tool row is read from that
   * scope's own snapshot, the permission card is filtered to that scope's owner, and in a child
   * view the cwd is the call's receipt-time dir, then the child's effective dir, then the root's. */
  displayedChildId: string | undefined;
};

/** `tool/open-location`: find the stored location and the directory its relative path resolves
 * against. Containment and opening stay in each host. */
export function locateToolLocation(
  entry: {
    chat: Pick<ChatAggregate, "childNodes" | "snapshot" | "pendingInteractions"> & {
      /** Optional for hand-built test stubs; live aggregates carry it. */
      answeredPermissions?: () => readonly AnsweredPermission[] | undefined;
    };
    cwd: string;
  },
  target: ToolLocationTarget,
  options: ToolLocationOptions,
): LocatedToolLocation {
  const displayed = options.displayedChildId;
  const node = displayed === undefined
    ? undefined
    : entry.chat.childNodes().find((candidate) => candidate.childId === displayed);
  let cwd = entry.cwd;
  if ("interactionId" in target) {
    const inScope = (childId: string | undefined): boolean =>
      displayed === undefined ? childId === undefined : childId === displayed;
    const pending = entry.chat.pendingInteractions().find(
      (c) => c.kind === "permission" && c.interactionId === target.interactionId
        && inScope(c.child?.childId),
    );
    const card = pending?.kind === "permission" ? pending : undefined;
    const settled = card === undefined
      ? (entry.chat.answeredPermissions?.() ?? []).find(
          (c) => c.interactionId === target.interactionId && inScope(c.child?.childId),
        )
      : undefined;
    const location = card !== undefined
      ? card.locations[target.index]
      : settled?.locations?.[target.index];
    if (displayed !== undefined) cwd = node?.effectiveDirs().cwd ?? entry.cwd;
    return { location, cwd };
  }
  const items = displayed === undefined ? entry.chat.snapshot().items : node?.snapshot().items ?? [];
  const item = items.find((i) => i.type === "tool" && i.toolCallId === target.toolCallId);
  const location = item?.type === "tool" ? item.locations?.[target.locationIndex] : undefined;
  if (displayed !== undefined) {
    cwd = node?.receiptContext(target.toolCallId)?.cwd ?? node?.effectiveDirs().cwd ?? entry.cwd;
  }
  return { location, cwd };
}

// ---------------------------------------------------------------------------
// Group B: turn cancel, directed navigation, launch, replacement session
// ---------------------------------------------------------------------------

export type CancelCapturedTurnOutcome =
  | { acted: false; reason: "incomplete-identity" }
  /** The aggregate's guarded cancel is in flight; `accepted` is false when the captured turn
   * is no longer current. The promise is the aggregate's own, so a host keeps its timing. */
  | { acted: true; accepted: Promise<boolean> };

/** `chat/cancel-turn`: only a captured identity (generation AND turn token) may cancel; the
 * renderer captured it at action construction, so no unguarded path remains. */
export function cancelCapturedTurn(
  chat: Pick<ChatAggregate, "cancelTurn">,
  identity: { generation?: number; turnToken?: number },
): CancelCapturedTurnOutcome {
  if (identity.generation === undefined || identity.turnToken === undefined) {
    return { acted: false, reason: "incomplete-identity" };
  }
  return { acted: true, accepted: chat.cancelTurn({ generation: identity.generation, turnToken: identity.turnToken }) };
}

export type CancelLiveTurnOutcome =
  | { acted: false; reason: "no-active-turn" }
  | { acted: true; accepted: Promise<boolean> };

/** Cancel the live turn of one chat: capture its identity and start the
 * aggregate's guarded cancel in one step. No active turn is a no-op; the
 * caller keeps its logging and timing. */
export function cancelLiveTurn(
  chat: Pick<ChatAggregate, "turnIdentity" | "cancelTurn">,
): CancelLiveTurnOutcome {
  const identity = chat.turnIdentity();
  if (identity.status !== "active") return { acted: false, reason: "no-active-turn" };
  return { acted: true, accepted: chat.cancelTurn({ generation: identity.generation, turnToken: identity.turnToken }) };
}

export type DirectedCounterpartOutcome =
  | { acted: true; childId: string }
  | {
      acted: false;
      /** `unknown-message`: no such directed row, or the root session is not known yet.
       * `not-linkable`: the store marked the row unlinked (conflicting or disabled references).
       * `not-root-exchange`: neither participant is the root session (child to child).
       * `no-counterpart`: no other side, or the other side is the root itself.
       * `unannounced`: the other side is not an announced child (stale or historical). */
      reason: "unknown-message" | "not-linkable" | "not-root-exchange" | "no-counterpart" | "unannounced";
    };

/** `directed/open`: click-time counterpart resolution. The row is re-read from the owning
 * root's store by bounded message id, a row the store marked unlinked (`link.linkable !== true`)
 * stays inert, the counterpart is resolved through the live announced tree (never a
 * client-supplied session id), and the result is a selection target only. */
export function resolveDirectedCounterpart(
  chat: Pick<ChatAggregate, "snapshot" | "state" | "childNodes">,
  messageId: string,
): DirectedCounterpartOutcome {
  const entry = chat.snapshot().items.find(
    (item): item is Extract<typeof item, { type: "sessionMessage" }> =>
      item.type === "sessionMessage" && item.messageId === messageId,
  );
  const rootSessionId = chat.state().sessionId;
  if (entry === undefined || rootSessionId === undefined) return { acted: false, reason: "unknown-message" };
  if (entry.link?.linkable !== true) return { acted: false, reason: "not-linkable" };
  // A linked pair is anchored on the root: a child-to-child exchange has no zero-RPC destination.
  const { sender, recipient } = entry.participants;
  if (sender !== rootSessionId && recipient !== rootSessionId) return { acted: false, reason: "not-root-exchange" };
  const counterpart = sender === rootSessionId ? recipient : sender;
  if (counterpart === undefined || counterpart === rootSessionId) return { acted: false, reason: "no-counterpart" };
  const node = chat.childNodes().find((candidate) => candidate.childSessionId === counterpart);
  if (node === undefined) return { acted: false, reason: "unannounced" };
  return { acted: true, childId: node.childId };
}

export type LaunchDecision =
  | { kind: "unknown-agent" }
  /** The current definition has no consent grant: the host shows the consent card. */
  | { kind: "consent-required"; entry: CatalogEntry }
  | { kind: "granted"; entry: CatalogEntry };

/** `welcome/click` (and the panel's begin-chat step) for an agent absent from
 * the current effective catalog: the browser frame's reason/hint and the shared
 * catalog notice both hosts present. */
export function missingAgentDefinitionNotice(agentName: string): {
  code: "configuration.missing-agent-definition";
  params: { agent: string };
  reason: string;
  hint: string;
} {
  return {
    code: "configuration.missing-agent-definition",
    params: { agent: agentName },
    reason: missingAgentDefinitionReason(agentName),
    hint: MISSING_AGENT_DEFINITION_HINT,
  };
}

/** `welcome/click` (and the panel's begin-chat step): the current effective catalog is
 * authoritative for the agent definition, and the consent store decides whether it may start. */
export function decideLaunch(
  catalog: readonly CatalogEntry[],
  consent: Pick<ConsentStore, "has">,
  agentName: string,
): LaunchDecision {
  const entry = catalog.find((candidate) => candidate.name === agentName);
  if (entry === undefined) return { kind: "unknown-agent" };
  return consent.has(entry.name, entry.agentDefinition)
    ? { kind: "granted", entry }
    : { kind: "consent-required", entry };
}

export type ReconnectConsentDecision =
  | { kind: "skip" }
  | { kind: "ask"; entry: CatalogEntry };

/** Same-chat reconnect consent: an already-granted definition or an unknown agent
 * resolves true without a card, so the retry reports the authoritative refusal; a
 * consent-required definition shows the card for the current entry. */
export function reconnectConsentDecision(
  catalog: readonly CatalogEntry[],
  consent: Pick<ConsentStore, "has">,
  agentName: string,
): ReconnectConsentDecision {
  const decision = decideLaunch(catalog, consent, agentName);
  return decision.kind === "consent-required" ? { kind: "ask", entry: decision.entry } : { kind: "skip" };
}

export type ReplacementConfirmOutcome =
  | { valid: true }
  /** `not-armed`: this chat was not the armed one (a late, repeated or forged confirm).
   * `unknown-chat`: the chat is gone.
   * `no-recovery`: its binding no longer needs recovery (`recoveryKindOf` is "none"). */
  | { valid: false; reason: "not-armed" | "unknown-chat" | "no-recovery" };

/** `recovery/new-session-confirm`: a confirm is valid only if this chat was armed
 * (`recovery/new-session`) and its binding still needs recovery. The host consumes the arming
 * state itself before it asks; nothing is created unless this says valid. */
export function confirmReplacement(
  armedChatId: string | undefined,
  chatId: string,
  chat: Pick<ChatAggregate, "state"> | undefined,
): ReplacementConfirmOutcome {
  if (armedChatId !== chatId) return { valid: false, reason: "not-armed" };
  if (chat === undefined) return { valid: false, reason: "unknown-chat" };
  if (recoveryKindOf(chat.state().binding) === "none") return { valid: false, reason: "no-recovery" };
  return { valid: true };
}

export type ReplacementSessionOutcome =
  | { kind: "started"; chatId: string }
  | { kind: "consent-required"; entry: CatalogEntry }
  | { kind: "failed"; error: unknown }
  | { kind: "unknown-agent" }
  /** Cancelled, stale, or the start returned the very chat it was meant to replace. */
  | { kind: "not-started" };

/** `recovery/new-session-confirm`: a fresh context with the same agent definition in the same
 * directory. Only a DIFFERENT chat counts as a replacement; the old chat remains and the draft
 * transfer (host-side, after the host confirms the new chat holds the view) is the caller's. */
export async function startReplacementSession(
  service: { startConversation(entry: CatalogEntry, options: { cwdDir?: string }): Promise<StartOutcome> },
  agent: CatalogEntry,
  replaced: { chatId: string; cwd: string },
): Promise<ReplacementSessionOutcome> {
  const outcome = await service.startConversation(agent, { cwdDir: replaced.cwd });
  if (outcome.status === "started") {
    return outcome.chatId === replaced.chatId ? { kind: "not-started" } : { kind: "started", chatId: outcome.chatId };
  }
  switch (outcome.status) {
    case "consent-required": return { kind: "consent-required", entry: outcome.entry };
    case "failed": return { kind: "failed", error: outcome.error };
    case "unknown-agent": return { kind: "unknown-agent" };
    case "cancelled":
    case "stale": return { kind: "not-started" };
  }
}

/** Moves the unsent draft to the started replacement. The draft is read now, not
 * when the start began, so an edit made meanwhile moves too; text already in the
 * new chat stays, below it. Undefined = there was nothing to move. */
export function moveReplacementDraft(
  drafts: Pick<ChatDisplayStore, "draftOf" | "setDraft">,
  fromChatId: string,
  toChatId: string,
): string | undefined {
  const draft = drafts.draftOf(fromChatId);
  if (draft.length === 0) return undefined;
  const existing = drafts.draftOf(toChatId);
  const moved = existing.length === 0 ? draft : `${draft}\n${existing}`;
  drafts.setDraft(toChatId, moved);
  drafts.setDraft(fromChatId, "");
  return moved;
}

export type ForkChatResult =
  | { ok: true; chatId: string; /** The prompt now in the new chat's composer. */ draft?: string }
  | { ok: false; notice: NoticeFrame };

/** `chat/fork`: fork a chat (at a message row, or as a whole) and open the copy. A fork
 * before a prompt puts that prompt into the new composer, unless something is there already. */
export async function forkChat(
  service: Pick<ChatService, "forkConversation">,
  drafts: Pick<ChatDisplayStore, "draftOf" | "setDraft">,
  source: { chatId: string; title: string; rowId?: string },
  hooks: { onRegistered?(chatId: string, label: string): void; onOverlay?(chatId: string, up: boolean, label: string): void } = {},
): Promise<ForkChatResult> {
  const label = `Fork of ${source.title}`;
  const failed = (reason: string): ForkChatResult =>
    ({ ok: false, notice: noticeFrame("session.fork-failed", { reason }, { chatId: source.chatId, tone: "error" }) });
  const outcome = await service.forkConversation(source.chatId, {
    label,
    ...(source.rowId !== undefined ? { rowId: source.rowId } : {}),
    onRegistered: (chatId) => hooks.onRegistered?.(chatId, label),
    onOverlay: (chatId, up) => hooks.onOverlay?.(chatId, up, label),
  });
  if (outcome.status === "refused") return failed(outcome.reason);
  const { open, promptText } = outcome;
  switch (open.status) {
    case "opened":
    case "focused":
    case "kept": {
      if (promptText === undefined || drafts.draftOf(open.chatId).length > 0) return { ok: true, chatId: open.chatId };
      drafts.setDraft(open.chatId, promptText);
      return { ok: true, chatId: open.chatId, draft: promptText };
    }
    case "failed":
      return failed(`the new session was created but could not be opened (${errorMessage(open.error)})`);
    case "consent-required":
      return failed("the new session was created, but the agent needs launch consent before it can be opened");
    case "unknown-agent":
    case "unsupported":
      return failed("the new session was created, but this agent can no longer open it");
  }
}

/** `chat/auth-sign-out`: the notice to show, whatever the outcome. */
export async function signOutChat(chat: Pick<ChatAggregate, "signOut">, chatId: string): Promise<NoticeFrame> {
  const outcome = await chat.signOut();
  return outcome.ok
    ? noticeFrame("auth.signed-out")
    : noticeFrame("auth.sign-out-failed", { reason: outcome.reason }, { chatId, tone: "error" });
}

export type RewindChatResult =
  /** The composer text now: the removed prompt, above anything typed there. The frame
   * replaces what the composer shows, typed text included. */
  | { ok: true; frame: Extract<HostMessage, { t: "draft-recovered" }> }
  | { ok: false; notice: NoticeFrame };

/** `chat/rewind`: go back to before a prompt in the same chat and put that prompt into the
 * composer. The prompt is gone from the conversation, so its text is never dropped. */
export async function rewindChat(
  chat: Pick<ChatAggregate, "rewindSession">,
  drafts: Pick<ChatDisplayStore, "draftOf" | "setDraft">,
  target: { chatId: string; rowId: string },
): Promise<RewindChatResult> {
  const outcome = await chat.rewindSession(target.rowId);
  if (!outcome.ok) {
    return {
      ok: false,
      notice: noticeFrame("session.rewind-failed", { reason: outcome.reason }, { chatId: target.chatId, tone: "error" }),
    };
  }
  const draft = [outcome.promptText, drafts.draftOf(target.chatId)].filter((text) => text.length > 0).join("\n");
  drafts.setDraft(target.chatId, draft);
  return { ok: true, frame: { t: "draft-recovered", chatId: target.chatId, text: draft, source: "recovery" } };
}

// ---------------------------------------------------------------------------
// Recovery notices (the frame carries no chatId; the host addresses it)
// ---------------------------------------------------------------------------

/** A completed open or retry may present its chat only while that chat's root
 * view is current or nothing is selected — a newer user selection wins. */
export function mayPresentCompletedChat(
  selectedChatId: string | undefined,
  chatId: string,
  selectedChildId?: string,
): boolean {
  return selectedChatId === undefined || (selectedChatId === chatId && selectedChildId === undefined);
}

/** `recovery/retry` failure: the reason is the error's own message. */
export function retryFailedNotice(error: unknown): NoticeFrame {
  return noticeFrame("recovery.retry-failed", { reason: errorMessage(error) }, { tone: "error" });
}

/** `recovery/new-session-confirm` outcome: undefined for a started replacement. */
export function replacementOutcomeNotice(
  outcome: ReplacementSessionOutcome,
  agentName: string,
): NoticeFrame | undefined {
  switch (outcome.kind) {
    case "started":
      return undefined;
    case "failed":
      return noticeFrame("recovery.new-session-failed", { reason: errorMessage(outcome.error) }, { tone: "error" });
    case "consent-required":
      return noticeFrame("recovery.new-session-failed", { reason: `launch consent is required for "${agentName}"` }, { tone: "error" });
    case "unknown-agent":
      return noticeFrame("recovery.new-session-failed", { reason: `agent definition "${agentName}" is not in the current effective catalog` }, { tone: "error" });
    case "not-started":
      return noticeFrame("recovery.new-session-failed", { reason: "the launch changed before it could start" }, { tone: "error" });
  }
}

/** `recovery/restart-confirm` stale warning; suppressed when the restart port already
 * reported a refusal for the same activation. */
export function restartConfirmNotice(
  outcome: RestartOutcome,
  refusalAlreadyPosted: boolean,
): NoticeFrame | undefined {
  if (outcome !== "stale" || refusalAlreadyPosted) return undefined;
  return noticeFrame("recovery.restart-stale", undefined, { tone: "warning" });
}

/** `recovery/restart-failed`: a failed restart-port reconnect, shown once with the reason. */
export function restartFailedNotice(error: unknown, chatId: string): NoticeFrame {
  return noticeFrame("recovery.restart-failed", { reason: errorMessage(error) }, { chatId, tone: "error" });
}

/** Run one restart port's reconnect. A failure is posted once through
 * `onFailure`, then rethrown so confirmRestart maps it to "stale" and the
 * confirm handler suppresses the duplicate stale warning. */
export async function runRestartPort(
  chatId: string,
  reconnect: () => Promise<void>,
  onFailure: (notice: NoticeFrame) => void,
): Promise<void> {
  try {
    await reconnect();
  } catch (error) {
    onFailure(restartFailedNotice(error, chatId));
    throw error;
  }
}

/** `chat/reconnect` failure: one visible notice on the same chat. */
export function reconnectFailedNotice(
  outcome: ReconnectConsentOutcome,
  chatId: string,
): NoticeFrame | undefined {
  if (outcome.status !== "failed") return undefined;
  return noticeFrame("recovery.reconnect-failed", { reason: errorMessage(outcome.error) }, { chatId, tone: "error" });
}

/** `recovery/new-session-confirm` on a confirmation the host no longer holds. */
export function newSessionStaleNotice(chatId: string): NoticeFrame {
  return noticeFrame("recovery.new-session-stale", undefined, { chatId, tone: "warning" });
}

/** `recovery/restart-request` (and `overview/restart-request`) under launch authority. */
export function restartRefusedNotice(refusal: LaunchRefusal, chatId: string): NoticeFrame {
  return noticeFrame("recovery.restart-refused", { reason: refusal.message }, { chatId, tone: "error" });
}

/** `consent/accept` when the shown launch identity changed since the card was displayed. */
export function consentIdentityChangedNotice(): NoticeFrame {
  return noticeFrame("consent.identity-changed");
}

/** `consent/accept` when the durable write of the grant failed. */
export function consentNotSavedNotice(error: unknown): NoticeFrame {
  return noticeFrame("consent.not-saved", { reason: consentNotSavedReason(error) });
}

/** `child/cancel-work` refused by the aggregate (the work is no longer pending). */
export function childStaleActionNotice(chatId: string, childId: string): NoticeFrame {
  return noticeFrame("child.stale-action", undefined, { chatId, childId, tone: "warning" });
}

/** `child/cancel-work` whose cancel send failed. */
export function childCancelSendFailedNotice(chatId: string, childId: string): NoticeFrame {
  return noticeFrame("child.cancel-send-failed", undefined, { chatId, childId, tone: "error" });
}

export type ConsentFlushOutcome =
  | { ok: true }
  | { ok: false; notice: NoticeFrame; error: unknown };

/** The durable-write gate before a consent launch: a failed flush refuses the
 * launch with the one `consent.not-saved` notice and withdraws the consent
 * that was just given (`granted`). The host logs and posts. */
export async function flushConsentDurably(
  consent: Pick<ConsentStore, "flush" | "revoke">,
  granted?: Pick<CatalogEntry, "name" | "agentDefinition">,
): Promise<ConsentFlushOutcome> {
  try {
    await consent.flush();
    return { ok: true };
  } catch (error) {
    if (granted !== undefined) {
      consent.revoke(granted.name, granted.agentDefinition);
      // A withdrawal that fails as well must not refuse the next consent.
      await consent.flush().catch(() => undefined);
    }
    return { ok: false, notice: consentNotSavedNotice(error), error };
  }
}

// ---------------------------------------------------------------------------
// Restart arming, consent grant, child cancel
// ---------------------------------------------------------------------------

export type LaunchRefusal = {
  reason: "unknown-chat" | "missing-agent-definition" | "consent-required";
  /** The sentence both hosts show when a restart is refused. */
  message: string;
};

/** `recovery/restart-request` (and `overview/restart-request`): a read-only pre-check of the
 * launch authority a reconnect would consult, so a restart that is certain to be refused at
 * confirm time is refused when it is armed: the agent definition must still be in the effective
 * catalog and consented. The confirm-time reconnect stays authoritative. `authority` is
 * undefined when the host has no live project/application for the chat. */
export function launchRefusal(
  chatId: string,
  entry: { agentName: string } | undefined,
  authority: { catalog: readonly CatalogEntry[]; consent: Pick<ConsentStore, "has"> } | undefined,
): LaunchRefusal | undefined {
  if (authority === undefined || entry === undefined) {
    return { reason: "unknown-chat", message: `Reconnect refused: chat ${chatId} is no longer live.` };
  }
  const current = authority.catalog.find((candidate) => candidate.name === entry.agentName);
  if (current === undefined) {
    return {
      reason: "missing-agent-definition",
      message: `Reconnect refused: agent definition "${entry.agentName}" is not in the current effective catalog. Add or restore it in the agent management surface, then reconnect.`,
    };
  }
  if (!authority.consent.has(entry.agentName, current.agentDefinition)) {
    return {
      reason: "consent-required",
      message: `Reconnect refused: the current agent definition for "${entry.agentName}" has not been consented. Launch it again to review the command and grant consent.`,
    };
  }
  return undefined;
}

/** `recovery/restart-request` and `overview/restart-request` arming: the shared launch-authority
 * pre-check, one refusal notice on failure, else the restart lease is requested. Returns whether
 * the lease was armed (the host resets its own refusal-posted flag around this call). */
export function armRestartGuarded(
  chatId: string,
  entry: { agentName: string } | undefined,
  authority: { catalog: readonly CatalogEntry[]; consent: Pick<ConsentStore, "has"> } | undefined,
  ports: {
    postRefusal(refusal: LaunchRefusal): void;
    requestRestart(chatId: string): "armed" | "ineligible";
  },
): boolean {
  const refusal = launchRefusal(chatId, entry, authority);
  if (refusal !== undefined) {
    ports.postRefusal(refusal);
    return false;
  }
  return ports.requestRestart(chatId) === "armed";
}

/** The reason a failed grant write is quoted with: the error's message, or the value as text. */
export function consentNotSavedReason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export type ConsentGrantOutcome =
  | { kind: "granted"; entry: CatalogEntry }
  /** The agent is gone from the catalog or its launch identity changed since the card was shown. */
  | { kind: "identity-changed" };

/** `consent/accept`: consent is granted for an exact command vector, so the identity the user
 * saw must be the one granted. The shown definition is compared with the CURRENT catalog entry;
 * on a mismatch nothing is granted. The durable flush and the start that follow are the host's. */
export function grantShownConsent(
  catalog: readonly CatalogEntry[],
  consent: Pick<ConsentStore, "grant">,
  shown: { agentName: string; agentDefinition: CatalogEntry["agentDefinition"] },
): ConsentGrantOutcome {
  const current = catalog.find((candidate) => candidate.name === shown.agentName);
  if (current === undefined || !sameLaunchIdentity(shown.agentName, shown.agentDefinition, current.agentDefinition)) {
    return { kind: "identity-changed" };
  }
  consent.grant(current.name, current.agentDefinition);
  return { kind: "granted", entry: current };
}

/** The one mapping from an authorized cancel activation to its
 * user-visible effect. A sent or already-pending activation shows nothing: the armed pending
 * flag rides the diffed `child-facts` patch, so a repeat activation can never manufacture a
 * second send. */
export function childCancelEffect(activation: CancelActivation): "none" | "stale-action" | "send-failed" {
  switch (activation.kind) {
    case "sent":
    case "already-pending":
      return "none";
    case "refused":
      return "stale-action";
    case "send-failed":
      return "send-failed";
  }
}
