// 8F2: the stop surfaces, stop rendering and stop frames out of main.ts.
// The moved bodies are the pre-split text; only module-scope reads became
// `ctx.*`. No module-scope mutable state.

import { messageText } from "../../messages/catalog.js";
import type { ChatDisplay } from "../../client/ackGate.js";
import { framesOf, type ShellFrameHandler } from "../../client/frameHandler.js";
import type { ShellController } from "../shell.js";
import { STOP_BYTES_UNAVAILABLE_SENTENCE } from "../uploadCopy.js";
import { isObjectLike } from "../../util/guards.js";
import type { ViewSessionState } from "../../client/viewSessionState.js";
/** Reassigned shell state is read through functions so the call site sees the
 * live value; the two receipt helpers stay in main until 8F6 and are passed
 * through. `stoppedChatId`/`recoveredRecordId` are shared with failed work and
 * the socket, which reads through `stoppedChatId()` and resets through
 * `resetForChat()`. */
export type StopFeatureCtx = {
  readonly shell: ShellController;
  
  readonly session: Pick<ViewSessionState, "currentChatId" | "currentChildId">;applyShellSelection(): void;
  forgetDisplayedChild(): void;
  setDisplay(state: ChatDisplay): void;
  clearStoredChat(): void;
  clearLoadingConversation(): void;
  postToHost(message: Record<string, unknown>): void;
  /** The failed-work view's announcer; stop is created first, so main passes a
   * forwarder and the call lands after both features exist. */
  announce(text: string): void;
  endReceiptOwner(chatId: string | undefined): void;
  /** Drop the ended chat's page-side tool records. */
  forgetChat(chatId: string): void;
  installed(): void;
  retireChatView(): void;
  resumeEndedTitle(): string | undefined;
};

export type StopFeature = {
  mount(): void;
  handleMessage(message: Record<string, unknown>): void;
  readonly frames: ReadonlyMap<string, ShellFrameHandler>;
  stoppedChatId(): string | undefined;
  stoppedWorkHasAction(): boolean;
  readonly stoppedWork: HTMLElement;
  readonly stopEnded: HTMLElement;
  readonly stopExpired: HTMLElement;
  renderRecovered(message: Record<string, unknown>): void;
  /** A host-confirmed presentation of a live root: forget the stopped chat and
   * the recovery-owned record. */
  resetForChat(): void;
  /** The stop half of main's reconnect transient reset. */
  resetTransient(): void;
  /** A host-confirmed presentation of a chat; `undefined` when no chat is
   * presented. An open card for another chat is withdrawn with a keep. */
  onChatPresented(chatId: string | undefined): void;
};

