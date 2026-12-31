// Chat-surface intent rules: composer, attachments, turn control, auth, answers, session options.
// The view, the shown chat and the allowed keys are checked before a rule runs (../panelIntents.ts).

import { boundedBase64, boundedString, memberOf } from "../../protocol/intentVerdict.js";
import { categoryOf } from "../../presentation/sessionOptions.js";
import { LEGACY_MODE_OPTION_ID } from "../../domain/acpProjection.js";
import { isPlainObject } from "../../util/guards.js";
import {
  MAX_CONTENT_ARRAY_ITEMS,
  MAX_CONTENT_FIELDS,
  MAX_CONTENT_KEY_LENGTH,
  MAX_CONTENT_VALUE_LENGTH,
  MAX_FILE_NAME_LENGTH,
  MAX_FILE_WIRE_PATH,
  MAX_PROMPT_TEXT_LENGTH,
  MAX_URI_LENGTH,
} from "../../domain/wireLimits.js";
import { MAX_ATTACHMENTS_PER_CHAT, MAX_ATTACHMENT_BASE64_LENGTH } from "../../attachments/limits.js";
import { MAX_ATTACHMENT_ID_LENGTH, MAX_DRAFT_TEXT_LENGTH, MAX_ID_LENGTH, MAX_MIME_LENGTH, MAX_OPTION_VALUE_LENGTH, MAX_PROMPT_NAME_LENGTH } from "./limits.js";
import { parsePartialFormValues } from "../../application/partialForms.js";
import { accept, capturedTurnOf, reject, type IntentRule } from "./shared.js";
import type { PanelHostState } from "../intentValidator.js";
import { parseAutoApproveFields, parseDismissHealthFields, parseViewportFields } from "../intentFields.js";
import { isContinueScope } from "../../domain/continueWith.js";
import { MAX_NAME_LENGTH } from "../../domain/wireLimits.js";

/** The rejection reason shared by every prompt-text cap check. */
export const PROMPT_TOO_LONG_REASON = "prompt text exceeds the 100k cap";

/** Milliseconds since the epoch, within what a Date can hold. */
function isInstant(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 8.64e15;
}

export const chatSend: IntentRule<"chat/send"> = (raw, _state, { chatId }) => {
  if (raw.mode !== undefined && raw.mode !== "queue" && raw.mode !== "send-now") {
    return reject("invalid submission mode");
  }
  const mode = raw.mode as "queue" | "send-now" | undefined;
  // An absolute instant; whether it has passed is for the host's clock.
  if (raw.sendAt !== undefined && !isInstant(raw.sendAt)) return reject("invalid send time");
  // Attachments-only sends are legal — empty text is
  // rejected only when no attachment ids ride the intent.
  const hasAttachments = Array.isArray(raw.attachmentIds) && raw.attachmentIds.length > 0;
  if (typeof raw.text !== "string" || (raw.text.length === 0 && !hasAttachments)) {
    return reject("invalid prompt text");
  }
  if (raw.text.length > MAX_PROMPT_TEXT_LENGTH) return reject(PROMPT_TOO_LONG_REASON);
  // The send may carry the chat's opaque attachment ids —
  // bounded strings only; URIs resolve host-side at send time.
  let attachmentIds: string[] | undefined;
  if (raw.attachmentIds !== undefined) {
    if (!Array.isArray(raw.attachmentIds)) return reject("non-array attachmentIds");
    if (raw.attachmentIds.length > MAX_ATTACHMENTS_PER_CHAT) {
      return reject("attachmentIds exceeds the per-intent cap");
    }
    for (const id of raw.attachmentIds) {
      if (typeof id !== "string" || id.length === 0 || id.length > MAX_ATTACHMENT_ID_LENGTH) {
        return reject("invalid attachment id");
      }
    }
    attachmentIds = raw.attachmentIds as string[];
  }
  return accept({
    chatId,
    text: raw.text,
    ...(attachmentIds !== undefined ? { attachmentIds } : {}),
    ...(mode !== undefined ? { mode } : {}),
    ...(raw.sendAt !== undefined ? { sendAt: raw.sendAt as number } : {}),
  });
};

