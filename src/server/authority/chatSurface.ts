// N-3: chat-scoped commands that carry no panel intent. Identity, payload and
// live-fact checks here are the whole authority; the typed target is built in
// the same authorizer that checked it.
import { MAX_CHILD_ID_LENGTH } from "../../subagents/restrictedActions.js";
import {
  ACTION_ID_SHAPE,
  AUTH_PRESENTATION_KEYS,
  AUTH_RETRY_KEYS,
  CHAT_AUTO_APPROVE_KEYS,
  CHAT_DISMISS_HEALTH_KEYS,
  CHAT_RESYNC_KEYS,
  CHILD_VIEWPORT_KEYS,
  MAX_ANCHOR_ITEM_ID,
  MAX_NAME_LENGTH,
  RECEIPT_KEYS,
  ROOTS_ACK_KEYS,
  checkKeys,
  validateCapturedBodyPayload,
  validateCapturedCopyResultPayload,
  validateCapturedHandlePayload,
  validateCapturedWithChild,
  type ChildScopedPayload,
  type PayloadResult,
  validatePartialFormPayload,
  validateUrlOpenResultPayload,
} from "./payloads.js";
import type { AuthorizedCommand } from "./types.js";
import {
  type BoundAuthorizer,
  childAnswerOwner,
  projectBound,
  refuse,
  requireBoundedChatId,
  requireChatTarget,
} from "./shared.js";

const urlOpenResult = projectBound<"chat/url-open-result">((envelope, ctx) => {
  const chat = requireChatTarget(ctx.command, envelope, ctx.projectId, ctx.facts);
  if (!chat.ok) return refuse(chat.reason);
  const generation = envelope.generation;
  if (typeof generation !== "number") return refuse(`${ctx.command} without a generation`);
  if (ctx.facts.generationOf(chat.projectId, chat.chatId) !== generation) return refuse("stale runtime generation");
  const interactionId = envelope.interactionId;
  if (typeof interactionId !== "string" || interactionId.length === 0 || interactionId.length > MAX_NAME_LENGTH) {
    return refuse(`${ctx.command} without a bounded interaction id`);
  }
  const result = validateUrlOpenResultPayload(envelope);
  if (!result.ok) return refuse(result.reason);
  const child = childAnswerOwner(ctx.facts, chat.projectId, chat.chatId, envelope.childId);
  if (!child.ok) return refuse(child.reason);
  // Both browser-only commands carry typed payloads and no
  // panel intent; the channel re-reads the live card before any effect.
  return {
    ok: true,
    command: {
      command: ctx.command,
      target: {
        kind: "elicitation",
        projectId: chat.projectId,
        chatId: chat.chatId,
        interactionId,
        generation,
        ...(child.childId !== undefined ? { childId: child.childId } : {}),
      },
      payload: result.payload,
    },
  };
});

const childViewport = projectBound<"child/viewport">((envelope, ctx) => {
  const keys = checkKeys(envelope, CHILD_VIEWPORT_KEYS, ctx.command);
  if (keys !== undefined) return refuse(keys);
  const chat = requireChatTarget(ctx.command, envelope, ctx.projectId, ctx.facts);
  if (!chat.ok) return refuse(chat.reason);
  const child = childAnswerOwner(ctx.facts, chat.projectId, chat.chatId, envelope.childId);
  if (!child.ok || child.childId === undefined) {
    return refuse(child.ok ? `${ctx.command} without a child owner` : child.reason);
  }
  const anchorItemId = envelope.anchorItemId;
  if (anchorItemId !== undefined && (typeof anchorItemId !== "string" || anchorItemId.length > MAX_ANCHOR_ITEM_ID)) {
    return refuse(`${ctx.command} anchorItemId must be a bounded string`);
  }
  if (typeof envelope.pinned !== "boolean") return refuse(`${ctx.command} needs a boolean pinned`);
  return {
    ok: true,
    command: {
      command: ctx.command,
      target: { kind: "chat", projectId: chat.projectId, chatId: chat.chatId },
      payload: {
        childId: child.childId,
        ...(anchorItemId !== undefined ? { anchorItemId } : {}),
        pinned: envelope.pinned,
      },
    },
  };
});