export function createStopFeature(ctx: StopFeatureCtx): StopFeature {
  const shell = ctx.shell;

  const stopDecision = document.createElement("section");
  stopDecision.id = "stop-decision";
  stopDecision.hidden = true;
  /** The control that opened the confirmation; the reconnect reset
   * restores focus to it while it is still connected. */
  let stopDecisionOpener: HTMLElement | undefined;

  const stoppedWork = document.createElement("section");
  stoppedWork.id = "stopped-work";
  stoppedWork.hidden = true;

  const stopEnded = document.createElement("p");
  stopEnded.id = "stop-ended";
  stopEnded.hidden = true;
  stopEnded.textContent = "This conversation was stopped.";

  const stopExpired = document.createElement("p");
  stopExpired.id = "stop-expired";
  stopExpired.hidden = true;

  /** The stopped chat whose failed rows stay reachable on the stopped surface. */
  let stoppedChatId: string | undefined;
  /** The retained-work record rendered from a recovery, for the discard copy. */
  let recoveredRecordId: string | undefined;

  function mount(): void {
    // The stop surfaces precede the rejected slot.
    shell.regions.chatBody.insertBefore(stopDecision, shell.regions.rejectedWork);
    shell.regions.chatBody.insertBefore(stoppedWork, shell.regions.rejectedWork);
    shell.regions.chatBody.insertBefore(stopEnded, shell.regions.chatMount);
    // The resumed-ended surface sits immediately after the
    // inherited stopped sentence, never before the rejected slot.
    stopEnded.after(shell.regions.resumeEnded);
    shell.regions.chatBody.insertBefore(stopExpired, shell.regions.chatMount);
  }

  function hideStopDecision(): void {
    stopDecision.hidden = true;
    stopDecision.replaceChildren();
    delete stopDecision.dataset.chatId;
  }

  /** Withdraw an open card for a chat that is no longer presented. */
  function onChatPresented(chatId: string | undefined): void {
    if (stopDecision.hidden) return;
    const decisionChatId = stopDecision.dataset.chatId;
    if (decisionChatId === undefined || decisionChatId === chatId) return;
    hideStopDecision();
    if (decisionChatId !== "") ctx.postToHost({ command: "chat/close-keep", chatId: decisionChatId });
  }

  /** The ended chat's own card needs no intent; another chat's card is
   * withdrawn because the ended surface presents no chat. */
  function hideDecisionForEndedChat(endedChatId: string | undefined): void {
    if (stopDecision.hidden) return;
    const decisionChatId = stopDecision.dataset.chatId;
    hideStopDecision();
    if (endedChatId !== undefined && decisionChatId !== undefined && decisionChatId !== "" && decisionChatId !== endedChatId) {
      ctx.postToHost({ command: "chat/close-keep", chatId: decisionChatId });
    }
  }

  /** The stop half of the reconnect reset — close the
   * transient confirmation with no intent, no copy and no announcement. */
  function resetTransient(): void {
    if (!stopDecision.hidden) {
      const hadFocus = stopDecision.contains(document.activeElement);
      const opener = stopDecisionOpener;
      hideStopDecision();
      if (hadFocus) {
        const target = opener !== undefined && opener.isConnected ? opener : document.getElementById("new-conversation");
        target?.focus();
      }
    }
  }

  /** Hide the retained-work section only when it holds nothing the
   * user can still act on — starting another conversation must not strand it. */
  function stoppedWorkHasAction(): boolean {
    return stoppedWork.querySelector(
      "[data-role='stopped-recover'], [data-role='stopped-discard'], [data-role='stopped-text'], [data-role='stopped-overwrite'], [data-role='stopped-unconfirmed']",
    ) !== null;
  }

  function renderStopDecision(message: Record<string, unknown>): void {
    const chatId = typeof message.chatId === "string" ? message.chatId : "";
    const lines = Array.isArray(message.consequences) ? message.consequences.filter((line): line is string => typeof line === "string") : [];
    stopExpired.hidden = true;
    stopDecisionOpener = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    stopDecision.replaceChildren();
    stopDecision.dataset.chatId = chatId;
    const heading = document.createElement("p");
    heading.textContent = "Stop this conversation?";
    const list = document.createElement("ul");
    for (const line of lines) {
      const item = document.createElement("li");
      item.textContent = line;
      list.append(item);
    }
    const confirm = document.createElement("button");
    confirm.type = "button";
    confirm.dataset.role = "stop-confirm";
    confirm.textContent = "Stop & close";
    confirm.addEventListener("click", () => {
      hideStopDecision();
      ctx.postToHost({ command: "chat/close-stop", chatId });
    });
    const keep = document.createElement("button");
    keep.type = "button";
    keep.dataset.role = "stop-keep";
    keep.textContent = "Keep";
    keep.addEventListener("click", () => {
      hideStopDecision();
      ctx.postToHost({ command: "chat/close-keep", chatId });
    });
    stopDecision.append(heading, list, confirm, keep);
    stopDecision.hidden = false;
  }

  function clearComposerText(): void {
    const input = document.querySelector<HTMLTextAreaElement>("[data-role='composer-input']");
    if (input) input.value = "";
  }

  function renderStopped(message: Record<string, unknown>): void {
    const recordId = typeof message.recordId === "string" ? message.recordId : "";
    stoppedChatId = typeof message.chatId === "string" ? message.chatId : undefined;
    const draft = isObjectLike(message.draft) ? message.draft : { kind: "absent" };
    stoppedWork.replaceChildren();
    stoppedWork.hidden = false;
    ctx.forgetDisplayedChild();
    ctx.session.currentChatId = undefined;
    ctx.session.currentChildId = undefined;
    ctx.applyShellSelection();
    const heading = document.createElement("p");
    heading.textContent = "Conversation stopped.";
    const summary = document.createElement("p");
    summary.dataset.role = "stopped-summary";
    const transcriptItems = typeof message.transcriptItems === "number" ? message.transcriptItems : 0;
    summary.textContent = draft.kind === "present"
      ? `Unsent text is retained privately in this tab (${transcriptItems} transcript item(s) kept).`
      : `No unsent text was retained (${transcriptItems} transcript item(s) kept).`;
    stoppedWork.append(heading, summary);
    const empty = document.createElement("p");
    empty.dataset.role = "stopped-empty";
    empty.hidden = draft.kind !== "absent";
    empty.textContent = "No retained text.";
    stoppedWork.append(empty);
    if (recordId === "" || draft.kind !== "present") return;
    const recover = document.createElement("button");
    recover.type = "button";
    recover.dataset.role = "stopped-recover";
    recover.textContent = "Recover retained text";
    recover.addEventListener("click", () => ctx.postToHost({ command: "stop/recover", recordId }));
    const discard = document.createElement("button");
    discard.type = "button";
    discard.dataset.role = "stopped-discard";
    discard.textContent = "Discard retained text";
    discard.addEventListener("click", () => ctx.postToHost({ command: "stop/discard", recordId }));
    stoppedWork.append(recover, discard);
  }

  function renderRecovered(message: Record<string, unknown>): void {
    const text = typeof message.text === "string" ? message.text : "";
    const recordId = typeof message.recordId === "string" ? message.recordId : "";
    stoppedWork.querySelectorAll("[data-role='stopped-text'], [data-role='stopped-recover'], [data-role='stopped-discard'], [data-role='stopped-overwrite'], [data-role='stopped-hint']").forEach(el => el.remove());
    stoppedWork.hidden = false;
    const hint = document.createElement("p");
    hint.dataset.role = "stopped-hint";
    hint.textContent = "Retained work — edit or copy it here. It is never sent, restarted or transferred.";
    const area = document.createElement("textarea");
    area.dataset.role = "stopped-text";
    area.value = text;
    stoppedWork.append(hint, area);
    if (recordId !== "") {
      // The inherited control, bound to the new record.
      recoveredRecordId = recordId;
      const discard = document.createElement("button");
      discard.type = "button";
      discard.dataset.role = "stopped-discard";
      discard.textContent = "Discard retained text";
      discard.addEventListener("click", () => ctx.postToHost({ command: "stop/discard", recordId }));
      stoppedWork.append(discard);
    }
  }

  function handleStopMessage(message: Record<string, unknown>): void {
    switch (message.t) {
      case "stop/decision":
        renderStopDecision(message);
        return;
      case "stop/stopped": {
        const chatId = typeof message.chatId === "string" && message.chatId.length > 0
          ? message.chatId
          : ctx.session.currentChatId;
        hideDecisionForEndedChat(chatId);
        clearComposerText();
        // The stopped chat is gone for good — a refresh must offer the launcher,
        // never attempt to re-present a retired conversation.
        ctx.clearStoredChat();
        renderStopped(message);
        ctx.setDisplay("stopped");
        ctx.retireChatView();
        // The stopped surface replaces the chat; the pending-switch line is stale.
        ctx.clearLoadingConversation();
        // A root that ended while this tab was away keeps its title
        // in the head, even though no root is presented any more.
        const endedTitle = ctx.resumeEndedTitle();
        if (!shell.regions.resumeEnded.hidden && endedTitle !== undefined) {
          shell.setSelection(undefined, endedTitle);
        }
        ctx.endReceiptOwner(typeof message.chatId === "string" ? message.chatId : ctx.session.currentChatId);
        if (chatId !== undefined) ctx.forgetChat(chatId);
        ctx.installed();
        return;
      }
      case "stop/ended": {
        const chatId = typeof message.chatId === "string" && message.chatId.length > 0 ? message.chatId : undefined;
        hideDecisionForEndedChat(chatId);
        clearComposerText();
        ctx.clearStoredChat();
        stopExpired.hidden = true;
        ctx.forgetDisplayedChild();
        ctx.session.currentChatId = undefined;
        ctx.session.currentChildId = undefined;
        stoppedChatId = typeof message.chatId === "string" ? message.chatId : stoppedChatId;
        ctx.applyShellSelection();
        stopEnded.hidden = false;
        ctx.setDisplay("stopped");
        ctx.retireChatView();
        ctx.clearLoadingConversation();
        ctx.endReceiptOwner(typeof message.chatId === "string" ? message.chatId : undefined);
        if (chatId !== undefined) ctx.forgetChat(chatId);
        ctx.installed();
        return;
      }
      case "stop/decision-expired": {
        hideStopDecision();
        stopExpired.hidden = false;
        stopExpired.textContent = "Nothing was pending; the conversation is still running.";
        return;
      }
      case "stop/recovered":
        renderRecovered(message);
        return;
      case "stop/bytes-unavailable":
        ctx.announce(STOP_BYTES_UNAVAILABLE_SENTENCE);
        return;
      case "stop/conflict": {
        const recordId = typeof message.recordId === "string" ? message.recordId : "";
        stoppedWork.querySelectorAll("[data-role='stopped-overwrite']").forEach(el => el.remove());
        const replace = document.createElement("button");
        replace.type = "button";
        replace.dataset.role = "stopped-overwrite";
        replace.textContent = "Replace the newer draft";
        replace.addEventListener("click", () => ctx.postToHost({ command: "stop/recover", recordId, resolution: "overwrite" }));
        stoppedWork.append(replace);
        return;
      }
      case "stop/no-work":
      case "stop/discarded": {
        const recordId = typeof message.recordId === "string" ? message.recordId : "";
        stoppedWork.querySelectorAll("[data-role='stopped-text'], [data-role='stopped-recover'], [data-role='stopped-discard'], [data-role='stopped-overwrite'], [data-role='stopped-hint']").forEach(el => el.remove());
        const empty = stoppedWork.querySelector<HTMLElement>("[data-role='stopped-empty']");
        if (empty) empty.hidden = false;
        // Only the record a recovery created gets
        // the retained-work discard sentence; inherited retained work stays
        // silent, exactly as shipped.
        if (recordId !== "" && recordId === recoveredRecordId) {
          recoveredRecordId = undefined;
          ctx.announce("Discarded this tab's retained unsent work.");
          const next = stoppedWork.querySelector<HTMLElement>("button") ?? document.getElementById("new-conversation");
          next?.focus();
        }
        return;
      }
      case "stop/unconfirmed": {
        const reason = typeof message.reason === "string" ? message.reason : "unknown";
        stoppedWork.querySelectorAll("[data-role='stopped-unconfirmed']").forEach(el => el.remove());
        const failure = document.createElement("p");
        failure.dataset.role = "stopped-unconfirmed";
        failure.textContent = messageText("stop.unconfirmed", { reason });
        stoppedWork.append(failure);
        return;
      }
      default:
        return;
    }
  }

  function resetForChat(): void {
    stoppedChatId = undefined;
    recoveredRecordId = undefined;
  }

  const frames: ReadonlyMap<string, ShellFrameHandler> = framesOf(
    "early",
    handleStopMessage,
    [
      "stop/decision",
      "stop/stopped",
      "stop/ended",
      "stop/decision-expired",
      "stop/recovered",
      "stop/bytes-unavailable",
      "stop/conflict",
      "stop/no-work",
      "stop/discarded",
      "stop/unconfirmed",
    ],
  );

  return {
    mount,
    handleMessage: handleStopMessage,
    frames,
    stoppedChatId: () => stoppedChatId,
    stoppedWorkHasAction,
    stoppedWork,
    stopEnded,
    stopExpired,
    renderRecovered,
    resetForChat,
    resetTransient,
    onChatPresented,
  };
}
