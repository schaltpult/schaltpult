// Chat-surface intent rules: composer, attachments, turn control, auth, answers, session options.
// Each rule runs after the validatePanelIntent preamble (shape, allow-list, child-target
// restriction, strict keys) and decides the per-command view and ownership policy.

import { memberOf } from "../../protocol/intentVerdict.js";
import { categoryOf } from "../../presentation/sessionOptions.js";
import { LEGACY_MODE_OPTION_ID } from "../../domain/acpProjection.js";
import { isPlainObject } from "../../util/guards.js";
import { MAX_ATTACHMENTS_PER_INTENT, MAX_ATTACHMENT_ID_LENGTH, MAX_PASTE_BASE64_LENGTH, MAX_CLIENT_FILE_BASE64_LENGTH } from "./limits.js";
import { inChatSurfaceView, answerViewGate, owningChatId, reject, type IntentRule } from "./shared.js";

/** Milliseconds since the epoch, within what a Date can hold. */
function isInstant(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 8.64e15;
}

export const chatSend: IntentRule<"chat/send"> = (raw, state, { command }) => {
  if (state.view !== "show-chat") return reject("chat/send outside the chat view");
  const chatId = owningChatId(raw, state.chatId);
  if (typeof chatId !== "string") return chatId;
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
  if (raw.text.length > 100_000) return reject("prompt text exceeds the 100k cap");
  // The send may carry the chat's opaque attachment ids —
  // bounded strings only; URIs resolve host-side at send time.
  let attachmentIds: string[] | undefined;
  if (raw.attachmentIds !== undefined) {
    if (!Array.isArray(raw.attachmentIds)) return reject("non-array attachmentIds");
    if (raw.attachmentIds.length > MAX_ATTACHMENTS_PER_INTENT) {
      return reject("attachmentIds exceeds the per-intent cap");
    }
    for (const id of raw.attachmentIds) {
      if (typeof id !== "string" || id.length === 0 || id.length > MAX_ATTACHMENT_ID_LENGTH) {
        return reject("invalid attachment id");
      }
    }
    attachmentIds = raw.attachmentIds as string[];
  }
  return {
    accepted: true,
    intent: {
      command,
      chatId,
      text: raw.text,
      ...(attachmentIds !== undefined ? { attachmentIds } : {}),
      ...(mode !== undefined ? { mode } : {}),
      ...(raw.sendAt !== undefined ? { sendAt: raw.sendAt as number } : {}),
    },
  };
};

export const chatCancelTurnOrStop: IntentRule<"chat/cancel-turn" | "chat/stop"> = (raw, state, { command }) => {
  if (state.view !== "show-chat") return reject(`${command} outside the chat view`);
  const chatId = owningChatId(raw, state.chatId);
  if (typeof chatId !== "string") return chatId;
  if (!state.live) return reject(`${command} for a chat that is not live`);
  // Typed optional captured identity — absent stays absent
  // (never a fabricated target); the dispatching host revalidates it.
  const generation = raw.generation;
  const turnToken = raw.turnToken;
  if (generation !== undefined && typeof generation !== "number") return reject("invalid captured generation");
  if (turnToken !== undefined && (typeof turnToken !== "number" || !Number.isInteger(turnToken) || turnToken < 1)) return reject("invalid captured turn token");
  return {
    accepted: true,
    intent: { command, chatId, ...(typeof generation === "number" ? { generation } : {}), ...(typeof turnToken === "number" ? { turnToken } : {}) },
  };
};

export const chatDismissHealth: IntentRule<"chat/dismiss-health"> = (raw, state, { command }) => {
  // Only the displayed root chat's bar or card may dismiss.
  if (state.view !== "show-chat") return reject(`${command} outside the chat view`);
  const chatId = owningChatId(raw, state.chatId);
  if (typeof chatId !== "string") return chatId;
  if (!state.live) return reject(`${command} for a chat that is not live`);
  const generation = raw.generation;
  const turnToken = raw.turnToken;
  if (generation !== undefined && (typeof generation !== "number" || !Number.isInteger(generation) || generation < 1)) {
    return reject("invalid captured generation");
  }
  if (turnToken !== undefined && (typeof turnToken !== "number" || !Number.isInteger(turnToken) || turnToken < 1)) {
    return reject("invalid captured turn token");
  }
  if ((generation === undefined) !== (turnToken === undefined)) {
    return reject("generation and turnToken must travel together");
  }
  return {
    accepted: true,
    intent: {
      command,
      chatId,
      ...(typeof generation === "number" ? { generation } : {}),
      ...(typeof turnToken === "number" ? { turnToken } : {}),
    },
  };
};

