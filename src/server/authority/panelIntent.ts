// N-3: the commands whose intent fields the shared panel validator
// (validatePanelIntent) authorizes against the host view state. Each
// authorizer runs its own identity checks first, then the shared intent step,
// then any view gate, then builds the typed target.
import type { PanelIntent, PanelIntentOf } from "../../wire/panelIntents.js";
import type { CommandTarget } from "./types.js";
import { MAX_CHILD_ID_LENGTH } from "../../subagents/restrictedActions.js";
import { ACTION_ID_SHAPE, CHAT_ID_SHAPE, RESUME_TOKEN_SHAPE, checkKeys } from "./payloads.js";
import {
  answerOwner,
  intentVerdict,
  panelIntentOf,
  projectBound,
  refuse,
  requireChatTarget,
  staleOptionalGeneration,
  type Authorizer,
  type BoundAuthorityContext,
} from "./shared.js";

type ChatScopedGate<T> = (
  chat: { readonly projectId: string; readonly chatId: string },
) => { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: string };

type ChatScopedOptions<T> = {
  /** Refuse undeclared keys before the chat-target check. */
  readonly keysOnly?: boolean;
  /** Skip the optional generation equality (auth commands carry none). */
  readonly generation?: boolean;
  /** Extra checks between the generation equality and the shared intent step. */
  readonly gate?: ChatScopedGate<T>;
};

type ChatScopedIntent<T> =
  | {
      readonly ok: true;
      readonly projectId: string;
      readonly chatId: string;
      readonly intent: PanelIntent;
      readonly value: T;
    }
  | { readonly ok: false; readonly reason: string };

/** The shared chat-target → optional generation → intent sequence. The gate
 * order here is the security order; an authorizer only adds its own checks
 * through `gate` or after the call. */
type ChatCheckCommand = Parameters<typeof checkKeys>[1];

function chatScopedIntent<T = undefined>(
  command: ChatCheckCommand,
  envelope: Record<string, unknown>,
  ctx: BoundAuthorityContext,
  options: ChatScopedOptions<T> = {},
): ChatScopedIntent<T> {
  if (options.keysOnly === true) {
    const keys = checkKeys(envelope, command, "generation");
    if (keys !== undefined) return { ok: false, reason: keys };
  }
  const chat = requireChatTarget(command, envelope, ctx.projectId, ctx.facts);
  if (!chat.ok) return { ok: false, reason: chat.reason };
  if (options.generation !== false) {
    const stale = staleOptionalGeneration(envelope, chat.projectId, chat.chatId, ctx.facts);
    if (stale !== undefined) return { ok: false, reason: stale };
  }
  const gate = options.gate === undefined
    ? { ok: true as const, value: undefined as T }
    : options.gate(chat);
  if (!gate.ok) return { ok: false, reason: gate.reason };
  const checked = panelIntentOf(envelope, ctx.state);
  if (!checked.ok) return { ok: false, reason: checked.reason };
  return { ok: true, projectId: chat.projectId, chatId: chat.chatId, intent: checked.intent, value: gate.value };
}

const welcomeClick = projectBound<"welcome/click">((envelope, ctx) => {
  const checked = panelIntentOf(envelope, ctx.state);
  if (!checked.ok) return checked;
  return intentVerdict(ctx.command, { kind: "project", projectId: ctx.projectId }, checked.intent);
});

const consentAnswer = projectBound<"consent/accept" | "consent/decline">((envelope, ctx) => {
  const chatId = envelope.chatId;
  if (typeof chatId !== "string" || chatId.length === 0) return refuse(`${ctx.command} without a consent target`);
  const checked = panelIntentOf(envelope, ctx.state);
  if (!checked.ok) return checked;
  return intentVerdict(ctx.command, { kind: "consent", projectId: ctx.projectId, chatId }, checked.intent);
});