export const chatStop: IntentRule<"chat/stop"> = (_raw, state, { command, chatId }) => {
  if (!state.live) return reject(`${command} for a chat that is not live`);
  return accept({ chatId });
};

export const chatCancelTurn: IntentRule<"chat/cancel-turn"> = (raw, state, { command, chatId }) => {
  if (!state.live) return reject(`${command} for a chat that is not live`);
  // The turn the user saw; absent stays absent (the dispatching host checks it
  // again), but any present identity must be a positive integer.
  const parsed = capturedTurnOf(raw, { paired: false });
  if (!parsed.ok) {
    return reject(parsed.kind === "generation" ? "invalid captured generation" : parsed.kind === "turnToken" ? "invalid captured turn token" : "generation and turnToken must travel together");
  }
  return accept({ chatId, ...parsed.fields });
};

export const chatDismissHealth: IntentRule<"chat/dismiss-health"> = (raw, state, { command, chatId }) => {
  // Only the displayed root chat's bar or card may dismiss.
  if (!state.live) return reject(`${command} for a chat that is not live`);
  const parsed = parseDismissHealthFields(raw, {
    generation: "invalid captured generation",
    turnToken: "invalid captured turn token",
    pair: "generation and turnToken must travel together",
  });
  if (!parsed.ok) return reject(parsed.reason);
  return accept({ chatId, ...parsed.fields });
};

export const chatQueueUpdate: IntentRule<"chat/queue-update"> = (raw, _state, { command, chatId }) => {
  const id = boundedString(raw, "id", MAX_ATTACHMENT_ID_LENGTH, "invalid queued item id");
  if (typeof id !== "string") return id;
  const { text, sendAt } = raw;
  if (text !== undefined && (typeof text !== "string" || text.trim().length === 0 || text.length > MAX_PROMPT_TEXT_LENGTH)) return reject("invalid prompt text");
  if (sendAt !== undefined && !isInstant(sendAt)) return reject("invalid send time");
  if (text === undefined && sendAt === undefined) return reject(`${command} without a change`);
  return accept({ chatId, id, ...(text !== undefined ? { text } : {}), ...(sendAt !== undefined ? { sendAt } : {}) });
};

export const chatLimitContinue: IntentRule<"chat/limit-continue"> = (raw, _state, { chatId }) => {
  const { sendAt } = raw;
  if (sendAt !== undefined && !isInstant(sendAt)) return reject("invalid send time");
  return accept({ chatId, ...(sendAt !== undefined ? { sendAt } : {}) });
};

export const chatLimitAuto: IntentRule<"chat/limit-auto"> = (raw, _state, { chatId }) => {
  const { mode } = raw;
  if (mode !== "off" && mode !== "short" && mode !== "any") return reject("unknown mode");
  return accept({ chatId, mode });
};

/** Whether the id is queued is for the aggregate to say; only its shape is checked here. */
export const chatQueuedItem: IntentRule<"chat/queue-remove" | "chat/queue-send" | "chat/queue-show"> = (raw, _state, { chatId }) => {
  const id = boundedString(raw, "id", MAX_ATTACHMENT_ID_LENGTH, "invalid queued item id");
  if (typeof id !== "string") return id;
  return accept({ chatId, id });
};

export const chatQueueClear: IntentRule<"chat/queue-clear"> = (raw, _state, { chatId }) => {
  if (raw.includeNext !== undefined && raw.includeNext !== true) return reject("invalid includeNext");
  return accept({ chatId, ...(raw.includeNext === true ? { includeNext: true } : {}) });
};