const partialForm = projectBound<"chat/partial-form">((envelope, ctx) => {
  const chat = requireChatTarget(ctx.command, envelope, ctx.projectId, ctx.facts);
  if (!chat.ok) return refuse(chat.reason);
  const result = validatePartialFormPayload(envelope);
  if (!result.ok) return refuse(result.reason);
  const child = childAnswerOwner(ctx.facts, chat.projectId, chat.chatId, envelope.childId);
  if (!child.ok) return refuse(child.reason);
  return {
    ok: true,
    command: {
      command: ctx.command,
      target: { kind: "chat", projectId: chat.projectId, chatId: chat.chatId },
      payload: child.childId === undefined ? result.payload : { ...result.payload, childId: child.childId },
    },
  };
});

/** The temporary root-chat override — memory-only, no intent. */
const autoApproveToggle = projectBound<"chat/auto-approve-toggle">((envelope, ctx) => {
  const chat = requireChatTarget(ctx.command, envelope, ctx.projectId, ctx.facts);
  if (!chat.ok) return refuse(chat.reason);
  const keys = checkKeys(envelope, CHAT_AUTO_APPROVE_KEYS, ctx.command);
  if (keys !== undefined) return refuse(keys);
  if (typeof envelope.enabled !== "boolean") return refuse(`${ctx.command} needs a boolean enabled`);
  return {
    ok: true,
    command: {
      command: ctx.command,
      target: { kind: "chat", projectId: chat.projectId, chatId: chat.chatId },
      payload: { enabled: envelope.enabled },
    },
  };
});

/** The health dismissal carries only the optional turn identity. */
const dismissHealth = projectBound<"chat/dismiss-health">((envelope, ctx) => {
  const keys = checkKeys(envelope, CHAT_DISMISS_HEALTH_KEYS, ctx.command);
  if (keys !== undefined) return refuse(keys);
  const chat = requireChatTarget(ctx.command, envelope, ctx.projectId, ctx.facts);
  if (!chat.ok) return refuse(chat.reason);
  const generation = envelope.generation;
  const turnToken = envelope.turnToken;
  if (generation !== undefined && (typeof generation !== "number" || !Number.isInteger(generation) || generation < 1)) {
    return refuse(`${ctx.command} needs an integer generation`);
  }
  if (turnToken !== undefined && (typeof turnToken !== "number" || !Number.isInteger(turnToken) || turnToken < 1)) {
    return refuse(`${ctx.command} needs an integer turn token`);
  }
  if ((generation === undefined) !== (turnToken === undefined)) {
    return refuse(`${ctx.command} needs generation and turnToken together`);
  }
  return {
    ok: true,
    command: {
      command: ctx.command,
      target: { kind: "chat", projectId: chat.projectId, chatId: chat.chatId },
      payload: {
        ...(typeof generation === "number" ? { generation } : {}),
        ...(typeof turnToken === "number" ? { turnToken } : {}),
      },
    },
  };
});

/** Standalone-only explicit retry; the target is the live flow of one chat. */
const authRetry = projectBound<"chat/auth-retry">((envelope, ctx) => {
  const keys = checkKeys(envelope, AUTH_RETRY_KEYS, ctx.command);
  if (keys !== undefined) return refuse(keys);
  const chat = requireChatTarget(ctx.command, envelope, ctx.projectId, ctx.facts);
  if (!chat.ok) return refuse(chat.reason);
  // Live runtime truth, never a client/UI claim.
  if (!ctx.facts.authRetryable(chat.projectId, chat.chatId)) return refuse(`${ctx.command} without a retryable sign-in flow`);
  return {
    ok: true,
    command: { command: ctx.command, target: { kind: "auth", projectId: chat.projectId, chatId: chat.chatId } },
  };
});

