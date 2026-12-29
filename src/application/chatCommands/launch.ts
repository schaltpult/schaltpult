// Turn cancel, directed navigation, launch, replacement session, fork, rewind.

import { errorMessage } from "../../util/errorMessage.js";
import type { ChatAggregate } from "../../chat/chatTypes.js";
import type { CatalogEntry } from "../../discovery/catalog.js";
import type { ConsentStore } from "../../discovery/consent.js";
import { recoveryKindOf } from "../../host/recoveryProjection.js";
import { noticeFrame, type NoticeFrame } from "../../messages/noticeFrames.js";
import { MISSING_AGENT_DEFINITION_HINT, missingAgentDefinitionReason } from "../../messages/missingAgentDefinition.js";
import { resolveLaunchTarget, type LaunchTarget } from "../launchAuthority.js";
import type { ChatService, StartOutcome } from "../chatService.js";
import type { ChatDisplayStore } from "../../wire/panelState.js";
import type { HostMessage } from "../../wire/protocol.js";

// ---------------------------------------------------------------------------
// Group B: turn cancel, directed navigation, launch, replacement session
// ---------------------------------------------------------------------------

type CancelCapturedTurnOutcome =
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

type CancelLiveTurnOutcome =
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

type DirectedCounterpartOutcome =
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
): LaunchTarget {
  return resolveLaunchTarget(catalog, consent, agentName);
}

type ReconnectConsentDecision =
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

type ReplacementConfirmOutcome =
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

type ForkChatResult =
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

type RewindChatResult =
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