export const chatListFiles: IntentRule<"chat/list-files"> = (raw, _state, { chatId }) => {
  // The host resolves and contains the path; only its shape is checked here.
  const path = boundedString(raw, "path", MAX_FILE_WIRE_PATH, "invalid path", { allowEmpty: true });
  if (typeof path !== "string") return path;
  return accept({ chatId, path });
};

export const chatSavedPromptSet: IntentRule<"chat/saved-prompt-set"> = (raw, _state, { chatId }) => {
  const name = boundedString(raw, "name", MAX_PROMPT_NAME_LENGTH, "invalid prompt name");
  if (typeof name !== "string") return name;
  if (typeof raw.text !== "string" || raw.text.length === 0) return reject("invalid prompt text");
  if (raw.text.length > MAX_PROMPT_TEXT_LENGTH) return reject(PROMPT_TOO_LONG_REASON);
  return accept({ chatId, name, text: raw.text });
};

export const chatSavedPromptRemove: IntentRule<"chat/saved-prompt-remove"> = (raw, _state, { chatId }) => {
  const name = boundedString(raw, "name", MAX_PROMPT_NAME_LENGTH, "invalid prompt name");
  if (typeof name !== "string") return name;
  return accept({ chatId, name });
};

export const chatCancelLoad: IntentRule<"chat/cancel-load"> = (_raw, state, { chatId }) => {
  // Overlay state is host-owned — a forged cancel cannot
  // clear it or tear down a chat the host is not loading.
  if (state.loadInProgressChatId === undefined || state.loadInProgressChatId !== chatId) {
    return reject("no load in progress for this chat");
  }
  return accept({ chatId });
};

export const chatReconnect: IntentRule<"chat/reconnect"> = (_raw, state, { chatId }) => {
  // Manual sign-in happens outside the host, so its card ends with a reconnect.
  const manualSignIn = state.authFlow?.chatId === chatId && state.authFlow.state === "manual-waiting";
  if (!state.crashed && !manualSignIn) return reject("chat/reconnect for a chat that has not crashed");
  return accept({ chatId });
};

export const chatFork: IntentRule<"chat/fork"> = (raw, _state, { chatId }) => {
  // A bounded row id only; the aggregate re-reads what the agent offers there.
  if (raw.rowId === undefined) return accept({ chatId });
  const rowId = boundedString(raw, "rowId", MAX_ID_LENGTH, "invalid rowId");
  if (typeof rowId !== "string") return rowId;
  return accept({ chatId, rowId });
};

export const chatContinueWith: IntentRule<"chat/continue-with"> = (raw, _state, { chatId }) => {
  const agent = boundedString(raw, "agent", MAX_NAME_LENGTH, "invalid agent");
  if (typeof agent !== "string") return agent;
  if (!isContinueScope(raw.scope)) return reject("invalid continue scope");
  return accept({ chatId, agent, scope: raw.scope });
};

export const chatRewind: IntentRule<"chat/rewind"> = (raw, _state, { chatId }) => {
  const rowId = boundedString(raw, "rowId", MAX_ID_LENGTH, "invalid rowId");
  if (typeof rowId !== "string") return rowId;
  return accept({ chatId, rowId });
};

export const chatCloseChoice: IntentRule<"chat/close-stop" | "chat/close-keep"> = (raw, state) => {
  if (typeof raw.chatId !== "string") return reject("non-string chatId");
  if (state.pendingCloseChatId === undefined || raw.chatId !== state.pendingCloseChatId) {
    return reject("no pending close confirmation for this chat");
  }
  return accept({ chatId: raw.chatId });
};

export const chatDraft: IntentRule<"chat/draft" | "chat/edit-message"> = (raw, _state, { chatId }) => {
  // Full draft text — any content incl. empty (empty
  // clears). Bounded so the host never stores unbounded strings;
  // the renderer truncates at the same cap before emitting.
  if (typeof raw.text !== "string") return reject("non-string text");
  if (raw.text.length > MAX_DRAFT_TEXT_LENGTH) return reject("draft text exceeds the 100k cap");
  return accept({ chatId, text: raw.text });
};