export const chatQueueUpdate: IntentRule<"chat/queue-update"> = (raw, state, { command }) => {
  if (state.view !== "show-chat") return reject(`${command} outside the chat view`);
  const chatId = owningChatId(raw, state.chatId);
  if (typeof chatId !== "string") return chatId;
  const { id, text, sendAt } = raw;
  if (typeof id !== "string" || id.length === 0 || id.length > MAX_ATTACHMENT_ID_LENGTH) return reject("invalid queued item id");
  if (text !== undefined && (typeof text !== "string" || text.trim().length === 0 || text.length > 100_000)) return reject("invalid prompt text");
  if (sendAt !== undefined && !isInstant(sendAt)) return reject("invalid send time");
  if (text === undefined && sendAt === undefined) return reject(`${command} without a change`);
  return {
    accepted: true,
    intent: { command, chatId, id, ...(text !== undefined ? { text } : {}), ...(sendAt !== undefined ? { sendAt } : {}) },
  };
};

export const chatQueueEdit: IntentRule<"chat/queue-remove" | "chat/queue-send" | "chat/queue-clear" | "chat/queue-show" | "chat/queue-resume" | "chat/prompts" | "chat/saved-prompts"> = (raw, state, { command }) => {
  // The chat/send case shape — view gate,
  // owning chatId, bounded id. Queue membership is decided host-side by
  // the aggregate's removeQueued / queuedPromptText (a forged or foreign id
  // is refused, or answered absent for queue-show).
  if (state.view !== "show-chat") return reject(`${command} outside the chat view`);
  const chatId = owningChatId(raw, state.chatId);
  if (typeof chatId !== "string") return chatId;
  if (command === "chat/queue-remove" || command === "chat/queue-send" || command === "chat/queue-show") {
    if (typeof raw.id !== "string" || raw.id.length === 0 || raw.id.length > MAX_ATTACHMENT_ID_LENGTH) {
      return reject("invalid queued item id");
    }
    return { accepted: true, intent: { command, chatId, id: raw.id } };
  }
  if (command === "chat/queue-clear") {
    if (raw.includeNext !== undefined && raw.includeNext !== true) {
      return reject("invalid includeNext");
    }
    return {
      accepted: true,
      intent: { command, chatId, ...(raw.includeNext === true ? { includeNext: true as const } : {}) },
    };
  }
  return { accepted: true, intent: { command, chatId } };
};

export const chatListFiles: IntentRule<"chat/list-files"> = (raw, state, { command }) => {
  // The host resolves and contains the path; only its shape is checked here.
  if (state.view !== "show-chat") return reject(`${command} outside the chat view`);
  const chatId = owningChatId(raw, state.chatId);
  if (typeof chatId !== "string") return chatId;
  if (typeof raw.path !== "string" || raw.path.length > 1_024) return reject("invalid path");
  return { accepted: true, intent: { command, chatId, path: raw.path } };
};

const validPromptName = (name: unknown): name is string => typeof name === "string" && name.length > 0 && name.length <= 1_000;

export const chatSavedPromptSet: IntentRule<"chat/saved-prompt-set"> = (raw, state, { command }) => {
  if (state.view !== "show-chat") return reject(`${command} outside the chat view`);
  const chatId = owningChatId(raw, state.chatId);
  if (typeof chatId !== "string") return chatId;
  if (!validPromptName(raw.name)) return reject("invalid prompt name");
  if (typeof raw.text !== "string" || raw.text.length === 0) return reject("invalid prompt text");
  if (raw.text.length > 100_000) return reject("prompt text exceeds the 100k cap");
  return { accepted: true, intent: { command, chatId, name: raw.name, text: raw.text } };
};

export const chatSavedPromptRemove: IntentRule<"chat/saved-prompt-remove"> = (raw, state, { command }) => {
  if (state.view !== "show-chat") return reject(`${command} outside the chat view`);
  const chatId = owningChatId(raw, state.chatId);
  if (typeof chatId !== "string") return chatId;
  if (!validPromptName(raw.name)) return reject("invalid prompt name");
  return { accepted: true, intent: { command, chatId, name: raw.name } };
};

