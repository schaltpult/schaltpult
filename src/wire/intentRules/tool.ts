// Tool-row intent rules.
// Each rule runs after the validatePanelIntent preamble (shape, allow-list, child-target
// restriction, strict keys) and decides the per-command view and ownership policy.

import { inChatSurfaceView, owningChatId, reject, type IntentRule } from "./shared.js";

export const toolOpenLocation: IntentRule<"tool/open-location"> = (raw, state, { command }) => {
  // Retained read-only open over child-view items too.
  if (!inChatSurfaceView(state)) return reject("tool/open-location outside the chat view");
  const chatId = owningChatId(raw, state.chatId);
  if (typeof chatId !== "string") return chatId;
  // Two host-resolved paths (both read-only opens): a permission card
  // (interactionId + index; pending or settled) or a stored tool row
  // (toolCallId + locationIndex). The webview sends ONLY bounded ids —
  // never a path.
  if (typeof raw.toolCallId === "string") {
    if (raw.toolCallId.length === 0 || raw.toolCallId.length > 256) return reject("invalid toolCallId");
    const item = (state.toolItems ?? []).find((t) => t.toolCallId === raw.toolCallId);
    if (!item) return reject("no stored tool item for this toolCallId");
    if (typeof raw.locationIndex !== "number" || !Number.isInteger(raw.locationIndex) || raw.locationIndex < 0) {
      return reject("invalid location index");
    }
    if (raw.locationIndex >= item.locations.length) {
      return reject("location index is out of range for this tool item");
    }
    return { accepted: true, intent: { command, chatId, toolCallId: raw.toolCallId, locationIndex: raw.locationIndex } };
  }
  if (typeof raw.interactionId !== "string" || raw.interactionId.length === 0 || raw.interactionId.length > 256) {
    return reject("invalid interactionId");
  }
  const pending = state.pendingInteractions.find((c) => c.interactionId === raw.interactionId);
  if (pending !== undefined && pending.kind !== "permission") {
    return reject("no pending permission request for this interaction");
  }
  // Settled permission cards keep their location buttons; their gate is scoped
  // to the displayed chat/child by the host-state projection.
  const locationCount = pending !== undefined
    ? (pending.locationCount ?? 0)
    : (state.settledPermissions ?? []).find((c) => c.interactionId === raw.interactionId)?.locationCount;
  if (locationCount === undefined) return reject("no pending permission request for this interaction");
  if (typeof raw.index !== "number" || !Number.isInteger(raw.index) || raw.index < 0) {
    return reject("invalid location index");
  }
  if (raw.index >= locationCount) {
    return reject("location index is out of range for this card");
  }
  return { accepted: true, intent: { command, chatId, interactionId: raw.interactionId, index: raw.index } };
};

export const toolReviewDiff: IntentRule<"tool/review-diff"> = (raw, state, { command }) => {
  // The intent names a stored diff by bounded ids; the
  // host resolves the captured text and opens the native read-only diff.
  if (!inChatSurfaceView(state)) return reject("tool/review-diff outside the chat view");
  const chatId = owningChatId(raw, state.chatId);
  if (typeof chatId !== "string") return chatId;
  if (typeof raw.toolCallId !== "string" || raw.toolCallId.length === 0 || raw.toolCallId.length > 256) {
    return reject("invalid toolCallId");
  }
  const item = (state.toolItems ?? []).find((t) => t.toolCallId === raw.toolCallId);
  if (!item) return reject("no stored tool item for this toolCallId");
  if (typeof raw.diffIndex !== "number" || !Number.isInteger(raw.diffIndex) || raw.diffIndex < 0) {
    return reject("invalid diff index");
  }
  if (raw.diffIndex >= item.diffs.length) return reject("diff index is out of range for this tool item");
  if (!item.diffs[raw.diffIndex]!.available) {
    return reject("diff is unavailable (content missing or truncated)");
  }
  return { accepted: true, intent: { command, chatId, toolCallId: raw.toolCallId, diffIndex: raw.diffIndex } };
};

export const toolCopyRaw: IntentRule<"tool/copy-raw"> = (raw, state, { command }) => {
  // Host-side clipboard — navigator.clipboard may be
  // unavailable in the webview; the text is resolved from host storage.
  if (!inChatSurfaceView(state)) return reject("tool/copy-raw outside the chat view");
  const chatId = owningChatId(raw, state.chatId);
  if (typeof chatId !== "string") return chatId;
  if (typeof raw.toolCallId !== "string" || raw.toolCallId.length === 0 || raw.toolCallId.length > 256) {
    return reject("invalid toolCallId");
  }
  const item = (state.toolItems ?? []).find((t) => t.toolCallId === raw.toolCallId);
  if (!item) return reject("no stored tool item for this toolCallId");
  if (raw.field !== "input" && raw.field !== "output") return reject("invalid raw field");
  if (raw.field === "input" && !item.hasRawInput) return reject("this tool item has no raw input");
  if (raw.field === "output" && !item.hasRawOutput) return reject("this tool item has no raw output");
  return { accepted: true, intent: { command, chatId, toolCallId: raw.toolCallId, field: raw.field } };
};

export const toolCancelItem: IntentRule<"tool/cancel-item"> = (raw, state, { command }) => {
  // v2: bounded row id only; the gate state says whether the row
  // currently offers Stop. The advertised marker is re-read at send time.
  if (state.view !== "show-chat") return reject("tool/cancel-item outside the chat view");
  const chatId = owningChatId(raw, state.chatId);
  if (typeof chatId !== "string") return chatId;
  if (typeof raw.toolRowId !== "string" || raw.toolRowId.length === 0 || raw.toolRowId.length > 256) {
    return reject("invalid toolRowId");
  }
  const item = (state.toolItems ?? []).find((t) => t.id === raw.toolRowId);
  if (item === undefined) return reject("no stored tool item for this toolRowId");
  if (item.cancel !== true) return reject("this tool item is not cancellable");
  return { accepted: true, intent: { command, chatId, toolRowId: raw.toolRowId } };
};