export const chatAttachPasteImage: IntentRule<"chat/attach-paste-image"> = (raw, _state, { chatId }) => {
  // Clipboard bytes ride as base64 (the postMessage bridge
  // JSON-serializes); shape-gated here, sniffed/capped host-side in
  // pasteImage — the declared mime is a hint only.
  const bytesBase64 = boundedBase64(raw, "bytesBase64", MAX_ATTACHMENT_BASE64_LENGTH, {
    missing: "missing image bytes",
    tooLong: "declared image size exceeds the 8 MB cap",
    malformed: "malformed base64 image bytes",
  });
  if (typeof bytesBase64 !== "string") return bytesBase64;
  let mime: string | undefined;
  if (raw.mime !== undefined) {
    const checked = boundedString(raw, "mime", MAX_MIME_LENGTH, "invalid declared mime");
    if (typeof checked !== "string") return checked;
    mime = checked;
  }
  let fileName: string | undefined;
  if (raw.fileName !== undefined) {
    const checked = boundedString(raw, "fileName", MAX_FILE_NAME_LENGTH, "invalid fileName");
    if (typeof checked !== "string") return checked;
    fileName = checked;
  }
  return accept({
    chatId,
    bytesBase64,
    ...(mime !== undefined ? { mime } : {}),
    ...(fileName !== undefined ? { fileName } : {}),
  });
};

export const chatAttachPasteUri: IntentRule<"chat/attach-paste-uri"> = (raw, _state, { chatId }) => {
  // A file-manager copy arrives as file:// URIs in
  // text/uri-list / text/plain — the webview cannot read host files, so
  // only the URI crosses; the host re-parses authoritatively with
  // Uri.parse (this prefix check is defense-in-depth only).
  if (typeof raw.uri !== "string" || raw.uri.length === 0) return reject("missing uri");
  if (raw.uri.length > MAX_URI_LENGTH) return reject("uri exceeds the 4096 cap");
  if (!raw.uri.startsWith("file://")) return reject("uri is not a file:// URI");
  let fileName: string | undefined;
  if (raw.fileName !== undefined) {
    const checked = boundedString(raw, "fileName", MAX_FILE_NAME_LENGTH, "invalid fileName");
    if (typeof checked !== "string") return checked;
    fileName = checked;
  }
  return accept({
    chatId,
    uri: raw.uri,
    ...(fileName !== undefined ? { fileName } : {}),
  });
};

export const chatAttachClientFile: IntentRule<"chat/attach-client-file"> = (raw, _state, { chatId }) => {
  // Locally-picked file bytes ride as base64. Length is
  // bounded BEFORE any decode; size/mime/kind are recomputed host-side in
  // clientFile — the declared fields are hints only.
  const bytesBase64 = boundedBase64(raw, "bytesBase64", MAX_ATTACHMENT_BASE64_LENGTH, {
    missing: "missing file bytes",
    tooLong: "declared file size exceeds the 8 MB cap",
    malformed: "malformed base64 file bytes",
  });
  if (typeof bytesBase64 !== "string") return bytesBase64;
  const name = boundedString(raw, "name", MAX_FILE_NAME_LENGTH, "invalid name");
  if (typeof name !== "string") return name;
  let mimeType: string | undefined;
  if (raw.mimeType !== undefined) {
    const checked = boundedString(raw, "mimeType", MAX_MIME_LENGTH, "invalid declared mime");
    if (typeof checked !== "string") return checked;
    mimeType = checked;
  }
  return accept({
    chatId,
    bytesBase64,
    name,
    ...(mimeType !== undefined ? { mimeType } : {}),
  });
};

export const chatAttachRemove: IntentRule<"chat/attach-remove"> = (raw, _state, { chatId }) => {
  const attachmentId = boundedString(raw, "attachmentId", MAX_ATTACHMENT_ID_LENGTH, "invalid attachmentId");
  if (typeof attachmentId !== "string") return attachmentId;
  return accept({ chatId, attachmentId });
};

