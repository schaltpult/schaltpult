// 8F8: the shell command bridge out of main.ts. The moved bodies are the
// pre-split text; only module-scope reads became `ctx.*`. No module-scope
// mutable state.

import type { Emitter } from "../../util/emitter.js";
import type { BrowserActions } from "../browserActions.js";
import { capturedOfflineFrame } from "../capturedOffline.js";
import { capturedCopyFailedKey, capturedRefusedKey, raiseCapturedCopyOutcome, raiseCapturedRefused } from "../../messages/refusalMessages.js";
import type { PendingAuthority } from "./attentionFeature.js";
import { mintActionId, rememberPendingAction } from "../resumeToken.js";
import { isShellLocalCommand } from "../shellLocalIntents.js";
import type { ShellController } from "../shell.js";
import type { LocalDraft } from "../resumeInstall.js";
import {
  localDeliveryKey,
  raiseDeliveryNotAccepted,
  type StatusSink,
} from "../../messages/deliveryMessages.js";
import type { ProjectSelection, ViewSessionState } from "../viewSessionState.js";

/** The wire surface the bridge needs from one socket. */
export type CommandSocket = {
  readonly readyState: number;
  send(data: string): void;
};

/** Reassigned shell state is read through functions so the call site sees the
 * live value. The receipt/composer pair and the answer-authority set stay in
 * their features; main passes the two callbacks that reach them. */
export type CommandBridgeCtx = {
  readonly shell: Pick<ShellController, "drawerKey">;
  /** The browser's own keyed messages (4C). */
  readonly localStatus: StatusSink;
  readonly pendingAuthority: Map<string, PendingAuthority>;
  readonly localDraft: Pick<LocalDraft, "edited">;
  readonly browserActions: Pick<BrowserActions, "openSafeLink">;
  readonly bridge: Pick<Emitter<[unknown]>, "emit">;
  readonly sessionStorage: Storage;
  socket(): CommandSocket | undefined;
  
  readonly session: Pick<ViewSessionState, "selection" | "currentChatId" | "currentChildId">;ownTabId(): string | undefined;
  noteSend(chatId: string | undefined, actionId: string, text: string | undefined): void;
  noteOwnAnswer(message: Record<string, unknown>): void;
  openSettingsDrawer(): void;
  /** Resolve `tool/open-location` locally and open the Files panel. */
  openLocation(message: Record<string, unknown>): void;
  /** Persist the user's display-mode cycle in the browser shell. */
  cycleDisplayMode(raw: Record<string, unknown>): void;
  /** A `welcome/click` that never reached an open socket: release the pending
   * launcher start and reopen the launcher with the connection-lost reason. */
  refuseOfflineLauncherStart(): void;
  /** A `settings/save` or `settings/remove` that never reached an open socket:
   * release its in-flight key and pending mutation and report the refusal. */
  settingsRefusedOffline(message: Record<string, unknown>): void;
};

export type CommandBridge = {
  postToHost(message: Record<string, unknown>): void;
  deliverLocal(message: Record<string, unknown>): void;
};

