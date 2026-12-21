// Welcome-view and launcher intent rules.
// Each rule runs after the validatePanelIntent preamble (shape, allow-list, child-target
// restriction, strict keys) and decides the per-command view and ownership policy.

import { owningChatId, reject, type IntentRule } from "./shared.js";

export const welcomeClick: IntentRule<"welcome/click"> = (raw, state, { command }) => {
  if (state.view !== "welcome" && state.view !== "show-chat" && state.view !== "select-agent") {
    return reject("welcome/click outside a startable view");
  }
  // The replacement-catalog overlay also lives in show-chat — the
  // owning chatId is required there too so a forged click cannot start a
  // new chat over a running one.
  if (state.view === "select-agent" || state.view === "show-chat") {
    const owner = owningChatId(raw, state.chatId);
    if (typeof owner !== "string") return owner;
  }
  if (typeof raw.name !== "string" || raw.name.length === 0) return reject("invalid agent name");
  // The unified launcher shows the working directory
  // before starting — an optional path string (bounded, path-shaped).
  if (raw.cwdDir !== undefined && (typeof raw.cwdDir !== "string" || raw.cwdDir.length === 0 || raw.cwdDir.length > 4_096)) {
    return reject("invalid cwdDir");
  }
  // Opaque client correlation id: bounded, never an authority.
  if (raw.startId !== undefined && (typeof raw.startId !== "string" || raw.startId.length === 0 || raw.startId.length > 128)) {
    return reject("invalid startId");
  }
  return {
    accepted: true,
    intent: {
      command,
      name: raw.name,
      ...(raw.cwdDir !== undefined ? { cwdDir: raw.cwdDir } : {}),
      ...(raw.startId !== undefined ? { startId: raw.startId } : {}),
    },
  };
};

export const welcomeChangeFolder: IntentRule<"welcome/change-folder"> = (_raw, state, { command }) => {
  // Only the launcher's own directory row may re-pick.
  if (state.view !== "welcome") return reject("welcome/change-folder outside the launcher");
  if (state.launcher === undefined) return reject("no launcher open");
  return { accepted: true, intent: { command } };
};

export const welcomeLauncherCancel: IntentRule<"welcome/launcher-cancel"> = (_raw, state, { command }) => {
  // Cancel returns to the previous displayed conversation.
  if (state.view !== "welcome") return reject("welcome/launcher-cancel outside the launcher");
  if (state.launcher?.returnChatId == null) return reject("no conversation to return to");
  return { accepted: true, intent: { command } };
};

export const welcomeAddAgent: IntentRule<"welcome/add-agent"> = (_raw, state, { command }) => {
  if (state.view !== "welcome") return reject("welcome/add-agent outside the welcome view");
  return { accepted: true, intent: { command } };
};

export const welcomeRemoveChoice: IntentRule<"welcome/remove-confirm" | "welcome/remove-cancel"> = (raw, state, { command }) => {
  if (typeof raw.agentName !== "string" || raw.agentName.length === 0) {
    return reject("invalid agent name");
  }
  // The intent may act only on the host-owned pending removal.
  if (state.pendingRemoveAgent === undefined || raw.agentName !== state.pendingRemoveAgent) {
    return reject("no pending removal confirmation for this agent");
  }
  return { accepted: true, intent: { command, agentName: raw.agentName } };
};