const webviewReady: Authorizer<"webview/ready"> = (envelope, ctx) => {
  // A malformed token is refused before any bind;
  // the value is never echoed in the refusal reason.
  const resumeToken = envelope.resumeToken;
  if (resumeToken !== undefined && (typeof resumeToken !== "string" || !RESUME_TOKEN_SHAPE.test(resumeToken))) {
    return refuse("malformed resume token");
  }
  // The mounted chat claim is a host-minted id shape.
  const mountedChatId = envelope.mountedChatId;
  if (mountedChatId !== undefined && (typeof mountedChatId !== "string" || !CHAT_ID_SHAPE.test(mountedChatId))) {
    return refuse("malformed mounted chat id");
  }
  // The chat a switch of project chose. Its shape only: the handler looks it up.
  const { openChatId, openChildId } = envelope;
  if (openChatId !== undefined && (typeof openChatId !== "string" || !CHAT_ID_SHAPE.test(openChatId))) {
    return refuse("malformed chat id to open");
  }
  if (openChildId !== undefined && (openChatId === undefined || typeof openChildId !== "string"
    || openChildId.length === 0 || openChildId.length > MAX_CHILD_ID_LENGTH)) {
    return refuse("malformed child id to open");
  }
  const checked = panelIntentOf(envelope, ctx.state);
  if (!checked.ok) return checked;
  return intentVerdict(ctx.command, { kind: "connection", projectId: ctx.projectId }, checked.intent);
};

/** The generic chat-scoped commands: a live chat, an optional matching
 * generation, then the shared intent. The dispatch re-reads every fact. */
const chatPanelIntent = projectBound<
  | "chat/draft"
  // Browser byte ingress/removal are chat-targeted; the
  // shared validator refuses unknown keys (paths, handles, raw bytes).
  | "chat/attach-client-file"
  | "chat/attach-paste-image"
  | "chat/attach-paste-uri"
  | "chat/attach-remove"
  | "chat/queue-remove"
  | "chat/queue-clear"
  | "chat/queue-resume"
  | "chat/queue-update"
  | "chat/queue-send"
  | "chat/limit-continue"
  | "chat/limit-dismiss"
  | "chat/limit-auto"
  | "chat/queue-show"
  | "chat/prompts"
  | "chat/list-files"
  | "chat/saved-prompts"
  | "chat/saved-prompt-set"
  | "chat/saved-prompt-remove"
  | "chat/continue-options"
  | "chat/continue-with"
  | "chat/option-select"
  | "chat/option-favorite"
  | "chat/anchor"
  | "chat/send"
  // 53: the shared transcript's stored-location intent.
  // Bounded ids only; the shared validator owns the stored-item/index gates.
  | "tool/open-location"
  // v2: bounded row id; the shared validator owns the stored-row gate
  // and the aggregate re-reads the advertised capability at send time.
  | "tool/cancel-item"
  | "chat/fork"
  | "chat/rewind"
  | "chat/stop"
  | "chat/close-stop"
  | "chat/close-keep"
  // A cancel-load names a live chat; the shared panel validator then
  // gates it on this connection's own overlay fact.
  | "chat/cancel-load"
>((envelope, ctx) => {
  const scoped = chatScopedIntent(ctx.command, envelope, ctx, {
    gate: () => {
      // A malformed client action id is refused before any acceptance (or mint);
      // an absent id lets the handler mint one. The value never enters the reason.
      if (ctx.command === "chat/send") {
        const actionId = envelope.actionId;
        if (actionId !== undefined && (typeof actionId !== "string" || !ACTION_ID_SHAPE.test(actionId))) {
          return { ok: false, reason: "chat/send without a bounded action id" };
        }
      }
      return { ok: true, value: undefined };
    }
  });
  if (!scoped.ok) return refuse(scoped.reason);
  return intentVerdict(ctx.command, { kind: "chat", projectId: scoped.projectId, chatId: scoped.chatId }, scoped.intent);
});

/** Counterpart navigation exists only in the root transcript
 * (a child row links to the root through child/select). The shared validator
 * admits the shape in either chat-surface view; the authority owns the view. */
const directedOpen = projectBound<"directed/open">((envelope, ctx) => {
  const scoped = chatScopedIntent(ctx.command, envelope, ctx);
  if (!scoped.ok) return refuse(scoped.reason);
  if (ctx.state.view !== "show-chat") return refuse("directed/open outside the root chat view");
  return intentVerdict(ctx.command, { kind: "chat", projectId: scoped.projectId, chatId: scoped.chatId }, scoped.intent);
});