export const chatAnchor: IntentRule<"chat/anchor"> = (raw, state) => {
  // The renderer reports the OUTGOING chat's scroll anchor
  // on switch-away — the owning chat has already changed by then, so
  // membership in openChatIds is the whole policy.
  // String-or-omitted only; unknown ids degrade to bottom in the
  // renderer (scroll-only effect, no state corruption).
  const chatId = memberOf(raw, "chatId", state.openChatIds, "chatId is not an open chat");
  if (typeof chatId !== "string") return chatId;
  // Bounded — item ids are host-generated (`${prefix}-${n}`), so
  // a small cap rejects forged payloads outright.
  const parsed = parseViewportFields(raw, {
    anchorItemId: "invalid anchorItemId",
    pinned: "non-boolean pinned",
  });
  if (!parsed.ok) return reject(parsed.reason);
  return accept({ chatId, ...parsed.fields });
};

export const chatAuthPick: IntentRule<"chat/auth-pick"> = (raw, state, { chatId }) => {
  // The methodId is validated against the host's captured
  // authMethods before the controller may act on it.
  const flow = state.authFlow;
  if (!flow || flow.chatId !== chatId) return reject("no auth flow for this chat");
  // A failed agent method keeps its agent ids selectable (the card
  // offers Retry sign-in); terminal ids never appear in methodIds.
  if (flow.state !== "waiting-pick" && flow.state !== "setup-failed" && flow.state !== "auth-failed") {
    return reject("auth method pick while not waiting for a pick");
  }
  if (typeof raw.methodId !== "string" || !flow.methodIds.includes(raw.methodId)) {
    return reject("methodId is not an advertised auth method");
  }
  return accept({ chatId, methodId: raw.methodId });
};

export const chatAuthReturn: IntentRule<"chat/auth-return"> = (_raw, state, { chatId }) => {
  const flow = state.authFlow;
  if (!flow || flow.chatId !== chatId) return reject("no auth flow for this chat");
  return accept({ chatId });
};

export const chatAuthCancel: IntentRule<"chat/auth-cancel"> = (_raw, state, { chatId }) => {
  const flow = state.authFlow;
  if (!flow || flow.chatId !== chatId) return reject("no auth flow for this chat");
  return accept({ chatId });
};

export const chatPermissionAnswer: IntentRule<"chat/permission-answer"> = (raw, state, { chatId, ownsAnswerCard }) => {
  // Ids are bounded and validated against the host-captured
  // pending card (auth-pick precedent) — a forged optionId never
  // reaches the tracker.
  const interactionId = boundedString(raw, "interactionId", MAX_ID_LENGTH, "invalid interactionId");
  if (typeof interactionId !== "string") return interactionId;
  const optionId = boundedString(raw, "optionId", MAX_ID_LENGTH, "invalid optionId");
  if (typeof optionId !== "string") return optionId;
  const card = state.pendingInteractions.find((c) => c.interactionId === interactionId);
  if (!card || card.kind !== "permission") {
    return reject("no pending permission request for this interaction");
  }
  if (!ownsAnswerCard(card)) return reject("child-targeted answer does not own this interaction");
  if (!card.options.includes(optionId)) {
    return reject("optionId is not an advertised permission option");
  }
  if (raw.remember !== undefined && raw.remember !== true) return reject("invalid remember");
  return accept({ chatId, interactionId, optionId, ...(raw.remember === true ? { remember: true } : {}) });
};

