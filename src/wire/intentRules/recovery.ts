// Recovery and restart intent rules.
// Each rule runs after the validatePanelIntent preamble (shape, allow-list, child-target
// restriction, strict keys) and decides the per-command view and ownership policy.

import { inChatSurfaceView, owningChatId, reject, type IntentRule } from "./shared.js";

export const recoveryRetry: IntentRule<"recovery/retry"> = (raw, state, { command }) => {
  // Retry targets the ORIGINAL (agent, cwd, sessionId)
  // establishment — only the owning chat with a retryable recovery may
  // issue it; proven-gone and unsupported states offer no retry.
  if (!inChatSurfaceView(state)) return reject("recovery/retry outside the chat view");
  const chatId = owningChatId(raw, state.chatId);
  if (typeof chatId !== "string") return chatId;
  const recovery = state.recovery;
  if (!recovery || recovery.chatId !== chatId) return reject("no recovery state for this chat");
  if (!recovery.retryable) return reject("this recovery state offers no retry");
  return { accepted: true, intent: { command, chatId } };
};

export const recoveryNewSession: IntentRule<"recovery/new-session"> = (raw, state, { command }) => {
  if (!inChatSurfaceView(state)) return reject("recovery/new-session outside the chat view");
  const chatId = owningChatId(raw, state.chatId);
  if (typeof chatId !== "string") return chatId;
  const recovery = state.recovery;
  if (!recovery || recovery.chatId !== chatId) return reject("no recovery state for this chat");
  if (!recovery.offersNewSession) return reject("this recovery state offers no new session");
  return { accepted: true, intent: { command, chatId } };
};

export const recoveryNewSessionChoice: IntentRule<"recovery/new-session-confirm" | "recovery/new-session-cancel"> = (raw, state, { command }) => {
  // The context-loss confirmation is host-owned and consumed
  // exactly once — stale, cross-chat and repeated choices are rejected.
  if (!inChatSurfaceView(state)) return reject(`${command} outside the chat view`);
  const chatId = owningChatId(raw, state.chatId);
  if (typeof chatId !== "string") return chatId;
  if (state.pendingNewSessionChatId === undefined || raw.chatId !== state.pendingNewSessionChatId) {
    return reject("no pending new-session confirmation for this chat");
  }
  return { accepted: true, intent: { command, chatId: raw.chatId } };
};

export const recoveryRestartRequest: IntentRule<"recovery/restart-request"> = (raw, state, { command }) => {
  // The Restart offer is a host fact about the owning
  // chat's live turn — never renderer-supplied eligibility.
  if (!inChatSurfaceView(state)) return reject("recovery/restart-request outside the chat view");
  const chatId = owningChatId(raw, state.chatId);
  if (typeof chatId !== "string") return chatId;
  if (state.restartOfferedChatId === undefined || raw.chatId !== state.restartOfferedChatId) {
    return reject("no restart offer for this chat");
  }
  return { accepted: true, intent: { command, chatId } };
};

export const recoveryRestartChoice: IntentRule<"recovery/restart-confirm" | "recovery/restart-cancel"> = (raw, state, { command }) => {
  // The host-owned confirmation lease is the ONLY authority —
  // renderer-supplied generations or choices are never read. A root-level restart confirmation is confirmable ONLY from
  // show-chat — never from the restricted child surface.
  if (state.view !== "show-chat") return reject(`${command} outside the chat view`);
  const chatId = owningChatId(raw, state.chatId);
  if (typeof chatId !== "string") return chatId;
  if (state.pendingRestartChatId === undefined || raw.chatId !== state.pendingRestartChatId) {
    return reject("no pending restart confirmation for this chat");
  }
  return { accepted: true, intent: { command, chatId: raw.chatId } };
};
