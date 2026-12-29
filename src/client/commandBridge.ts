// 8F8: the shell command bridge out of main.ts. The moved bodies are the
// pre-split text; only module-scope reads became `ctx.*`. No module-scope
// mutable state.

import type { ClientCommand } from "../wire/clientCommands.js";
import type { HostMessage } from "../wire/protocol.js";
import { APP_RESET_ALL_COMMAND, type AppResetAllCommand } from "../wire/resetPhrase.js";
import type { Emitter } from "../util/emitter.js";
import { capturedOfflineFrame } from "./capturedOffline.js";
import { capturedCopyFailedKey, raiseCapturedCopyOutcome } from "../messages/refusalMessages.js";
import type { PendingAuthority } from "./answerAuthority.js";
import { mintActionId, rememberPendingAction } from "./resumeToken.js";
import { isShellLocalCommand } from "./shellLocalIntents.js";
import { SOCKET_OPEN, type ClientSocket, type KeyValueStore } from "./ports.js";
import type { LocalDraft } from "./resumeInstall.js";
import {
  localDeliveryKey,
  raiseDeliveryNotAccepted,
  type StatusSink,
} from "../messages/deliveryMessages.js";
import type { ProjectSelection, ViewSessionState } from "./viewSessionState.js";

export type CommandSocket = Pick<ClientSocket, "readyState" | "send">;

/** The host frames this shell synthesises without a server round trip (the
 * local answers delivered to the mounted renderer). */
export type LocalHostMessage = Extract<HostMessage, {
  t: "submission-state" | "attachments-unavailable" | "url-open-result"
    | "captured/refused" | "captured/copy-outcome" | "draft-recovered" | "display-defaults";
}>;

/** Reassigned shell state is read through functions so the call site sees the
 * live value. The receipt/composer pair and the answer-authority set stay in
 * their features; main passes the two callbacks that reach them. */
export type CommandBridgeCtx = {
  /** The open side panel, if the host has any. */
  readonly shell?: { drawerKey(): string | undefined };
  /** The browser's own keyed messages (4C). */
  readonly localStatus: StatusSink;
  readonly pendingAuthority: Map<string, PendingAuthority>;
  readonly localDraft: Pick<LocalDraft, "edited">;
  readonly browserActions: { openSafeLink(url: string): string };
  readonly bridge: Pick<Emitter<[unknown]>, "emit">;
  readonly sessionStorage: KeyValueStore;
  socket(): CommandSocket | undefined;
  readonly session: Pick<ViewSessionState, "selection" | "currentChatId" | "currentChildId">;
  ownTabId(): string | undefined;
  noteSend(chatId: string | undefined, actionId: string, text: string | undefined): void;
  noteOwnAnswer?(message: Record<string, unknown>): void;
  openSettingsDrawer?(): void;
  /** Resolve `tool/open-location` locally and open the Files panel. */
  openLocation?(message: Record<string, unknown>): void;
  /** Persist the user's display-mode cycle in the browser shell. */
  cycleDisplayMode?(raw: Record<string, unknown>): void;
  /** A `welcome/click` that never reached an open socket: release the pending
   * launcher start and reopen the launcher with the connection-lost reason. */
  refuseOfflineLauncherStart(): void;
  /** A `settings/save` or `settings/remove` that never reached an open socket:
   * release its in-flight key and pending mutation and report the refusal. */
  settingsRefusedOffline?(message: Record<string, unknown>): void;
};

export type CommandBridge = {
  /** False when the socket was not open and the command never left. */
  postToHost(message: ClientCommand | AppResetAllCommand): boolean;
  deliverLocal(message: LocalHostMessage): void;
};

type CommandName = ClientCommand["command"];
type CommandOf<C extends CommandName> = Extract<ClientCommand, { command: C }>;
/** The fields the shell adds to an outgoing command. */
type OutgoingExtras = {
  tabId?: string;
  childId?: string;
  projectId?: string;
  actionId?: string;
  requestId?: string | number;
  generation?: number;
};
type OutgoingOf<C extends CommandName> = CommandOf<C> & OutgoingExtras;
/** The same union shape as ClientCommand, carrying the shell-added fields. */
type OutgoingCommand = { [C in CommandName]: OutgoingOf<C> }[CommandName];