export const chatElicitationAnswer: IntentRule<"chat/elicitation-answer"> = (raw, state, { chatId, ownsAnswerCard }) => {
  const interactionId = boundedString(raw, "interactionId", MAX_ID_LENGTH, "invalid interactionId");
  if (typeof interactionId !== "string") return interactionId;
  const card = state.pendingInteractions.find((c) => c.interactionId === interactionId);
  if (!card || card.kind !== "elicitation") {
    return reject("no pending elicitation for this interaction");
  }
  if (!ownsAnswerCard(card)) return reject("child-targeted answer does not own this interaction");
  if (raw.action !== "accept" && raw.action !== "decline" && raw.action !== "cancel") {
    return reject("invalid elicitation action");
  }
  if (card.mode === "url" && raw.action === "accept") return reject("URL acceptance requires chat/url-open");
  if (card.mode !== "form" && card.mode !== "url" && raw.action !== "cancel") return reject("unsupported mode is cancel-only");
  let content: Record<string, unknown> | undefined;
  if (raw.content !== undefined) {
    // Bounds: content only on accept; bounded keys and values.
    if (raw.action !== "accept") return reject("content is only allowed on accept");
    if (!isPlainObject(raw.content)) return reject("malformed content");
    const entries = Object.entries(raw.content);
    if (entries.length > MAX_CONTENT_FIELDS) return reject("content exceeds the 64-field cap");
    for (const [key, value] of entries) {
      if (key.length > MAX_CONTENT_KEY_LENGTH) return reject("content key exceeds the 256 cap");
      if (typeof value === "string") {
        if (value.length > MAX_CONTENT_VALUE_LENGTH) return reject("content value exceeds the 20k cap");
      } else if (
        !(typeof value === "number" || typeof value === "boolean" ||
          (Array.isArray(value) && value.length <= MAX_CONTENT_ARRAY_ITEMS && value.every((v) => typeof v === "string")))
      ) {
        return reject("malformed content value");
      }
    }
    content = raw.content;
  }
  return accept({
    chatId,
    interactionId,
    action: raw.action,
    ...(content !== undefined ? { content } : {}),
  });
};

export const chatPartialForm: IntentRule<"chat/partial-form"> = (raw, state, { chatId, ownsAnswerCard }) => {
  // The card must still be a pending form in the displayed scope; values are
  // the shared bounded parser's copy and live only in this host's view context.
  const interactionId = boundedString(raw, "interactionId", MAX_ID_LENGTH, "invalid interactionId");
  if (typeof interactionId !== "string") return interactionId;
  const card = state.pendingInteractions.find((c) => c.interactionId === interactionId);
  if (!card || card.kind !== "elicitation" || card.mode !== "form") {
    return reject("no pending form request for this interaction");
  }
  if (!ownsAnswerCard(card)) return reject("child-targeted answer does not own this interaction");
  const parsed = parsePartialFormValues(raw.values);
  if (!parsed.ok) return reject(parsed.reason);
  return accept({
    chatId,
    interactionId,
    values: parsed.values,
    ...(card.childId !== undefined ? { childId: card.childId } : {}),
  });
};

export const chatAutoApproveToggle: IntentRule<"chat/auto-approve-toggle"> = (raw, state) => {
  // Chat-lifetime toggle — membership in the host-owned
  // openChatIds is the whole policy; the state is
  // host-owned and never persisted, so nothing else is validated.
  const chatId = memberOf(raw, "chatId", state.openChatIds, "chatId is not an open chat");
  if (typeof chatId !== "string") return chatId;
  const parsed = parseAutoApproveFields(raw, { enabled: "non-boolean enabled" });
  if (!parsed.ok) return reject(parsed.reason);
  return accept({ chatId, ...parsed.fields });
};