export const chatCancelLoad: IntentRule<"chat/cancel-load"> = (raw, state, { command }) => {
  // Overlay state is host-owned — a forged cancel cannot
  // clear it or tear down a chat the host is not loading.
  if (state.view !== "show-chat") return reject("chat/cancel-load outside the chat view");
  const chatId = owningChatId(raw, state.chatId);
  if (typeof chatId !== "string") return chatId;
  if (state.loadInProgressChatId === undefined || state.loadInProgressChatId !== chatId) {
    return reject("no load in progress for this chat");
  }
  return { accepted: true, intent: { command, chatId } };
};

export const chatReplacementDismiss: IntentRule<"chat/replacement-dismiss"> = (raw, state, { command }) => {
  if (state.view !== "select-agent") return reject("dismiss outside selection");
  const chatId = owningChatId(raw, state.chatId);
  return typeof chatId === "string" ? { accepted: true, intent: { command, chatId } } : chatId;
};

export const chatReconnect: IntentRule<"chat/reconnect"> = (raw, state, { command }) => {
  if (!inChatSurfaceView(state)) return reject("chat/reconnect outside the chat view");
  const chatId = owningChatId(raw, state.chatId);
  if (typeof chatId !== "string") return chatId;
  // Manual sign-in happens outside the host, so its card ends with a reconnect.
  const manualSignIn = state.authFlow?.chatId === chatId && state.authFlow.state === "manual-waiting";
  if (!state.crashed && !manualSignIn) return reject("chat/reconnect for a chat that has not crashed");
  return { accepted: true, intent: { command, chatId } };
};

export const chatFork: IntentRule<"chat/fork"> = (raw, state, { command }) => {
  // A bounded row id only; the aggregate re-reads what the agent offers there.
  if (state.view !== "show-chat") return reject("chat/fork outside the chat view");
  const chatId = owningChatId(raw, state.chatId);
  if (typeof chatId !== "string") return chatId;
  if (raw.rowId === undefined) return { accepted: true, intent: { command, chatId } };
  if (typeof raw.rowId !== "string" || raw.rowId.length === 0 || raw.rowId.length > 256) return reject("invalid rowId");
  return { accepted: true, intent: { command, chatId, rowId: raw.rowId } };
};

export const chatRewind: IntentRule<"chat/rewind"> = (raw, state, { command }) => {
  if (state.view !== "show-chat") return reject("chat/rewind outside the chat view");
  const chatId = owningChatId(raw, state.chatId);
  if (typeof chatId !== "string") return chatId;
  if (typeof raw.rowId !== "string" || raw.rowId.length === 0 || raw.rowId.length > 256) return reject("invalid rowId");
  return { accepted: true, intent: { command, chatId, rowId: raw.rowId } };
};

export const chatCloseChoice: IntentRule<"chat/close-stop" | "chat/close-keep"> = (raw, state, { command }) => {
  if (typeof raw.chatId !== "string") return reject("non-string chatId");
  if (state.pendingCloseChatId === undefined || raw.chatId !== state.pendingCloseChatId) {
    return reject("no pending close confirmation for this chat");
  }
  return { accepted: true, intent: { command, chatId: raw.chatId } };
};

export const chatDraft: IntentRule<"chat/draft" | "chat/edit-message"> = (raw, state, { command }) => {
  if (state.view !== "show-chat") return reject(`${command} outside the chat view`);
  const chatId = owningChatId(raw, state.chatId);
  if (typeof chatId !== "string") return chatId;
  // Full draft text — any content incl. empty (empty
  // clears). Bounded so the host never stores unbounded strings;
  // the renderer truncates at the same cap before emitting.
  if (typeof raw.text !== "string") return reject("non-string text");
  if (raw.text.length > 100_000) return reject("draft text exceeds the 100k cap");
  return { accepted: true, intent: { command, chatId, text: raw.text } };
};