type EarlyHandler<C extends CommandName> = (message: CommandOf<C>) => void;
type PreSocketHandler<C extends CommandName> = (message: OutgoingOf<C>) => void;
type PostSocketHandler<C extends CommandName> = (
  message: OutgoingOf<C>,
  withAuthority: OutgoingCommand,
  selection: ProjectSelection,
) => void;

export function createCommandBridge(ctx: CommandBridgeCtx): CommandBridge {
  /** The URL-open intent consumed inside the click gesture (see postToHost). */
  function openUrlFromGesture(message: CommandOf<"chat/url-open">): void {
    const { chatId, interactionId } = message;
    const ws = ctx.socket();
    const authority = ctx.pendingAuthority.get(chatId);
    const target = authority?.urlCards.get(interactionId);
    if (ws === undefined || ws.readyState !== SOCKET_OPEN || authority === undefined || target === undefined || !target.openable) {
      deliverLocal({
        t: "url-open-result", chatId, interactionId, ok: false,
        reason: "This link can no longer be opened from this tab.",
      });
      return;
    }
    // The shared opener keeps the http/https allowlist, the gesture,
    // the null-handle check and the opener severing (no noopener token — it
    // would make blocked detection impossible).
    const opened = ctx.browserActions.openSafeLink(target.url) === "opened";
    if (!opened) {
      deliverLocal({
        t: "url-open-result", chatId, interactionId, ok: false,
        reason: "The browser blocked the new tab.",
      });
    }
    // Typed, URL-free result: a bounded code only. Blocked never accepts.
    const childId = authority.childIds.get(interactionId);
    const selection = ctx.session.selection;
    const urlFrame = {
      command: "chat/url-open-result" as const,
      ...(selection.kind === "present" ? { projectId: selection.projectId } : {}),
      chatId,
      interactionId,
      ...(childId !== undefined ? { childId } : {}),
      outcome: opened ? "opened" as const : "blocked" as const,
      generation: authority.generation,
      ...(opened ? {} : { reason: "blocked-by-browser" }),
    };
    ctx.noteOwnAnswer?.(urlFrame);
    ws.send(JSON.stringify(urlFrame));
  }

  /** A composer edit is recorded locally even while the socket is down. */
  function recordLocalDraft(message: CommandOf<"chat/draft">): void {
    ctx.localDraft.edited(message.chatId, message.text);
  }

  function retireDeliverySentence(message: CommandOf<"chat/send">): void {
    ctx.localStatus.clear(localDeliveryKey(message.chatId));
  }

  function retireCapturedRefusal(message: CommandOf<"captured/body"> | CommandOf<"captured/copy">): void {
    ctx.localStatus.clear(capturedCopyFailedKey(message.chatId, message.toolCallId, message.field));
  }

  /** The local answers for a command that never reached an open socket. */
  function refuseOffline(message: OutgoingCommand): void {
    // A launcher start is answered by the launcher feature: it releases the
    // pending start and reopens the same pre-start launcher with its reason.
    if (message.command === "welcome/click") ctx.refuseOfflineLauncherStart();
    // A settings write dropped for a non-OPEN socket is answered locally so
    // its key never stays in flight and the drawer can report the refusal.
    if (message.command === "settings/save" || message.command === "settings/remove") {
      ctx.settingsRefusedOffline?.(message);
    }
    // The shared composer is read-only until the host answers its
    // send; a send that never reached an open socket is refused locally so the
    // composer is released with its text intact.
    if (message.command === "chat/send") {
      deliverLocal({ t: "submission-state", chatId: message.chatId, state: "refused" });
      if (message.chatId === ctx.session.currentChatId) {
        // The send never reached an open socket: browser-only fact (4C).
        const key = localDeliveryKey(message.chatId);
        ctx.localStatus.clear(key);
        raiseDeliveryNotAccepted(ctx.localStatus, key, message.chatId);
      }
    }
    // A captured command dropped for a non-OPEN socket is answered
    // locally with the same fixed failure state a host refusal produces, so
    // the row never stays at `Copy…`.
    const selection = ctx.session.selection;
    const localFrame = capturedOfflineFrame(message, selection.kind === "present" ? selection.projectId : "");
    if (localFrame !== null) {
      deliverLocal(localFrame);
      // Offline, this browser is the host: the refusal row keeps its state and
      // the same catalog sentence reaches the bar through the local sink (4F).
      const chatId = localFrame.chatId;
      const toolCallId = localFrame.toolCallId;
      if (typeof chatId === "string" && typeof toolCallId === "string") {
        const childId = typeof localFrame.childId === "string" ? localFrame.childId : undefined;
        raiseCapturedCopyOutcome(ctx.localStatus, {
          chatId,
          toolCallId,
          field: localFrame.field === "output" ? "output" : "input",
          outcome: "failed",
          ...(childId !== undefined ? { childId } : {}),
        });
      }
    }
  }

  /** The early host-consumed commands; each ends the post without a socket send. */
  const earlyHandlers: Partial<{ [C in CommandName]: EarlyHandler<C> }> = {
    "chat/open-inactivity-settings": (message: CommandOf<"chat/open-inactivity-settings">) => {
      if (message.chatId === ctx.session.currentChatId && ctx.shell?.drawerKey() !== "settings") ctx.openSettingsDrawer?.();
    },
    // The shell is the display-mode host: it persists the cycle and re-seeds
    // the mount itself; the command never becomes a server command.
    "ui/display-mode": (message: CommandOf<"ui/display-mode">) => {
      ctx.cycleDisplayMode?.(message);
    },
    // The browser owns stored-location opens from its page-held records; the
    // intent never becomes a server command here.
    "tool/open-location": (message: CommandOf<"tool/open-location">) => {
      ctx.openLocation?.(message);
    },
  };

  /** Pre-socket local effects, keyed by exact command; they run before the socket check. */
  const preSocketEffects: Partial<{ [C in CommandName]: PreSocketHandler<C> }> = {
    "chat/draft": recordLocalDraft,
    "chat/send": retireDeliverySentence,
    "captured/body": retireCapturedRefusal,
    "captured/copy": retireCapturedRefusal,
  };

  function enrichSend(message: OutgoingOf<"chat/send">, withAuthority: OutgoingCommand, selection: ProjectSelection): void {
    const actionId = mintActionId();
    withAuthority.actionId = actionId;
    const chatId = message.chatId;
    if (selection.kind === "present" && typeof chatId === "string") {
      rememberPendingAction(ctx.sessionStorage, { projectId: selection.projectId, chatId, actionId });
    }
    // Correlate the renderer's pending send
    // by this id. Memory only — the captured text never reaches storage.
    // A new send starts a fresh receipt episode.
    ctx.noteSend(
      chatId,
      actionId,
      typeof message.text === "string" ? message.text : undefined,
    );
  }

  function enrichAnswer(
    message: OutgoingOf<"chat/permission-answer"> | OutgoingOf<"chat/elicitation-answer">,
    withAuthority: OutgoingCommand,
  ): void {
    const authority = ctx.pendingAuthority.get(message.chatId);
    const requestId = authority?.requestIds.get(message.interactionId);
    if (authority !== undefined && requestId !== undefined) {
      withAuthority.requestId = requestId;
      withAuthority.generation = authority.generation;
    }
    // The typed original owner includes the child id whenever
    // the card names one — the host refuses a root-shaped answer for it.
    if (withAuthority.childId === undefined) {
      const childId = authority?.childIds.get(message.interactionId);
      if (childId !== undefined) withAuthority.childId = childId;
    }
  }

  /** Post-socket enrichments, keyed by exact command; they run before the send. */
  const postSocketEnrichers: Partial<{ [C in CommandName]: PostSocketHandler<C> }> = {
    "chat/send": enrichSend,
    "chat/permission-answer": enrichAnswer,
    "chat/elicitation-answer": enrichAnswer,
  };

  /** Deliver a host-shaped message to the mounted renderer without a
   * server round-trip (the local URL-open failure path). */
  function deliverLocal(message: LocalHostMessage): void {
    ctx.bridge.emit(message);
  }

  function runEarlyHandler<C extends CommandName>(command: CommandOf<C>): boolean {
    const handler = earlyHandlers[command.command];
    if (handler === undefined) return false;
    (handler as EarlyHandler<C>)(command);
    return true;
  }

  function runPreSocketEffect<C extends CommandName>(message: OutgoingOf<C>): void {
    const handler = preSocketEffects[message.command];
    if (handler !== undefined) (handler as PreSocketHandler<C>)(message);
  }

  function runPostSocketEnricher<C extends CommandName>(
    message: OutgoingOf<C>,
    withAuthority: OutgoingCommand,
    selection: ProjectSelection,
  ): void {
    const handler = postSocketEnrichers[message.command];
    if (handler !== undefined) (handler as PostSocketHandler<C>)(message, withAuthority, selection);
  }

  function postToHost(command: ClientCommand | AppResetAllCommand): boolean {
    // The reset intent is connection-level: it carries no project authority.
    if (command.command === APP_RESET_ALL_COMMAND) {
      const socket = ctx.socket();
      if (socket === undefined || socket.readyState !== SOCKET_OPEN) return false;
      socket.send(JSON.stringify({ command: command.command, phrase: command.phrase }));
      return true;
    }
    // The host-consumed commands end here, before any socket work.
    if (runEarlyHandler(command)) return true;
    // The VSIX host consumes these view-only signals in-process; the browser
    // shell has no counterpart, so they never become server commands.
    if (isShellLocalCommand(command.command)) return true;
    let message: OutgoingCommand = command;
    // The shared renderer keeps its transcript intents for VSIX parity.
    // Only this standalone host translates them into authority-validated
    // captured-body commands carrying bounded ids; no path or body text is sent.
    if (message.command === "tool/copy-raw") {
      message = { command: "captured/body", chatId: message.chatId, toolCallId: message.toolCallId, field: message.field };
    }
    if (message.command === "captured/body" || message.command === "captured/copy" || message.command === "captured/copy-result") {
      // The displayed child is the claimed owner. The host
      // re-reads its own displayed scope; this claim only has to match it.
      const ownTabId = ctx.ownTabId();
      if (ownTabId !== undefined) message = { ...message, tabId: ownTabId };
      const currentChildId = ctx.session.currentChildId;
      if (currentChildId !== undefined && message.chatId === ctx.session.currentChatId) {
        message = { ...message, childId: currentChildId };
      }
    }
    // The child viewport report and the child partial-form
    // envelope are per-tab host facts; carry this shell's identity like every
    // other view command and forward them untouched.
    if (message.command === "child/viewport" || message.command === "chat/partial-form") {
      const ownTabId = ctx.ownTabId();
      if (ownTabId !== undefined) message = { ...message, tabId: ownTabId };
    }
    // The URL open runs inside the click gesture, before any
    // socket work. The host URL is already in the last push, so no round-trip
    // consumes the user activation. The bridge consumes the intent: it is never
    // forwarded as a server command.
    if (message.command === "chat/url-open") {
      openUrlFromGesture(message);
      return true;
    }
    runPreSocketEffect(message);
    const socket = ctx.socket();
    if (!socket || socket.readyState !== SOCKET_OPEN) {
      refuseOffline(message);
      return false;
    }
    // Explicit project authority rides every intent; the host validates it
    // against live membership — never a browser-supplied focus.
    const selection = ctx.session.selection;
    const withAuthority: OutgoingCommand =
      selection.kind === "present" ? { ...message, projectId: selection.projectId } : { ...message };
    // Each send attempt carries a client-minted action id — acceptance
    // identity is per action, never per text (identical texts stay distinct).
    // The id is minted here and only the id is stored, so a resumed
    // tab can look the receipt up without ever holding the text.
    runPostSocketEnricher(message, withAuthority, selection);
    ctx.noteOwnAnswer?.(withAuthority);
    socket.send(JSON.stringify(withAuthority));
    return true;
  }

  return { postToHost, deliverLocal };
}