/** Local breadcrumb/root selection — the shared validator's announced-child
 * membership is the only authority. The validated intent names the chat. */
const childSelect = projectBound<"child/select">((envelope, ctx) => {
  const checked = panelIntentOf(envelope, ctx.state);
  if (!checked.ok) return checked;
  const intent = checked.intent as PanelIntentOf<"child/select">;
  return intentVerdict(ctx.command, { kind: "chat", projectId: ctx.projectId, chatId: intent.chatId }, intent);
});

/** The child cancel control exists only in the displayed child's frame — a
 * root-view activation is a forged one. */
const childCancelWork = projectBound<"child/cancel-work">((envelope, ctx) => {
  const checked = panelIntentOf(envelope, ctx.state);
  if (!checked.ok) return checked;
  if (ctx.state.view !== "show-child") return refuse("child/cancel-work outside the displayed child view");
  const intent = checked.intent as PanelIntentOf<"child/cancel-work">;
  return intentVerdict(ctx.command, { kind: "chat", projectId: ctx.projectId, chatId: intent.chatId }, intent);
});

const chatAuthIntent = projectBound<"chat/auth-pick" | "chat/auth-cancel" | "chat/auth-sign-in" | "chat/auth-sign-out">((envelope, ctx) => {
  // The shared intent validator owns the flow-state and method-id gate.
  const scoped = chatScopedIntent(ctx.command, envelope, ctx, { generation: false });
  if (!scoped.ok) return refuse(scoped.reason);
  return intentVerdict(ctx.command, { kind: "chat", projectId: scoped.projectId, chatId: scoped.chatId }, scoped.intent);
});

const chatRecoveryIntent = projectBound<
  | "chat/reconnect"
  | "recovery/retry"
  | "recovery/new-session"
  | "recovery/new-session-confirm"
  | "recovery/new-session-cancel"
  | "recovery/restart-request"
  | "recovery/restart-confirm"
  | "recovery/restart-cancel"
>((envelope, ctx) => {
  // Identity-only payloads; the shared panel validator owns
  // the crash/recovery/offer/confirmation gates against host state.
  const scoped = chatScopedIntent(ctx.command, envelope, ctx, { keysOnly: true });
  if (!scoped.ok) return refuse(scoped.reason);
  return intentVerdict(ctx.command, { kind: "chat", projectId: scoped.projectId, chatId: scoped.chatId }, scoped.intent);
});

const cancelTurn = projectBound<"chat/cancel-turn">((envelope, ctx) => {
  const scoped = chatScopedIntent<number>(ctx.command, envelope, ctx, {
    gate: chat => {
      const token = envelope.turnToken;
      if (typeof token !== "number" || !Number.isInteger(token) || token < 1) return { ok: false, reason: "cancel without a captured turn token" };
      if (ctx.facts.turnTokenOf(chat.projectId, chat.chatId) !== token) return { ok: false, reason: "retired turn token" };
      if (envelope.generation === undefined) return { ok: false, reason: "cancel without a generation" };
      return { ok: true, value: token };
    },
  });
  if (!scoped.ok) return refuse(scoped.reason);
  return intentVerdict(ctx.command, {
    kind: "turn",
    projectId: scoped.projectId,
    chatId: scoped.chatId,
    turnToken: scoped.value,
  }, scoped.intent);
});

/**
 * Both answer surfaces share the typed-owner + generation gate; the request is
 * chat-owned, so any tab of the project may answer. The validated identity and
 * the acted-on identity must be the SAME card — interactionId is part of the
 * owner claim. A child claim is authorized only for an announced child of this
 * chat; the full owner tuple decides whether ONE card is live, so a root-shaped
 * answer can never match a child card (and the reverse), and numeric/string
 * request ids never alias.
 */