export const chatAttach: IntentRule<"chat/attach" | "chat/save-markdown" | "chat/new-chat"> = (raw, state, { command }) => {
  // The ONLY input channel is the host-owned native
  // dialog — the intent carries chatId and nothing else (no
  // path can ever ride this payload).
  if (state.view !== "show-chat") return reject(`${command} outside the chat view`);
  const chatId = owningChatId(raw, state.chatId);
  return typeof chatId === "string" ? { accepted: true, intent: { command, chatId } } : chatId;
};

export const chatAttachPasteImage: IntentRule<"chat/attach-paste-image"> = (raw, state, { command }) => {
  // Clipboard bytes ride as base64 (the postMessage bridge
  // JSON-serializes); shape-gated here, sniffed/capped host-side in
  // pasteImage — the declared mime is a hint only.
  if (state.view !== "show-chat") return reject("chat/attach-paste-image outside the chat view");
  const chatId = owningChatId(raw, state.chatId);
  if (typeof chatId !== "string") return chatId;
  if (typeof raw.bytesBase64 !== "string" || raw.bytesBase64.length === 0) {
    return reject("missing image bytes");
  }
  if (raw.bytesBase64.length > MAX_PASTE_BASE64_LENGTH) {
    return reject("declared image size exceeds the 8 MB cap");
  }
  if (raw.bytesBase64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw.bytesBase64)) {
    return reject("malformed base64 image bytes");
  }
  if (raw.mime !== undefined && (typeof raw.mime !== "string" || raw.mime.length === 0 || raw.mime.length > 64)) {
    return reject("invalid declared mime");
  }
  if (
    raw.fileName !== undefined &&
    (typeof raw.fileName !== "string" || raw.fileName.length === 0 || raw.fileName.length > 256)
  ) {
    return reject("invalid fileName");
  }
  return {
    accepted: true,
    intent: {
      command,
      chatId,
      bytesBase64: raw.bytesBase64,
      ...(raw.mime !== undefined ? { mime: raw.mime } : {}),
      ...(raw.fileName !== undefined ? { fileName: raw.fileName } : {}),
    },
  };
};

export const chatAttachPasteUri: IntentRule<"chat/attach-paste-uri"> = (raw, state, { command }) => {
  // A file-manager copy arrives as file:// URIs in
  // text/uri-list / text/plain — the webview cannot read host files, so
  // only the URI crosses; the host re-parses authoritatively with
  // Uri.parse (this prefix check is defense-in-depth only).
  if (state.view !== "show-chat") return reject("chat/attach-paste-uri outside the chat view");
  const chatId = owningChatId(raw, state.chatId);
  if (typeof chatId !== "string") return chatId;
  if (typeof raw.uri !== "string" || raw.uri.length === 0) return reject("missing uri");
  if (raw.uri.length > 4_096) return reject("uri exceeds the 4096 cap");
  if (!raw.uri.startsWith("file://")) return reject("uri is not a file:// URI");
  if (
    raw.fileName !== undefined &&
    (typeof raw.fileName !== "string" || raw.fileName.length === 0 || raw.fileName.length > 256)
  ) {
    return reject("invalid fileName");
  }
  return {
    accepted: true,
    intent: {
      command,
      chatId,
      uri: raw.uri,
      ...(raw.fileName !== undefined ? { fileName: raw.fileName } : {}),
    },
  };
};

export const chatAttachClientFile: IntentRule<"chat/attach-client-file"> = (raw, state, { command }) => {
  // Locally-picked file bytes ride as base64. Length is
  // bounded BEFORE any decode; size/mime/kind are recomputed host-side in
  // clientFile — the declared fields are hints only.
  if (state.view !== "show-chat") return reject("chat/attach-client-file outside the chat view");
  const chatId = owningChatId(raw, state.chatId);
  if (typeof chatId !== "string") return chatId;
  if (typeof raw.bytesBase64 !== "string" || raw.bytesBase64.length === 0) {
    return reject("missing file bytes");
  }
  if (raw.bytesBase64.length > MAX_CLIENT_FILE_BASE64_LENGTH) {
    return reject("declared file size exceeds the 8 MB cap");
  }
  if (raw.bytesBase64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw.bytesBase64)) {
    return reject("malformed base64 file bytes");
  }
  if (typeof raw.name !== "string" || raw.name.length === 0 || raw.name.length > 256) {
    return reject("invalid name");
  }
  if (raw.mimeType !== undefined && (typeof raw.mimeType !== "string" || raw.mimeType.length === 0 || raw.mimeType.length > 64)) {
    return reject("invalid declared mime");
  }
  return {
    accepted: true,
    intent: {
      command,
      chatId,
      bytesBase64: raw.bytesBase64,
      name: raw.name,
      ...(raw.mimeType !== undefined ? { mimeType: raw.mimeType } : {}),
    },
  };
};

