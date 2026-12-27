// 8F2: the stop surfaces, stop rendering and stop frames out of main.ts.
// The moved bodies are the pre-split text; only module-scope reads became
// `ctx.*`. No module-scope mutable state.

import type { ClientCommand } from "../../wire/clientCommands.js";
import type { ChatDisplay } from "../../client/ackGate.js";
import { framesOf, type ShellFrames } from "../../client/frameHandler.js";
import type { ShellController } from "../shell.js";
import { STOP_BYTES_UNAVAILABLE_SENTENCE } from "../uploadCopy.js";
import type { ServerFrameOf, StopFrame } from "../../wire/standaloneFrames.js";
import type { ViewSessionState } from "../../client/viewSessionState.js";
/** Reassigned shell state is read through functions so the call site sees the
 * live value; the two receipt helpers stay in main until 8F6 and are passed
 * through. `stoppedChatId`/`recoveredRecordId` are shared with failed work and
 * the socket, which reads through `stoppedChatId()` and resets through
 * `resetForChat()`. */
export type StopFeatureCtx = {
  readonly shell: ShellController;
  readonly session: Pick<ViewSessionState, "currentChatId" | "currentChildId">;
  applyShellSelection(): void;
  forgetDisplayedChild(): void;
  setDisplay(state: ChatDisplay): void;
  clearStoredChat(): void;
  clearLoadingConversation(): void;
  postToHost(message: ClientCommand): void;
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
  handleMessage(message: StoppingFrame): void;
  readonly frames: ShellFrames;
  stoppedChatId(): string | undefined;
  /** The field with recovered text, while one is shown. */
  recoveredText(): HTMLElement | null;
  /** A chat takes the place of the ended one. Kept work the user can still act
   * on stays: starting another conversation must not strand it. */
  onChatSurface(): void;
  renderRecovered(work: RecoveredWork): void;
  /** A host-confirmed presentation of a live root: forget the stopped chat and
   * the recovery-owned record. */
  resetForChat(): void;
  /** The stop half of main's reconnect transient reset. */
  resetTransient(): void;
  /** A host-confirmed presentation of a chat; `undefined` when no chat is
   * presented. An open card for another chat is withdrawn with a keep. */
  onChatPresented(chatId: string | undefined): void;
};

/** `recordId` is "" when no record is left to discard. */
export type RecoveredWork = { recordId: string; text: string };

type StoppingFrame = StopFrame | ServerFrameOf<"stop/stopped" | "stop/ended">;

/** The work of the chat that ended here, while the section shows it. */
type StoppedWork = {
  /** Said under "Conversation stopped."; absent for text recovered elsewhere. */
  summary?: string;
  rest:
    | { kind: "none" }
    /** There is text, but no record to act on. */
    | { kind: "unreachable" }
    /** `newerDraft`: the record that would replace a newer draft. */
    | { kind: "retained"; recordId: string; newerDraft?: string }
    | ({ kind: "recovered" } & RecoveredWork);
};

