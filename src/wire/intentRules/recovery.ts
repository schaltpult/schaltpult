// Recovery and restart intent rules.
// The view, the shown chat and the allowed keys are checked before a rule runs (../panelIntents.ts).

import { accept, reject, type IntentRule } from "./shared.js";

export const recoveryRetry: IntentRule<"recovery/retry"> = (_raw, state, { chatId }) => {
  // Retry targets the ORIGINAL (agent, cwd, sessionId)
  // establishment — only the owning chat with a retryable recovery may
  // issue it; proven-gone and unsupported states offer no retry.
  const recovery = state.recovery;
  if (!recovery || recovery.chatId !== chatId) return reject("no recovery state for this chat");
  if (!recovery.retryable) return reject("this recovery state offers no retry");
  return accept({ chatId });
};

export const recoveryNewSession: IntentRule<"recovery/new-session"> = (_raw, state, { chatId }) => {
  const recovery = state.recovery;
  if (!recovery || recovery.chatId !== chatId) return reject("no recovery state for this chat");
  if (!recovery.offersNewSession) return reject("this recovery state offers no new session");
  return accept({ chatId });
};

export const recoveryNewSessionChoice: IntentRule<"recovery/new-session-confirm" | "recovery/new-session-cancel"> = (_raw, state, { chatId }) => {
  // The context-loss confirmation is host-owned and consumed
  // exactly once — stale, cross-chat and repeated choices are rejected.
  if (state.pendingNewSessionChatId === undefined || chatId !== state.pendingNewSessionChatId) {
    return reject("no pending new-session confirmation for this chat");
  }
  return accept({ chatId });
};

export const recoveryRestartRequest: IntentRule<"recovery/restart-request"> = (_raw, state, { chatId }) => {
  // The Restart offer is a host fact about the owning
  // chat's live turn — never renderer-supplied eligibility.
  if (state.restartOfferedChatId === undefined || chatId !== state.restartOfferedChatId) {
    return reject("no restart offer for this chat");
  }
  return accept({ chatId });
};

export const recoveryRestartChoice: IntentRule<"recovery/restart-confirm" | "recovery/restart-cancel"> = (_raw, state, { chatId }) => {
  // The host-owned confirmation lease is the ONLY authority —
  // renderer-supplied generations or choices are never read. A root-level restart confirmation is confirmable ONLY from
  // show-chat — never from the restricted child surface.
  if (state.pendingRestartChatId === undefined || chatId !== state.pendingRestartChatId) {
    return reject("no pending restart confirmation for this chat");
  }
  return accept({ chatId });
};