export const chatAttachRemove: IntentRule<"chat/attach-remove"> = (raw, state, { command }) => {
  if (state.view !== "show-chat") return reject("chat/attach-remove outside the chat view");
  const chatId = owningChatId(raw, state.chatId);
  if (typeof chatId !== "string") return chatId;
  if (
    typeof raw.attachmentId !== "string" ||
    raw.attachmentId.length === 0 ||
    raw.attachmentId.length > MAX_ATTACHMENT_ID_LENGTH
  ) {
    return reject("invalid attachmentId");
  }
  return { accepted: true, intent: { command, chatId, attachmentId: raw.attachmentId } };
};

export const chatAnchor: IntentRule<"chat/anchor"> = (raw, state, { command }) => {
  // The renderer reports the OUTGOING chat's scroll anchor
  // on switch-away — the owning chat has already changed by then, so
  // membership in openChatIds is the whole policy.
  // String-or-omitted only; unknown ids degrade to bottom in the
  // renderer (scroll-only effect, no state corruption).
  const chatId = memberOf(raw, "chatId", state.openChatIds, "chatId is not an open chat");
  if (typeof chatId !== "string") return chatId;
  // Bounded — item ids are host-generated (`${prefix}-${n}`), so
  // a small cap rejects forged payloads outright.
  if (
    raw.anchorItemId !== undefined &&
    (typeof raw.anchorItemId !== "string" || raw.anchorItemId.length > 256)
  ) {
    return reject("invalid anchorItemId");
  }
  if (typeof raw.pinned !== "boolean") return reject("non-boolean pinned");
  return {
    accepted: true,
    intent: {
      command,
      chatId,
      ...(raw.anchorItemId !== undefined ? { anchorItemId: raw.anchorItemId } : {}),
      pinned: raw.pinned,
    },
  };
};

export const chatAuthPick: IntentRule<"chat/auth-pick"> = (raw, state, { command }) => {
  if (!inChatSurfaceView(state)) return reject("chat/auth-pick outside the chat view");
  const chatId = owningChatId(raw, state.chatId);
  if (typeof chatId !== "string") return chatId;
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
  return { accepted: true, intent: { command, chatId, methodId: raw.methodId } };
};

export const chatAuthReturn: IntentRule<"chat/auth-return"> = (raw, state, { command }) => {
  if (!inChatSurfaceView(state)) return reject("chat/auth-return outside the chat view");
  const chatId = owningChatId(raw, state.chatId);
  if (typeof chatId !== "string") return chatId;
  const flow = state.authFlow;
  if (!flow || flow.chatId !== chatId) return reject("no auth flow for this chat");
  return { accepted: true, intent: { command, chatId } };
};

export const chatAuthCancel: IntentRule<"chat/auth-cancel"> = (raw, state, { command }) => {
  if (!inChatSurfaceView(state)) return reject("chat/auth-cancel outside the chat view");
  const chatId = owningChatId(raw, state.chatId);
  if (typeof chatId !== "string") return chatId;
  const flow = state.authFlow;
  if (!flow || flow.chatId !== chatId) return reject("no auth flow for this chat");
  return { accepted: true, intent: { command, chatId } };
};

/** The aggregate re-reads what the agent offers; the click is never the authority. */
export const chatAccount: IntentRule<"chat/auth-sign-in" | "chat/auth-sign-out"> = (raw, state, { command }) => {
  if (state.view !== "show-chat") return reject(`${command} outside the chat view`);
  const chatId = owningChatId(raw, state.chatId);
  if (typeof chatId !== "string") return chatId;
  return { accepted: true, intent: { command, chatId } };
};