export function createCommandBridge(ctx: CommandBridgeCtx): CommandBridge {
  const shell = ctx.shell;

  function postToHost(message: Record<string, unknown>): void {
    if (message.command === "chat/open-inactivity-settings") {
      if (message.chatId === ctx.session.currentChatId && shell.drawerKey() !== "settings") ctx.openSettingsDrawer();
      return;
    }
    // The shell is the display-mode host: it persists the cycle and re-seeds
    // the mount itself; the command never becomes a server command.
    if (message.command === "ui/display-mode") {
      ctx.cycleDisplayMode(message);
      return;
    }
    // The browser owns stored-location opens from its page-held records; the
    // intent never becomes a server command here.
    if (message.command === "tool/open-location") {
      ctx.openLocation(message);
      return;
    }
    // The VSIX host consumes these view-only signals in-process; the browser
    // shell has no counterpart, so they never become server commands.
    if (isShellLocalCommand(message.command)) return;
    // The shared renderer keeps its transcript intents for VSIX parity.
    // Only this standalone host translates them into authority-validated
    // captured-body commands carrying bounded ids; no path or body text is sent.
    if (message.command === "tool/copy-raw") {
      message = { command: "captured/body", chatId: message.chatId, toolCallId: message.toolCallId, field: message.field };
    } else if (message.command === "tool/review-diff") {
      message = { command: "captured/body", chatId: message.chatId, toolCallId: message.toolCallId, diffIndex: message.diffIndex };
    }
    if (typeof message.command === "string" && message.command.startsWith("captured/")) {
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
      return;
    }
    // Pre-socket local effects, keyed by command; they run before the socket check.
    preSocketEffects.get(String(message.command))?.(message);
    const socket = ctx.socket();
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      refuseOffline(message);
      return;
    }
    // Explicit project authority rides every intent; the host validates it
    // against live membership — never a browser-supplied focus.
    const selection = ctx.session.selection;
    const withAuthority: Record<string, unknown> =
      selection.kind === "present" ? { ...message, projectId: selection.projectId } : { ...message };
    // Each send attempt carries a client-minted action id — acceptance
    // identity is per action, never per text (identical texts stay distinct).
    // The id is minted here and only the id is stored, so a resumed
    // tab can look the receipt up without ever holding the text.
    postSocketEnrichers.get(String(message.command))?.(message, withAuthority, selection);
    ctx.noteOwnAnswer(withAuthority);
    socket.send(JSON.stringify(withAuthority));
  }

  /** The URL-open intent consumed inside the click gesture (see postToHost). */
  function openUrlFromGesture(message: Record<string, unknown>): void {
    const chatId = message.chatId;
    const interactionId = message.interactionId;
    if (typeof chatId !== "string" || typeof interactionId !== "string") return;
    const ws = ctx.socket();
    const authority = ctx.pendingAuthority.get(chatId);
    const target = authority?.urlCards.get(interactionId);
    if (ws === undefined || ws.readyState !== WebSocket.OPEN || authority === undefined || target === undefined || !target.openable) {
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
      command: "chat/url-open-result",
      ...(selection.kind === "present" ? { projectId: selection.projectId } : {}),
      chatId,
      interactionId,
      ...(childId !== undefined ? { childId } : {}),
      outcome: opened ? "opened" : "blocked",
      generation: authority.generation,
      ...(opened ? {} : { reason: "blocked-by-browser" }),
    };
    ctx.noteOwnAnswer(urlFrame);
    ws.send(JSON.stringify(urlFrame));
    return;
  }

  /** The local answers for a command that never reached an open socket. */
  function refuseOffline(message: Record<string, unknown>): void {
    // A launcher start is answered by the launcher feature: it releases the
    // pending start and reopens the same pre-start launcher with its reason.
    if (message.command === "welcome/click") ctx.refuseOfflineLauncherStart();
    // A settings write dropped for a non-OPEN socket is answered locally so
    // its key never stays in flight and the drawer can report the refusal.
    if (message.command === "settings/save" || message.command === "settings/remove") {
      ctx.settingsRefusedOffline(message);
    }
    // The shared composer is read-only until the host answers its
    // send; a send that never reached an open socket is refused locally so the
    // composer is released with its text intact.
    if (message.command === "chat/send" && typeof message.chatId === "string") {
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
    // the row never stays at `Copy…` / `Loading captured diff…`.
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
        if (localFrame.t === "captured/refused") {
          const diffIndex = localFrame.diffIndex;
          const field = localFrame.field;
          const side = typeof diffIndex === "number"
            ? { kind: "diff" as const, diffIndex }
            : { kind: "raw" as const, field: field === "output" ? "output" as const : "input" as const };
          raiseCapturedRefused(ctx.localStatus, {
            chatId,
            toolCallId,
            side,
            reason: "unavailable",
            ...(childId !== undefined ? { childId } : {}),
          });
        } else if (localFrame.t === "captured/copy-outcome") {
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
  }

  /** A composer edit is recorded locally even while the socket is down. */
  function recordLocalDraft(message: Record<string, unknown>): void {
    if (typeof message.chatId === "string" && typeof message.text === "string") {
      ctx.localDraft.edited(message.chatId, message.text);
    }
  }

  function retireDeliverySentence(message: Record<string, unknown>): void {
    if (typeof message.chatId === "string") {
      ctx.localStatus.clear(localDeliveryKey(message.chatId));
    }
  }

  function retireCapturedRefusal(message: Record<string, unknown>): void {
    if (typeof message.chatId === "string" && typeof message.toolCallId === "string") {
      const diffIndex = message.diffIndex;
      if (typeof diffIndex === "number") {
        ctx.localStatus.clear(capturedRefusedKey(message.chatId, message.toolCallId, { kind: "diff", diffIndex }));
      } else {
        const field = message.field === "output" ? "output" as const : "input" as const;
        ctx.localStatus.clear(capturedCopyFailedKey(message.chatId, message.toolCallId, field));
      }
    }
  }

  const preSocketEffects = new Map<string, (message: Record<string, unknown>) => void>([
    ["chat/draft", recordLocalDraft],
    ["chat/send", retireDeliverySentence],
    ["captured/body", retireCapturedRefusal],
    ["captured/copy", retireCapturedRefusal],
  ]);

  function enrichSend(message: Record<string, unknown>, withAuthority: Record<string, unknown>, selection: ProjectSelection): void {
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
      typeof chatId === "string" ? chatId : undefined,
      actionId,
      typeof message.text === "string" ? message.text : undefined,
    );
  }

  function enrichAnswer(message: Record<string, unknown>, withAuthority: Record<string, unknown>): void {
    const authority = ctx.pendingAuthority.get(withAuthority.chatId as string);
    const requestId = typeof message.interactionId === "string" ? authority?.requestIds.get(message.interactionId) : undefined;
    if (authority !== undefined && requestId !== undefined) {
      withAuthority.requestId = requestId;
      withAuthority.generation = authority.generation;
    }
    // The typed original owner includes the child id whenever
    // the card names one — the host refuses a root-shaped answer for it.
    if (withAuthority.childId === undefined && typeof message.interactionId === "string") {
      const childId = authority?.childIds.get(message.interactionId);
      if (childId !== undefined) withAuthority.childId = childId;
    }
  }

  const postSocketEnrichers = new Map<string, (message: Record<string, unknown>, withAuthority: Record<string, unknown>, selection: ProjectSelection) => void>([
    ["chat/send", enrichSend],
    ["chat/permission-answer", enrichAnswer],
    ["chat/elicitation-answer", enrichAnswer],
  ]);

  /** Deliver a host-shaped message to the mounted renderer without a
   * server round-trip (the local URL-open failure path). */
  function deliverLocal(message: Record<string, unknown>): void {
    ctx.bridge.emit(message);
  }

  return { postToHost, deliverLocal };
}