function authorizeAnswer<C extends "chat/permission-answer" | "chat/elicitation-answer">(
  envelope: Record<string, unknown>,
  ctx: BoundAuthorityContext<C>,
): { ok: true; target: Extract<CommandTarget, { kind: "answer" }>; intent: PanelIntent } | { ok: false; reason: string } {
  const scoped = chatScopedIntent<string | number>(ctx.command, envelope, ctx, {
    gate: chat => {
      const owner = answerOwner(envelope, chat.projectId, chat.chatId, ctx.facts);
      if (!owner.ok) return owner;
      return { ok: true, value: owner.requestId };
    },
  });
  if (!scoped.ok) return { ok: false, reason: scoped.reason };
  return {
    ok: true,
    intent: scoped.intent,
    target: {
      kind: "answer",
      projectId: scoped.projectId,
      chatId: scoped.chatId,
      requestId: scoped.value,
      // The live generation: the stale gate above matched it, and the owner gate refused its absence.
      generation: envelope.generation as number,
      ...(typeof envelope.childId === "string" ? { childId: envelope.childId } : {}),
    },
  };
}

const permissionAnswer = projectBound<"chat/permission-answer">((envelope, ctx) => {
  const answer = authorizeAnswer(envelope, ctx);
  if (!answer.ok) return refuse(answer.reason);
  return intentVerdict(ctx.command, answer.target, answer.intent);
});

const elicitationAnswer = projectBound<"chat/elicitation-answer">((envelope, ctx) => {
  const answer = authorizeAnswer(envelope, ctx);
  if (!answer.ok) return refuse(answer.reason);
  return intentVerdict(ctx.command, answer.target, answer.intent);
});

export const PANEL_INTENT_AUTHORIZERS = {
  "welcome/click": welcomeClick,
  "consent/accept": consentAnswer,
  "consent/decline": consentAnswer,
  "webview/ready": webviewReady,
  "chat/draft": chatPanelIntent,
  "chat/attach-client-file": chatPanelIntent,
  "chat/attach-paste-image": chatPanelIntent,
  "chat/attach-paste-uri": chatPanelIntent,
  "chat/attach-remove": chatPanelIntent,
  "chat/queue-remove": chatPanelIntent,
  "chat/queue-clear": chatPanelIntent,
  "chat/queue-resume": chatPanelIntent,
  "chat/queue-update": chatPanelIntent,
  "chat/queue-send": chatPanelIntent,
  "chat/limit-continue": chatPanelIntent,
  "chat/limit-dismiss": chatPanelIntent,
  "chat/limit-auto": chatPanelIntent,
  "chat/queue-show": chatPanelIntent,
  "chat/prompts": chatPanelIntent,
  "chat/list-files": chatPanelIntent,
  "chat/saved-prompts": chatPanelIntent,
  "chat/saved-prompt-set": chatPanelIntent,
  "chat/saved-prompt-remove": chatPanelIntent,
  "chat/continue-options": chatPanelIntent,
  "chat/continue-with": chatPanelIntent,
  "chat/option-select": chatPanelIntent,
  "chat/option-favorite": chatPanelIntent,
  "chat/anchor": chatPanelIntent,
  "chat/send": chatPanelIntent,
  "tool/open-location": chatPanelIntent,
  "tool/cancel-item": chatPanelIntent,
  "chat/fork": chatPanelIntent,
  "chat/rewind": chatPanelIntent,
  "chat/stop": chatPanelIntent,
  "chat/close-stop": chatPanelIntent,
  "chat/close-keep": chatPanelIntent,
  "chat/cancel-load": chatPanelIntent,
  "directed/open": directedOpen,
  "child/select": childSelect,
  "child/cancel-work": childCancelWork,
  "chat/auth-pick": chatAuthIntent,
  "chat/auth-cancel": chatAuthIntent,
  "chat/auth-sign-in": chatAuthIntent,
  "chat/auth-sign-out": chatAuthIntent,
  "chat/reconnect": chatRecoveryIntent,
  "recovery/retry": chatRecoveryIntent,
  "recovery/new-session": chatRecoveryIntent,
  "recovery/new-session-confirm": chatRecoveryIntent,
  "recovery/new-session-cancel": chatRecoveryIntent,
  "recovery/restart-request": chatRecoveryIntent,
  "recovery/restart-confirm": chatRecoveryIntent,
  "recovery/restart-cancel": chatRecoveryIntent,
  "chat/cancel-turn": cancelTurn,
  "chat/permission-answer": permissionAnswer,
  "chat/elicitation-answer": elicitationAnswer,
};