/** Presentation-only dismissal/reopen; no panel intent. */
const authPresentation = projectBound<"chat/auth-dismiss" | "chat/auth-open">((envelope, ctx) => {
  const keys = checkKeys(envelope, AUTH_PRESENTATION_KEYS, ctx.command);
  if (keys !== undefined) return refuse(keys);
  const chat = requireChatTarget(ctx.command, envelope, ctx.projectId, ctx.facts);
  if (!chat.ok) return refuse(chat.reason);
  if (ctx.facts.authFlowState(chat.projectId, chat.chatId) === undefined) return refuse(`${ctx.command} without a live sign-in flow`);
  return {
    ok: true,
    command: { command: ctx.command, target: { kind: "chat", projectId: chat.projectId, chatId: chat.chatId } },
  };
});

/** A validated ack carries no panel intent; the handler touches only this
 * connection's read state. */
const rootsAck = projectBound<"roots/ack">((envelope, ctx) => {
  const keys = checkKeys(envelope, ROOTS_ACK_KEYS, ctx.command);
  if (keys !== undefined) return refuse(keys);
  const chat = requireChatTarget(ctx.command, envelope, ctx.projectId, ctx.facts);
  if (!chat.ok) return refuse(chat.reason);
  const revision = envelope.revision;
  if (typeof revision !== "number" || !Number.isInteger(revision) || revision < 0) {
    return refuse(`${ctx.command} needs a non-negative integer revision`);
  }
  const rawChildId = envelope.childId;
  if (rawChildId !== undefined) {
    // An announced child, bounded by its own live revision, shown
    // by this connection. Nothing here reaches another scope.
    if (typeof rawChildId !== "string" || rawChildId.length === 0 || rawChildId.length > MAX_CHILD_ID_LENGTH) {
      return refuse(`${ctx.command} childId must be a bounded non-empty string`);
    }
    const announced = ctx.facts.childIdsByChat?.(chat.projectId)?.[chat.chatId] ?? [];
    if (!announced.includes(rawChildId)) return refuse(`${ctx.command} for an unannounced child`);
    const liveChild = ctx.facts.childRevisionOf?.(chat.projectId, chat.chatId, rawChildId);
    if (liveChild === undefined || revision > liveChild) return refuse(`${ctx.command} beyond the live child revision`);
    if (ctx.state.view !== "show-child" || ctx.state.chatId !== chat.chatId) return refuse(`${ctx.command} for a child this view does not show`);
    if (ctx.facts.displayedChildId?.() !== rawChildId) return refuse(`${ctx.command} for a child that is not displayed`);
    return {
      ok: true,
      command: {
        command: ctx.command,
        target: { kind: "read", projectId: chat.projectId, chatId: chat.chatId, revision, childId: rawChildId },
      },
    };
  }
  // Never beyond the live timeline; the ack is only for
  // the chat this connection's host-confirmed view is showing.
  const live = ctx.facts.timelineRevisionOf?.(chat.projectId, chat.chatId);
  if (live === undefined || revision > live) return refuse(`${ctx.command} beyond the live revision`);
  if (ctx.state.view !== "show-chat" || ctx.state.chatId !== chat.chatId) return refuse(`${ctx.command} for a chat this view does not show`);
  return {
    ok: true,
    command: {
      command: ctx.command,
      target: { kind: "read", projectId: chat.projectId, chatId: chat.chatId, revision },
    },
  };
});

const chatResync = projectBound<"chat/resync">((envelope, ctx) => {
  const keys = checkKeys(envelope, CHAT_RESYNC_KEYS, ctx.command);
  if (keys !== undefined) return refuse(keys);
  const chat = requireBoundedChatId(ctx.command, envelope);
  if (!chat.ok) return refuse(chat.reason);
  // Only the root this tab presents (live or its ended surface)
  // may be resynced — never another tab's or another root's.
  const presented = ctx.state.view === "show-chat" && ctx.state.chatId === chat.chatId;
  if (!presented && ctx.facts.surfacedChatId?.() !== chat.chatId) {
    return refuse(`${ctx.command} for a chat this view does not present`);
  }
  return {
    ok: true,
    command: { command: ctx.command, target: { kind: "resync", projectId: ctx.projectId, chatId: chat.chatId } },
  };
});