export function createStopFeature(ctx: StopFeatureCtx): StopFeature {
  const shell = ctx.shell;

  const stopDecision = document.createElement("section");
  stopDecision.id = "stop-decision";
  stopDecision.hidden = true;
  /** The open confirmation. `opener` gets the focus back on a reconnect while
   * it is still connected. */
  let decision: { chatId: string; opener: HTMLElement | undefined } | undefined;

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
  let work: StoppedWork | undefined;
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
    decision = undefined;
    stopDecision.hidden = true;
    stopDecision.replaceChildren();
  }

  /** Close the card; `chatId` is the chat that needs no answer to it. */
  function withdrawDecision(chatId: string | undefined): void {
    if (decision === undefined) return;
    const asked = decision.chatId;
    hideStopDecision();
    if (asked !== "" && asked !== chatId) ctx.postToHost({ command: "chat/close-keep", chatId: asked });
  }

  /** Withdraw an open card for a chat that is no longer presented. */
  function onChatPresented(chatId: string | undefined): void {
    if (decision?.chatId !== chatId) withdrawDecision(chatId);
  }

  /** The stop half of the reconnect reset — close the
   * transient confirmation with no intent, no copy and no announcement. */
  function resetTransient(): void {
    if (decision === undefined) return;
    const { opener } = decision;
    const hadFocus = stopDecision.contains(document.activeElement);
    hideStopDecision();
    if (hadFocus) (opener?.isConnected === true ? opener : document.getElementById("new-conversation"))?.focus();
  }

  function paragraph(text: string, role?: string): HTMLElement {
    const line = document.createElement("p");
    if (role !== undefined) line.dataset.role = role;
    line.textContent = text;
    return line;
  }

  function button(text: string, role: string, act: () => void): HTMLButtonElement {
    const control = document.createElement("button");
    control.type = "button";
    control.dataset.role = role;
    control.textContent = text;
    control.addEventListener("click", act);
    return control;
  }

  function renderStopDecision({ chatId, consequences }: ServerFrameOf<"stop/decision">): void {
    stopExpired.hidden = true;
    decision = { chatId, opener: document.activeElement instanceof HTMLElement ? document.activeElement : undefined };
    const list = document.createElement("ul");
    for (const line of consequences) {
      const item = document.createElement("li");
      item.textContent = line;
      list.append(item);
    }
    const answer = (command: "chat/close-stop" | "chat/close-keep") => (): void => {
      hideStopDecision();
      ctx.postToHost({ command, chatId });
    };
    stopDecision.replaceChildren(
      paragraph("Stop this conversation?"),
      list,
      button("Stop & close", "stop-confirm", answer("chat/close-stop")),
      button("Keep", "stop-keep", answer("chat/close-keep")),
    );
    stopDecision.hidden = false;
  }

  /** The whole section from `work`. */
  function showWork(next: StoppedWork): void {
    work = next;
    const { summary, rest } = next;
    const discard = (recordId: string): HTMLElement =>
      button("Discard retained text", "stopped-discard", () => ctx.postToHost({ command: "stop/discard", recordId }));
    stoppedWork.replaceChildren();
    if (summary !== undefined) stoppedWork.append(paragraph("Conversation stopped."), paragraph(summary, "stopped-summary"));
    if (rest.kind === "none") stoppedWork.append(paragraph("No retained text.", "stopped-empty"));
    if (rest.kind === "retained") {
      const { recordId, newerDraft } = rest;
      stoppedWork.append(
        button("Recover retained text", "stopped-recover", () => ctx.postToHost({ command: "stop/recover", recordId })),
        discard(recordId),
      );
      if (newerDraft !== undefined) {
        stoppedWork.append(button("Replace the newer draft", "stopped-overwrite", () =>
          ctx.postToHost({ command: "stop/recover", recordId: newerDraft, resolution: "overwrite" })));
      }
    }
    if (rest.kind === "recovered") {
      const area = document.createElement("textarea");
      area.dataset.role = "stopped-text";
      area.value = rest.text;
      stoppedWork.append(paragraph("Retained work — edit or copy it here. It is never sent, restarted or transferred.", "stopped-hint"), area);
      if (rest.recordId !== "") stoppedWork.append(discard(rest.recordId));
    }
    stoppedWork.hidden = false;
  }

  /** Text the user can still get back, copy or discard. */
  const holdsText = (): boolean => work?.rest.kind === "retained" || work?.rest.kind === "recovered";

  function onChatSurface(): void {
    stopEnded.hidden = true;
    stopExpired.hidden = true;
    stoppedWork.hidden = !holdsText();
  }

  function clearComposerText(): void {
    const input = document.querySelector<HTMLTextAreaElement>("[data-role='composer-input']");
    if (input) input.value = "";
  }

  function renderStopped({ recordId, draft }: ServerFrameOf<"stop/stopped">): void {
    const retained = draft.kind === "present";
    showWork({
      summary: retained ? "Unsent text is retained privately in this tab." : "No unsent text was retained.",
      rest: !retained ? { kind: "none" } : recordId === null ? { kind: "unreachable" } : { kind: "retained", recordId },
    });
  }

  function renderRecovered({ recordId, text }: RecoveredWork): void {
    if (recordId !== "") recoveredRecordId = recordId;
    showWork({ ...work, rest: { kind: "recovered", recordId, text } });
  }

  /** The presented chat is gone for good: a refresh must offer the launcher,
   * never attempt to re-present it. `surface` shows what takes its place. */
  function endPresentedChat(chatId: string, surface: () => void): void {
    // Its own card needs no answer.
    withdrawDecision(chatId);
    clearComposerText();
    ctx.clearStoredChat();
    stopExpired.hidden = true;
    ctx.forgetDisplayedChild();
    ctx.session.currentChatId = undefined;
    ctx.session.currentChildId = undefined;
    stoppedChatId = chatId;
    ctx.applyShellSelection();
    surface();
    ctx.setDisplay("stopped");
    ctx.retireChatView();
    // The stopped surface replaces the chat; the pending-switch line is stale.
    ctx.clearLoadingConversation();
    // A root that ended while this tab was away keeps its title
    // in the head, even though no root is presented any more.
    const endedTitle = ctx.resumeEndedTitle();
    if (!shell.regions.resumeEnded.hidden && endedTitle !== undefined) shell.setSelection(undefined, endedTitle);
    ctx.endReceiptOwner(chatId);
    ctx.forgetChat(chatId);
    ctx.installed();
  }

  function handleStopMessage(message: StoppingFrame): void {
    switch (message.t) {
      case "stop/decision":
        renderStopDecision(message);
        return;
      case "stop/stopped": {
        endPresentedChat(message.chatId, () => { renderStopped(message); });
        return;
      }
      case "stop/ended": {
        endPresentedChat(message.chatId, () => { stopEnded.hidden = false; });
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
        // The recovery it answers came from kept work, which is still offered.
        if (work?.rest.kind === "retained") {
          showWork({ ...work, rest: { ...work.rest, newerDraft: message.recordId } });
        }
        return;
      }
      case "stop/no-work":
      case "stop/discarded": {
        const { recordId } = message;
        if (holdsText()) showWork({ ...work, rest: { kind: "none" } });
        // Only the record a recovery created gets
        // the retained-work discard sentence; inherited retained work stays
        // silent, exactly as shipped.
        if (recordId === recoveredRecordId) {
          recoveredRecordId = undefined;
          ctx.announce("Discarded this tab's retained unsent work.");
          document.getElementById("new-conversation")?.focus();
        }
        return;
      }
      case "stop/unconfirmed":
        // The message bar tells it, with the chat's name.
        return;
      default:
        return;
    }
  }

  function resetForChat(): void {
    stoppedChatId = undefined;
    recoveredRecordId = undefined;
  }

  const frames: ShellFrames = framesOf(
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
    recoveredText: () => stoppedWork.querySelector<HTMLElement>("[data-role='stopped-text']"),
    onChatSurface,
    renderRecovered,
    resetForChat,
    resetTransient,
    onChatPresented,
  };
}