export const chatPermissionAnswer: IntentRule<"chat/permission-answer"> = (raw, state, { command, childTarget, ownsAnswerCard }) => {
  const viewReject = answerViewGate(state, "chat/permission-answer", childTarget);
  if (viewReject !== undefined) return reject(viewReject);
  const chatId = owningChatId(raw, state.chatId);
  if (typeof chatId !== "string") return chatId;
  // Ids are bounded and validated against the host-captured
  // pending card (auth-pick precedent) — a forged optionId never
  // reaches the tracker.
  if (typeof raw.interactionId !== "string" || raw.interactionId.length === 0 || raw.interactionId.length > 256) {
    return reject("invalid interactionId");
  }
  if (typeof raw.optionId !== "string" || raw.optionId.length === 0 || raw.optionId.length > 256) {
    return reject("invalid optionId");
  }
  const card = state.pendingInteractions.find((c) => c.interactionId === raw.interactionId);
  if (!card || card.kind !== "permission") {
    return reject("no pending permission request for this interaction");
  }
  if (!ownsAnswerCard(card)) return reject("child-targeted answer does not own this interaction");
  if (!card.options.includes(raw.optionId)) {
    return reject("optionId is not an advertised permission option");
  }
  if (raw.remember !== undefined && raw.remember !== true) return reject("invalid remember");
  return {
    accepted: true,
    intent: { command, chatId, interactionId: raw.interactionId, optionId: raw.optionId, ...(raw.remember === true ? { remember: true } : {}) },
  };
};

export const chatElicitationAnswer: IntentRule<"chat/elicitation-answer"> = (raw, state, { command, childTarget, ownsAnswerCard }) => {
  const viewReject = answerViewGate(state, "chat/elicitation-answer", childTarget);
  if (viewReject !== undefined) return reject(viewReject);
  const chatId = owningChatId(raw, state.chatId);
  if (typeof chatId !== "string") return chatId;
  if (typeof raw.interactionId !== "string" || raw.interactionId.length === 0 || raw.interactionId.length > 256) {
    return reject("invalid interactionId");
  }
  const card = state.pendingInteractions.find((c) => c.interactionId === raw.interactionId);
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
    if (entries.length > 64) return reject("content exceeds the 64-field cap");
    for (const [key, value] of entries) {
      if (key.length > 256) return reject("content key exceeds the 256 cap");
      if (typeof value === "string") {
        if (value.length > 20_000) return reject("content value exceeds the 20k cap");
      } else if (
        !(typeof value === "number" || typeof value === "boolean" ||
          (Array.isArray(value) && value.length <= 100 && value.every((v) => typeof v === "string")))
      ) {
        return reject("malformed content value");
      }
    }
    content = raw.content;
  }
  return {
    accepted: true,
    intent: {
      command,
      chatId,
      interactionId: raw.interactionId,
      action: raw.action,
      ...(content !== undefined ? { content } : {}),
    },
  };
};

export const chatAutoApproveToggle: IntentRule<"chat/auto-approve-toggle"> = (raw, state, { command }) => {
  // Chat-lifetime toggle — membership in the host-owned
  // openChatIds is the whole policy; the state is
  // host-owned and never persisted, so nothing else is validated.
  const chatId = memberOf(raw, "chatId", state.openChatIds, "chatId is not an open chat");
  if (typeof chatId !== "string") return chatId;
  if (typeof raw.enabled !== "boolean") return reject("non-boolean enabled");
  return { accepted: true, intent: { command, chatId, enabled: raw.enabled } };
};

export const chatUrlOpen: IntentRule<"chat/url-open"> = (raw, state, { command, childTarget, ownsAnswerCard }) => {
  // Only a pending url-mode card may trigger the
  // opener; the HOST re-parses the URL and gates http/https before
  // env.openExternal — the webview never sends a URL.
  const viewReject = answerViewGate(state, "chat/url-open", childTarget);
  if (viewReject !== undefined) return reject(viewReject);
  const chatId = owningChatId(raw, state.chatId);
  if (typeof chatId !== "string") return chatId;
  if (raw.childId !== undefined && childTarget === undefined) return reject("invalid childId");
  if (typeof raw.interactionId !== "string" || raw.interactionId.length === 0 || raw.interactionId.length > 256) {
    return reject("invalid interactionId");
  }
  const card = state.pendingInteractions.find(
    (c) => c.interactionId === raw.interactionId && c.kind === "elicitation" && c.mode === "url",
  );
  if (!card) {
    return reject("no pending URL elicitation for this interaction");
  }
  if (!ownsAnswerCard(card)) return reject("child-targeted answer does not own this interaction");
  return {
    accepted: true,
    intent: {
      command,
      chatId,
      interactionId: raw.interactionId,
      ...(childTarget !== undefined ? { childId: childTarget.childId } : {}),
    },
  };
};