const receipt = projectBound<"receipt/read" | "receipt/ack" | "receipt/restore">((envelope, ctx) => {
  const keys = checkKeys(envelope, RECEIPT_KEYS, ctx.command);
  if (keys !== undefined) return refuse(keys);
  const chat = requireBoundedChatId(ctx.command, envelope);
  if (!chat.ok) return refuse(chat.reason);
  // A malformed action id is refused before any lookup and the
  // value never reaches a log line or a refusal reason.
  const actionId = envelope.actionId;
  if (typeof actionId !== "string" || !ACTION_ID_SHAPE.test(actionId)) {
    return refuse(`${ctx.command} without a bounded action id`);
  }
  return {
    ok: true,
    command: {
      command: ctx.command,
      target: { kind: "receipt", projectId: ctx.projectId, chatId: chat.chatId, actionId },
    },
  };
});

/** The identity every captured command must carry before any payload is read. */
function capturedIdentityRefusal(command: string, envelope: Record<string, unknown>): string | undefined {
  if (typeof envelope.tabId !== "string" || envelope.tabId === "") return `${command} without a tab id`;
  if (typeof envelope.projectId !== "string" || envelope.projectId === "") return `${command} without a project id`;
  return undefined;
}

/** The shared body of the captured family: identity first, then the strict
 * payload with the optional displayed-child claim, then the chat target. */
function capturedAuthorizer<C extends "captured/body" | "captured/resolve" | "captured/copy" | "captured/copy-result">(
  validatePayload: (envelope: Record<string, unknown>, command: C) => PayloadResult<ChildScopedPayload>,
): BoundAuthorizer<C> {
  return (envelope, ctx) => {
    const identity = capturedIdentityRefusal(ctx.command, envelope);
    if (identity !== undefined) return refuse(identity);
    const result = validateCapturedWithChild(ctx.command, envelope, ctx.facts, () => validatePayload(envelope, ctx.command));
    if (!result.ok) return refuse(result.reason);
    const chat = requireChatTarget(ctx.command, envelope, ctx.projectId, ctx.facts);
    if (!chat.ok) return refuse(chat.reason);
    const command = {
      command: ctx.command,
      target: { kind: "chat", projectId: chat.projectId, chatId: chat.chatId },
      payload: result.payload,
    } as AuthorizedCommand;
    return { ok: true, command };
  };
}

// Captured bodies are authority-only — the panel-intent
// phase is never reached, and no store mint happens on a refusal. Key shape
// first — text/path/token smuggling is refused before any membership check or
// store mint.
const capturedBody = projectBound(capturedAuthorizer<"captured/body">(
  (envelope) => validateCapturedBodyPayload(envelope),
));

const capturedHandle = projectBound(capturedAuthorizer<"captured/resolve" | "captured/copy">(
  (envelope, command) => validateCapturedHandlePayload(envelope, command),
));

const capturedCopyResult = projectBound(capturedAuthorizer<"captured/copy-result">(
  (envelope) => validateCapturedCopyResultPayload(envelope),
));

export const CHAT_SURFACE_AUTHORIZERS = {
  "chat/url-open-result": urlOpenResult,
  "chat/partial-form": partialForm,
  "child/viewport": childViewport,
  "chat/auto-approve-toggle": autoApproveToggle,
  "chat/dismiss-health": dismissHealth,
  "chat/auth-retry": authRetry,
  "chat/auth-dismiss": authPresentation,
  "chat/auth-open": authPresentation,
  "roots/ack": rootsAck,
  "chat/resync": chatResync,
  "receipt/read": receipt,
  "receipt/ack": receipt,
  "receipt/restore": receipt,
  "captured/body": capturedBody,
  "captured/resolve": capturedHandle,
  "captured/copy": capturedHandle,
  "captured/copy-result": capturedCopyResult,
};
