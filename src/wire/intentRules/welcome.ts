// Welcome-view and launcher intent rules.
// The view, the shown chat and the allowed keys are checked before a rule runs (../panelIntents.ts).

import { boundedString } from "../../protocol/intentVerdict.js";
import { MAX_CWD_DIR_LENGTH, MAX_START_ID_LENGTH } from "../../domain/wireLimits.js";
import { accept, chatRefusal, reject, type IntentRule } from "./shared.js";

export const welcomeClick: IntentRule<"welcome/click"> = (raw, state) => {
  if (state.view !== "welcome" && state.view !== "show-chat") {
    return reject("welcome/click outside a startable view");
  }
  // Over a shown chat the owning chatId is required, so a forged click
  // cannot start a new chat over a running one.
  if (state.view === "show-chat") {
    const refusal = chatRefusal(raw, state.chatId);
    if (refusal !== undefined) return reject(refusal);
  }
  if (typeof raw.name !== "string" || raw.name.length === 0) return reject("invalid agent name");
  // The unified launcher shows the working directory
  // before starting — an optional path string (bounded, path-shaped).
  let cwdDir: string | undefined;
  if (raw.cwdDir !== undefined) {
    const checked = boundedString(raw, "cwdDir", MAX_CWD_DIR_LENGTH, "invalid cwdDir");
    if (typeof checked !== "string") return checked;
    cwdDir = checked;
  }
  // Opaque client correlation id: bounded, never an authority.
  let startId: string | undefined;
  if (raw.startId !== undefined) {
    const checked = boundedString(raw, "startId", MAX_START_ID_LENGTH, "invalid startId");
    if (typeof checked !== "string") return checked;
    startId = checked;
  }
  return accept({
    name: raw.name,
    ...(cwdDir !== undefined ? { cwdDir } : {}),
    ...(startId !== undefined ? { startId } : {}),
  });
};

export const welcomeChangeFolder: IntentRule<"welcome/change-folder"> = (_raw, state) => {
  // Only the launcher's own directory row may re-pick.
  if (state.launcher === undefined) return reject("no launcher open");
  return accept({});
};

export const welcomeLauncherCancel: IntentRule<"welcome/launcher-cancel"> = (_raw, state) => {
  // Cancel returns to the previous displayed conversation.
  if (state.launcher?.returnChatId == null) return reject("no conversation to return to");
  return accept({});
};

export const welcomeRemoveChoice: IntentRule<"welcome/remove-confirm" | "welcome/remove-cancel"> = (raw, state) => {
  if (typeof raw.agentName !== "string" || raw.agentName.length === 0) {
    return reject("invalid agent name");
  }
  // The intent may act only on the host-owned pending removal.
  if (state.pendingRemoveAgent === undefined || raw.agentName !== state.pendingRemoveAgent) {
    return reject("no pending removal confirmation for this agent");
  }
  return accept({ agentName: raw.agentName });
};