export const chatUrlOpen: IntentRule<"chat/url-open"> = (raw, state, { chatId, childTarget, ownsAnswerCard }) => {
  // Only a pending url-mode card may trigger the
  // opener; the HOST re-parses the URL and gates http/https before
  // env.openExternal — the webview never sends a URL.
  if (raw.childId !== undefined && childTarget === undefined) return reject("invalid childId");
  const interactionId = boundedString(raw, "interactionId", MAX_ID_LENGTH, "invalid interactionId");
  if (typeof interactionId !== "string") return interactionId;
  const card = state.pendingInteractions.find(
    (c) => c.interactionId === interactionId && c.kind === "elicitation" && c.mode === "url",
  );
  if (!card) {
    return reject("no pending URL elicitation for this interaction");
  }
  if (!ownsAnswerCard(card)) return reject("child-targeted answer does not own this interaction");
  return accept({
    chatId,
    interactionId,
    ...(childTarget !== undefined ? { childId: childTarget.childId } : {}),
  });
};

/** Resolve one configId/value against the host-captured option state. The
 * caller decides the bounds policy (favorites require a non-empty value) and
 * whether only a Model option is eligible. */
function advertisedOptionValue(
  raw: Record<string, unknown>,
  state: PanelHostState,
  options: { allowEmptyValue: boolean; modelOnly: boolean },
): { ok: true; configId: string; value: string } | { ok: false; reason: string } {
  const configId = boundedString(raw, "configId", MAX_ID_LENGTH, "invalid configId");
  if (typeof configId !== "string") return { ok: false, reason: configId.reason };
  // An empty value is fine on select when the agent offers it; the check below decides.
  const value = boundedString(raw, "value", MAX_OPTION_VALUE_LENGTH, "invalid option value", { allowEmpty: options.allowEmptyValue });
  if (typeof value !== "string") return { ok: false, reason: value.reason };
  const source = state.sessionOptions ?? null;
  if (source === null || source.source === "none") return { ok: false, reason: "no session options for this chat" };
  if (source.source === "configOptions") {
    const option = source.options.find((o) => o.id === configId);
    if (option === undefined) return { ok: false, reason: "configId is not a known session option" };
    // Favorites are a model feature — a non-Model config id would
    // persist under schaltpult.modelFavorites with no surface able to render it.
    if (options.modelOnly && (categoryOf(option.category) !== "Model" || option.type === "boolean")) {
      return { ok: false, reason: "favorites are only supported for model options" };
    }
    if (!option.values.some((v) => v.value === value)) return { ok: false, reason: "value is not an advertised option value" };
    return { ok: true, configId, value };
  }
  if (options.modelOnly) return { ok: false, reason: "legacy modes have no favorite-able model picker" };
  if (configId !== LEGACY_MODE_OPTION_ID) return { ok: false, reason: "legacy modes expose a single mode picker" };
  if (!source.available.some((m) => m.id === value)) return { ok: false, reason: "modeId is not an advertised mode" };
  return { ok: true, configId, value };
}

export const chatOptionSelect: IntentRule<"chat/option-select"> = (raw, state, { chatId }) => {
  // ConfigId/value validated against the host-captured option
  // state (auth-pick precedent) — a forged pick never reaches the wire.
  const resolved = advertisedOptionValue(raw, state, { allowEmptyValue: true, modelOnly: false });
  if (!resolved.ok) return reject(resolved.reason);
  return accept({ chatId, configId: resolved.configId, value: resolved.value });
};

export const chatOptionFavorite: IntentRule<"chat/option-favorite"> = (raw, state, { chatId }) => {
  // Same advertised-value gate as option-select, plus an
  // explicit boolean state — a forged config/value never reaches the store.
  const resolved = advertisedOptionValue(raw, state, { allowEmptyValue: false, modelOnly: true });
  if (!resolved.ok) return reject(resolved.reason);
  if (typeof raw.favorite !== "boolean") return reject("non-boolean favorite");
  return accept({ chatId, configId: resolved.configId, value: resolved.value, favorite: raw.favorite });
};

export const chatPopupState: IntentRule<"chat/popup-state"> = (raw, _state, { chatId }) => {
  // View-only signal (panel/popup open state) consumed by the
  // Escape-routing context key — nothing else may act on it.
  if (typeof raw.open !== "boolean") return reject("non-boolean open");
  return accept({ chatId, open: raw.open });
};

