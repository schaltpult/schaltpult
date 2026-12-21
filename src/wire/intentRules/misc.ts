// Small families: consent, ui, child, webview, message and directed intents.
// Each rule runs after the validatePanelIntent preamble (shape, allow-list, child-target
// restriction, strict keys) and decides the per-command view and ownership policy.

import { MAX_CHILD_ID_LENGTH } from "../../subagents/restrictedActions.js";
import { parseMessageAction, parseMessageDismiss } from "../../messages/messageIntents.js";
import { displayModeCycleOf } from "../visibilityMode.js";
import { COMPOSER_MIN_PX, COMPOSER_MAX_PX } from "./limits.js";
import { inChatSurfaceView, owningChatId, reject, type IntentRule } from "./shared.js";

export const consentAnswer: IntentRule<"consent/accept" | "consent/decline"> = (raw, state, { command }) => {
  if (state.view !== "consent") return reject(`${command} outside the consent view`);
  const chatId = owningChatId(raw, state.chatId);
  return typeof chatId === "string"
    ? { accepted: true, intent: { command, chatId } }
    : chatId;
};

export const uiComposerHeight: IntentRule<"ui/composer-height"> = (raw, state, { command }) => {
  // The composer only exists in show-chat; the height is
  // display-only state, clamped host-side so a forged px can never leave
  // [90,400]; non-numbers/NaN/Infinity are rejected outright.
  if (state.view !== "show-chat") return reject("ui/composer-height outside the chat view");
  if (typeof raw.px !== "number" || !Number.isFinite(raw.px)) return reject("invalid composer height");
  return {
    accepted: true,
    intent: { command, px: Math.min(COMPOSER_MAX_PX, Math.max(COMPOSER_MIN_PX, raw.px)) },
  };
};

export const uiDisplayMode: IntentRule<"ui/display-mode"> = (raw, state, { command }) => {
  // Both banner mounts (root and the restricted child strip) carry the
  // toggle pair. The choice is global: there is no chatId to own.
  if (!inChatSurfaceView(state)) return reject("ui/display-mode outside the chat view");
  const cycle = displayModeCycleOf(raw);
  if (cycle === undefined) return reject("invalid display mode");
  return { accepted: true, intent: { command, ...cycle } };
};

export const childCancelWork: IntentRule<"child/cancel-work"> = (raw, state, { command, childTarget }) => {
  // Child-permitted cancel; ownership is the OWNING ROOT
  // chat — the host-side authorization re-check itself is
  // authorizeChildCancel (hiding buttons is not authorization).
  if (!inChatSurfaceView(state)) return reject("child/cancel-work outside the chat view");
  const chatId = owningChatId(raw, state.chatId);
  if (typeof chatId !== "string") return chatId;
  if (childTarget === undefined) return reject("child/cancel-work requires a childId");
  // Announced-child membership — a forged or
  // foreign childId dies here, before the dispatch ever runs.
  if (!(state.childIdsByChat?.[chatId] ?? []).includes(childTarget.childId)) {
    return reject("unknown child for this chat");
  }
  return { accepted: true, intent: { command, chatId, childId: childTarget.childId } };
};

export const childSelect: IntentRule<"child/select"> = (raw, state, { command }) => {
  // Local breadcrumb navigation from the child view —
  // selection ONLY (zero RPCs); membership is revalidated host-side.
  if (!inChatSurfaceView(state)) return reject("child/select outside the chat surface");
  const chatId = owningChatId(raw, state.chatId);
  if (typeof chatId !== "string") return chatId;
  if (
    raw.childId !== undefined &&
    (typeof raw.childId !== "string" || raw.childId.length === 0 || raw.childId.length > MAX_CHILD_ID_LENGTH)
  ) {
    return reject("invalid childId");
  }
  return {
    accepted: true,
    intent: { command, chatId, ...(raw.childId !== undefined ? { childId: raw.childId } : {}) },
  };
};

export const webviewReady: IntentRule<"webview/ready"> = (_raw, _state, { command }) => {
  return { accepted: true, intent: { command } };
};

export const messageDismiss: IntentRule<"message/dismiss"> = (raw, _state, { command }) => {
  // Any view may dismiss: messages exist on the welcome view too. The host
  // looks the key up in its own center, so a forged key changes nothing.
  const parsed = parseMessageDismiss(raw);
  return parsed.ok ? { accepted: true, intent: { command, ...parsed.fields } } : reject(parsed.reason);
};

export const messageAction: IntentRule<"message/action"> = (raw, _state, { command }) => {
  const parsed = parseMessageAction(raw);
  return parsed.ok ? { accepted: true, intent: { command, ...parsed.fields } } : reject(parsed.reason);
};

export const directedOpen: IntentRule<"directed/open"> = (raw, state, { command }) => {
  // Counterpart navigation — selection ONLY (zero RPCs).
  // Same gate shape as child/select: chat-surface view + a bounded
  // string id; the host re-resolves the target at dispatch.
  if (!inChatSurfaceView(state)) return reject("directed/open outside the chat surface");
  const chatId = owningChatId(raw, state.chatId);
  if (typeof chatId !== "string") return chatId;
  if (
    typeof raw.messageId !== "string" || raw.messageId.length === 0 ||
    raw.messageId.length > MAX_CHILD_ID_LENGTH
  ) {
    return reject("invalid messageId");
  }
  return { accepted: true, intent: { command, chatId, messageId: raw.messageId } };
};
