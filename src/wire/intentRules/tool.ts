// Tool-row intent rules.
// The view, the shown chat and the allowed keys are checked before a rule runs (../panelIntents.ts).

import { MAX_TOOL_CALL_ID_LENGTH } from "../../domain/acpProjection.js";
import { MAX_ID_LENGTH } from "./limits.js";
import { boundedString } from "../../protocol/intentVerdict.js";
import { accept, reject, type IntentRule } from "./shared.js";

export const toolOpenLocation: IntentRule<"tool/open-location"> = (raw, state, { chatId }) => {
  // Retained read-only open over child-view items too.
  // Two host-resolved paths (both read-only opens): a permission card
  // (interactionId + index; pending or settled) or a stored tool row
  // (toolCallId + locationIndex). The webview sends ONLY bounded ids —
  // never a path.
  if (typeof raw.toolCallId === "string") {
    const toolCallId = boundedString(raw, "toolCallId", MAX_TOOL_CALL_ID_LENGTH, "invalid toolCallId");
    if (typeof toolCallId !== "string") return toolCallId;
    const item = (state.toolItems ?? []).find((t) => t.toolCallId === toolCallId);
    if (!item) return reject("no stored tool item for this toolCallId");
    if (typeof raw.locationIndex !== "number" || !Number.isInteger(raw.locationIndex) || raw.locationIndex < 0) {
      return reject("invalid location index");
    }
    if (raw.locationIndex >= item.locations.length) {
      return reject("location index is out of range for this tool item");
    }
    return accept({ chatId, toolCallId, locationIndex: raw.locationIndex });
  }
  const interactionId = boundedString(raw, "interactionId", MAX_ID_LENGTH, "invalid interactionId");
  if (typeof interactionId !== "string") return interactionId;
  const pending = state.pendingInteractions.find((c) => c.interactionId === interactionId);
  if (pending !== undefined && pending.kind !== "permission") {
    return reject("no pending permission request for this interaction");
  }
  // Settled permission cards keep their location buttons; their gate is scoped
  // to the displayed chat/child by the host-state projection.
  const locationCount = pending !== undefined
    ? (pending.locationCount ?? 0)
    : (state.settledPermissions ?? []).find((c) => c.interactionId === interactionId)?.locationCount;
  if (locationCount === undefined) return reject("no pending permission request for this interaction");
  if (typeof raw.index !== "number" || !Number.isInteger(raw.index) || raw.index < 0) {
    return reject("invalid location index");
  }
  if (raw.index >= locationCount) {
    return reject("location index is out of range for this card");
  }
  return accept({ chatId, interactionId, index: raw.index });
};

export const toolReviewDiff: IntentRule<"tool/review-diff"> = (raw, state, { chatId }) => {
  // The intent names a stored diff by bounded ids; the
  // host resolves the captured text and opens the native read-only diff.
  const toolCallId = boundedString(raw, "toolCallId", MAX_TOOL_CALL_ID_LENGTH, "invalid toolCallId");
  if (typeof toolCallId !== "string") return toolCallId;
  const item = (state.toolItems ?? []).find((t) => t.toolCallId === toolCallId);
  if (!item) return reject("no stored tool item for this toolCallId");
  if (typeof raw.diffIndex !== "number" || !Number.isInteger(raw.diffIndex) || raw.diffIndex < 0) {
    return reject("invalid diff index");
  }
  if (raw.diffIndex >= item.diffs.length) return reject("diff index is out of range for this tool item");
  if (!item.diffs[raw.diffIndex]!.available) {
    return reject("diff is unavailable (content missing or truncated)");
  }
  return accept({ chatId, toolCallId, diffIndex: raw.diffIndex });
};

export const toolCopyRaw: IntentRule<"tool/copy-raw"> = (raw, state, { chatId }) => {
  // Host-side clipboard — navigator.clipboard may be
  // unavailable in the webview; the text is resolved from host storage.
  const toolCallId = boundedString(raw, "toolCallId", MAX_TOOL_CALL_ID_LENGTH, "invalid toolCallId");
  if (typeof toolCallId !== "string") return toolCallId;
  const item = (state.toolItems ?? []).find((t) => t.toolCallId === toolCallId);
  if (!item) return reject("no stored tool item for this toolCallId");
  if (raw.field !== "input" && raw.field !== "output") return reject("invalid raw field");
  if (raw.field === "input" && !item.hasRawInput) return reject("this tool item has no raw input");
  if (raw.field === "output" && !item.hasRawOutput) return reject("this tool item has no raw output");
  return accept({ chatId, toolCallId, field: raw.field });
};

export const toolCancelItem: IntentRule<"tool/cancel-item"> = (raw, state, { chatId }) => {
  // v2: bounded row id only; the gate state says whether the row
  // currently offers Stop. The advertised marker is re-read at send time.
  const toolRowId = boundedString(raw, "toolRowId", MAX_ID_LENGTH, "invalid toolRowId");
  if (typeof toolRowId !== "string") return toolRowId;
  const item = (state.toolItems ?? []).find((t) => t.id === toolRowId);
  if (item === undefined) return reject("no stored tool item for this toolRowId");
  if (item.cancel !== true) return reject("this tool item is not cancellable");
  return accept({ chatId, toolRowId });
};