export const chatOptionSelect: IntentRule<"chat/option-select"> = (raw, state, { command }) => {
  // ConfigId/value validated against the host-captured option
  // state (auth-pick precedent) — a forged pick never reaches the wire.
  if (state.view !== "show-chat") return reject("chat/option-select outside the chat view");
  const chatId = owningChatId(raw, state.chatId);
  if (typeof chatId !== "string") return chatId;
  if (typeof raw.configId !== "string" || raw.configId.length === 0 || raw.configId.length > 256) {
    return reject("invalid configId");
  }
  if (typeof raw.value !== "string" || raw.value.length === 0 || raw.value.length > 1_000) {
    return reject("invalid option value");
  }
  const options = state.sessionOptions ?? null;
  if (options === null || options.source === "none") return reject("no session options for this chat");
  if (options.source === "configOptions") {
    const option = options.options.find((o) => o.id === raw.configId);
    if (option === undefined) return reject("configId is not a known session option");
    if (!option.values.some((v) => v.value === raw.value)) return reject("value is not an advertised option value");
  } else {
    if (raw.configId !== LEGACY_MODE_OPTION_ID) return reject("legacy modes expose a single mode picker");
    if (!options.available.some((m) => m.id === raw.value)) return reject("modeId is not an advertised mode");
  }
  return { accepted: true, intent: { command, chatId, configId: raw.configId, value: raw.value } };
};

export const chatOptionFavorite: IntentRule<"chat/option-favorite"> = (raw, state, { command }) => {
  // Same advertised-value gate as option-select, plus an
  // explicit boolean state — a forged config/value never reaches the store.
  if (state.view !== "show-chat") return reject("chat/option-favorite outside the chat view");
  const chatId = owningChatId(raw, state.chatId);
  if (typeof chatId !== "string") return chatId;
  if (typeof raw.configId !== "string" || raw.configId.length === 0 || raw.configId.length > 256) {
    return reject("invalid configId");
  }
  if (typeof raw.value !== "string" || raw.value.length === 0 || raw.value.length > 1_000) {
    return reject("invalid option value");
  }
  if (typeof raw.favorite !== "boolean") return reject("non-boolean favorite");
  const options = state.sessionOptions ?? null;
  if (options === null || options.source === "none") return reject("no session options for this chat");
  if (options.source === "configOptions") {
    const option = options.options.find((o) => o.id === raw.configId);
    if (option === undefined) return reject("configId is not a known session option");
    // Favorites are a model feature — a non-Model config id would
    // persist under schaltpult.modelFavorites with no surface able to render it.
    if (categoryOf(option.category) !== "Model" || option.type === "boolean") return reject("favorites are only supported for model options");
    if (!option.values.some((v) => v.value === raw.value)) return reject("value is not an advertised option value");
  } else {
    return reject("legacy modes have no favorite-able model picker");
  }
  return { accepted: true, intent: { command, chatId, configId: raw.configId, value: raw.value, favorite: raw.favorite } };
};

export const chatPopupState: IntentRule<"chat/popup-state"> = (raw, state, { command }) => {
  // View-only signal (panel/popup open state) consumed by the
  // Escape-routing context key — nothing else may act on it.
  if (state.view !== "show-chat") return reject("chat/popup-state outside the chat view");
  const chatId = owningChatId(raw, state.chatId);
  if (typeof chatId !== "string") return chatId;
  if (typeof raw.open !== "boolean") return reject("non-boolean open");
  return { accepted: true, intent: { command, chatId, open: raw.open } };
};

export const chatOpenInactivitySettings: IntentRule<"chat/open-inactivity-settings"> = (raw, state, { command }) => {
  // The warning card is chat-scoped detail; the host navigation is
  // read-only and never acts on the chat, but the owning id is still
  // required so a stale/forged card cannot target another surface.
  if (state.view !== "show-chat") return reject("chat/open-inactivity-settings outside the chat view");
  const chatId = owningChatId(raw, state.chatId);
  if (typeof chatId !== "string") return chatId;
  return { accepted: true, intent: { command, chatId } };
};
