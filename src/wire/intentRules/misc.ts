// Small families: consent, ui, child, webview, message and directed intents.
// The view, the shown chat and the allowed keys are checked before a rule runs (../panelIntents.ts).

import { boundedString } from "../../protocol/intentVerdict.js";
import { MAX_CHILD_ID_LENGTH } from "../../subagents/restrictedActions.js";
import { MAX_TOOL_CALL_ID_LENGTH } from "../../domain/acpProjection.js";
import { parseMessageAction, parseMessageDismiss } from "../../messages/messageIntents.js";
import { displayModeCycleOf } from "../visibilityMode.js";
import { COMPOSER_MIN_PX, COMPOSER_MAX_PX } from "./limits.js";
import { accept, reject, type IntentRule } from "./shared.js";

export const uiComposerHeight: IntentRule<"ui/composer-height"> = (raw) => {
  // The composer only exists in show-chat; the height is
  // display-only state, clamped host-side so a forged px can never leave
  // [90,400]; non-numbers/NaN/Infinity are rejected outright.
  if (typeof raw.px !== "number" || !Number.isFinite(raw.px)) return reject("invalid composer height");
  return accept({ px: Math.min(COMPOSER_MAX_PX, Math.max(COMPOSER_MIN_PX, raw.px)) });
};

export const uiDisplayMode: IntentRule<"ui/display-mode"> = (raw) => {
  // Both banner mounts (root and the restricted child strip) carry the
  // toggle pair. The choice is global: there is no chatId to own.
  const cycle = displayModeCycleOf(raw);
  if (cycle === undefined) return reject("invalid display mode");
  return accept({ ...cycle });
};

export const childCancelWork: IntentRule<"child/cancel-work"> = (_raw, state, { chatId, childTarget }) => {
  // Child-permitted cancel; ownership is the OWNING ROOT
  // chat — the host-side authorization re-check itself is
  // authorizeChildCancel (hiding buttons is not authorization).
  if (childTarget === undefined) return reject("child/cancel-work requires a childId");
  // Announced-child membership — a forged or
  // foreign childId dies here, before the dispatch ever runs.
  if (!(state.childIdsByChat?.[chatId] ?? []).includes(childTarget.childId)) {
    return reject("unknown child for this chat");
  }
  return accept({ chatId, childId: childTarget.childId });
};

export const childSelect: IntentRule<"child/select"> = (raw, _state, { chatId }) => {
  // Local breadcrumb navigation from the child view —
  // selection ONLY (zero RPCs); membership is revalidated host-side.
  if (raw.childId === undefined) return accept({ chatId });
  const childId = boundedString(raw, "childId", MAX_CHILD_ID_LENGTH, "invalid childId");
  if (typeof childId !== "string") return childId;
  return accept({ chatId, childId });
};

export const messageDismiss: IntentRule<"message/dismiss"> = (raw) => {
  // Any view may dismiss: messages exist on the welcome view too. The host
  // looks the key up in its own center, so a forged key changes nothing.
  const parsed = parseMessageDismiss(raw);
  return parsed.ok ? accept({ ...parsed.fields }) : reject(parsed.reason);
};

export const messageAction: IntentRule<"message/action"> = (raw) => {
  const parsed = parseMessageAction(raw);
  return parsed.ok ? accept({ ...parsed.fields }) : reject(parsed.reason);
};

export const directedOpen: IntentRule<"directed/open"> = (raw, _state, { chatId }) => {
  // Counterpart navigation — selection ONLY (zero RPCs).
  // Same gate shape as child/select: chat-surface view + a bounded
  // string id; the host re-resolves the target at dispatch.
  const messageId = boundedString(raw, "messageId", MAX_TOOL_CALL_ID_LENGTH, "invalid messageId");
  if (typeof messageId !== "string") return messageId;
  return accept({ chatId, messageId });
};
