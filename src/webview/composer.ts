// The mounted composer — textarea/Send/Stop, the
// preferred height and the slash child. Owns its local elements and
// listeners; chat-scoped typed intents keep a disposed composer inert.
// Stable accessible name "Message" with persistent
// aria-describedby keyboard help; disabled-send reasons stay available as text.

import type { SlashCommandLite } from "../presentation/slashCommands.js";
import { createSlashController, type SlashController } from "./slashController.js";
import {
  createAttachmentChips,
  type AttachmentChips,
  type AttachmentView,
} from "./attachmentChips.js";
import { composerReason, isAwaitingReady, type ComposerReason } from "../presentation/composerReason.js";
import { acceptsInput, alternateMode, createSubmission, draftOf, enterMode, MESSAGE_CAP, tooLongText, wholeText, type Submission, type SubmissionState } from "../client/composerSubmission.js";
import { withPart } from "../presentation/messageParts.js";
import { createFilePopup, type FilePopup } from "./filePopup.js";
import { icon } from "./icons.js";
import { h } from "./dom.js";
import { isImeComposing } from "./ime.js";
import { createPasteHandler, fileSizeCap, isImageFile, toBase64 } from "./composerPaste.js";
import type { SubmissionMode } from "../wire/protocol.js";
import type { QueuedPromptsView } from "../client/chatModel.js";
import { SEND_LATER_COPY } from "../presentation/sendLater.js";
import { createSendLaterForm, type SendLaterForm } from "./sendLaterForm.js";
import { createComposerQueue, EMPTY_QUEUED_VIEW } from "./composerQueue.js";
import { pressed } from "./shortcuts.js";

export const COMPOSER_MIN_PX = 90;
export const COMPOSER_MAX_PX = 400;
const COMPOSER_KEY_STEP_PX = 8;
export const COMPOSER_DEFAULT_PX = 120;
/** The auto-grow floor. COMPOSER_MIN_PX
 * (90) stays the floor once the user resizes explicitly. */
const COMPOSER_AUTO_MIN_PX = 52;

/** The one glyph and size per action state. */
const ACTION_ICONS = {
  Send: ["arrow-up", 16],
  Stop: ["square", 14],
  "Cancelling…": ["loader", 16],
} as const;

const COMPOSER_HELP_ESCAPE = "Esc stops the running agent turn.";
const COMPOSER_HELP_TEXT = `Enter to send; Shift+Enter for a new line; While the agent works, Alt+Enter does the opposite of Enter: send now or queue. Type / for commands and @ for files. ${COMPOSER_HELP_ESCAPE}`;
const NOT_READY_NOTE = "Files were not attached because the composer is not ready.";
const TOO_LONG_HINT = "Shorten it to send it. Only the beginning is saved as a draft.";
const STOP_HINT = "Stop agent turn (Esc)";

const SEND_NOW_LABEL = "Send now";
const QUEUE_LABEL = "Queue";
const ADD_TO_QUEUE_LABEL = "Add to queue";


export interface ComposerState {
  turnPhase: string;
  cancelling: boolean;
  crashed: boolean;
  sessionReady: boolean;
  crashSeen: boolean;
  loadOverlayUp: boolean;
  recoveryBlocked: boolean;
  /** The browser-only shared acceptance boundary and queue
   * copy. The native VSIX mount passes nothing, so its output stays shipped. */
  sharedQueue: boolean;
  bannerText: string;
  commands: SlashCommandLite[] | null;
  optionsOpen: boolean;
  /** Host-pushed chip DTOs — display-only, never renderer-local. */
  attachments: readonly AttachmentView[];
  /** null = capability not yet known (hidden, no note); false = degraded. */
  attachSupported: boolean | null;
  /** An image-kind draft sits in a promptImage=false chat. */
  imageUnsupported: boolean;
  /** Host fact: the Send now control is offered. */
  sendNowOffered: boolean;
  /** Host fact: Enter's busy-send mode is send-now (busy-send default). */
  sendNowDefault: boolean;
  /** The last pushed queued-prompt projection — display-only,
   * never renderer-derived (the host owns every queue fact). */
  queued: QueuedPromptsView;
}

/** Persistent sr-only copy — never a silent no-op. */
const IMAGE_UNSUPPORTED_NOTE = "This agent does not support image attachments — remove the image to send your message.";

export interface ComposerIntents {
  /** Send rides with the current attachments' opaque ids and the explicit mode. */
  send(text: string, attachmentIds?: string[], mode?: SubmissionMode, sendAt?: number): void;
  draft(text: string): void;
  /** Hand pasted clipboard image bytes to the host exactly once. */
  pasteImage(payload: { bytesBase64: string; mime?: string; fileName?: string }): void;
  /** Hand a pasted file:// URI to the host exactly once — the
   * webview cannot read host files; the host reads and sniffs them. */
  pasteImageUri(payload: { uri: string; fileName?: string }): void;
  /** Hand locally-picked file bytes to the host exactly once. */
  attachClientFile(payload: { bytesBase64: string; name: string; mimeType?: string }): void;
  removeAttachment(id: string): void;
  cancelTurn(): void;
  cancelLoad(): void;
  closeOptions(): void;
  /** Explicit user resize only (px already clamped). */
  heightChange(px: number): void;
  /** The slash child opened/closed — sync the host schaltpult.popupOpen key. */
  popupOpened(): void;
  popupClosed(): void;
  /** Per-item remove (host-minted id), clear-all/discard and resume. */
  queueRemove(id: string): void;
  queueClear(includeNext?: boolean): void;
  queueResume(): void;
  /** Request the host-only full text of one truncated row. */
  queueShow(id: string): void;
  /** A scheduled row: a new text or time, and send it now. */
  queueUpdate(id: string, change: { text?: string; sendAt?: number }): void;
  queueSend(id: string): void;
  /** Go on after a usage limit, at the host's time or at `sendAt`; or drop the offer. */
  limitContinue(sendAt?: number): void;
  limitDismiss(): void;
  /** Ask for the files of a directory; false without a connection. */
  listFiles(path: string): boolean;
}

/** The host's answer to the pending send. */
export type { SubmissionState };

/** What a rebuild of the same chat's view must not lose. */
export interface ComposerCarryOver {
  /** The user's own text; null when the field only mirrors the host (or a
   * send is unanswered, whose outcome the host owns). */
  edit: string | null;
  focused: boolean;
  selection: [number, number];
}

export interface Composer {
  readonly chatId: string;
  readonly root: HTMLElement;
  readonly handle: HTMLElement;
  /** The actions row the browser mounts the status bar in. */
  readonly toolbar: HTMLElement;
  /** The key hint below the card; null on the native mount. */
  readonly keyHint: HTMLElement | null;
  readonly input: HTMLTextAreaElement;
  readonly button: HTMLButtonElement;
  readonly slash: SlashController;
  /** Completes `@path`. */
  readonly files: FilePopup;
  /** The attachment chip strip child. */
  readonly chips: AttachmentChips;
  update(state: ComposerState): void;
  setDraft(text: string): void;
  carryOver(): ComposerCarryOver;
  /** Apply a predecessor's state; `hostDraft` is what the new view carried. */
  restore(carried: ComposerCarryOver, hostDraft: string): void;
  /** Host-mirrored height — applies without persisting. */
  applyHeight(px: number): void;
  refreshPlaceholder(): void;
  onPromptError(draft: string): void;
  /** The acceptance boundary's host answer (sharedQueue only). */
  acceptance(state: SubmissionState): void;
  /** The host answer to `chat/queue-show` for one row. */
  queuedTextResult(id: string, result: { status: "present"; text: string } | { status: "absent" }): void;
  /** Place host-committed recovered text, caret at the end. */
  setRecoveredDraft(text: string, authoritative?: boolean): void;
  /** Shell-supplied refusal copy for the existing polite note. */
  showPasteRefusal(text: string): void;
  /** Put text at the caret, as if the user had pasted it. */
  insertText(text: string): void;
  /** Add a text at the end, on lines of its own, and go there. False when
   * the message cannot change now or would be too long. */
  append(part: string): boolean;
  /** Is there room for it? */
  fits(part: string): boolean;
  /** Send this command of the agent; false when the box is not empty or not ready. */
  runCommand(name: string): boolean;
  /** Scroll to the first open question and focus it. */
  revealQuestion(): void;
  focus(): void;
  dispose(): void;
}

function clampHeight(px: number): number {
  return Math.min(COMPOSER_MAX_PX, Math.max(COMPOSER_MIN_PX, px));
}

function clientY(e: Event): number {
  return (e as { clientY?: number }).clientY ?? 0;
}

let composerInstance = 0;

export function createComposer(opts: {
  chatId: string;
  /** Saved preferred height (already clamped by the caller). */
  initialHeight: number;
  intents: ComposerIntents;
  /** The shared acceptance boundary and queue copy. */
  sharedQueue?: boolean;
  /** `initialHeight` is the user's saved
   * preference. Without it the field starts at its content height and grows on
   * input until the user resizes. */
  heightSaved?: boolean;
  /** The shell's live connection fact, read at activation. */
  connectionLive?: () => boolean;
  /** Texts longer than the host's drafts, by chat; they outlive this view. */
  longTexts?: Map<string, string>;
  /** The chat's send and its answer; it outlives this view. */
  submission?: Submission;
}): Composer {
  const { chatId, intents } = opts;
  const instanceId = ++composerInstance;
  let disposed = false;
  let state: ComposerState = {
    turnPhase: "idle",
    cancelling: false,
    crashed: false,
    sessionReady: true,
    crashSeen: false,
    loadOverlayUp: false,
    recoveryBlocked: false,
    sharedQueue: opts.sharedQueue === true,
    bannerText: "",
    commands: null,
    optionsOpen: false,
    attachments: [],
    attachSupported: null,
    imageUnsupported: false,
    sendNowOffered: false,
    sendNowDefault: false,
    queued: EMPTY_QUEUED_VIEW,
  };
  /** Stage 4: the field follows its content until a user resize. */
  let autoHeight = opts.heightSaved !== true;
  let height = autoHeight ? COMPOSER_AUTO_MIN_PX : clampHeight(opts.initialHeight);
  /** The emitted send and its answer. A text-only slash command keeps the chips. */
  const submission = opts.submission ?? createSubmission();
  const submissionPending = (): boolean => submission.state() === "pending";

  /** The one current-state admission predicate for input
   * effects. A non-none recovery owns the chat's context, so immediate sends
   * and deferred clipboard continuations are inert until the host clears it;
   * drafting itself stays enabled. Busy turns are deliberately absent. */
  function inputEligible(): boolean {
    return !disposed && acceptsInput(state);
  }

  const root = h("div", "composer");
  if (submission.state() === "unconfirmed") root.dataset.submission = "unconfirmed";
  // The queue preview strip — FIRST child of .composer, bounded at 96px
  // (raised only for an explicit expanded row) so it never displaces the
  // composer; rebuilt from the pushed projection on every update.
  const queueStrip = h("div");
  queueStrip.dataset.role = "queue-preview";
  queueStrip.setAttribute("hidden", "");
  // Sr-only polite live region announcing membership
  // changes from snapshot deltas (host-neutral plain text).
  const queueLive = h("div", "sr-only");
  queueLive.dataset.role = "queue-live";
  queueLive.setAttribute("aria-live", "polite");
  /** The field holds text the user wrote, not text mirrored from the host. */
  let userEdited = false;
  const input = h("textarea") as HTMLTextAreaElement;
  input.dataset.role = "composer-input";
  input.style.height = `${height}px`; // Restored height (clamped at load)
  // The name is stable and independent of placeholder/title/chat.
  input.setAttribute("aria-label", "Message");
  input.setAttribute("aria-describedby", `composer-help-${instanceId}`);
  const help = h("div", "sr-only");
  help.id = `composer-help-${instanceId}`;
  help.textContent = COMPOSER_HELP_TEXT;
  const reason = h("div", "composer-reason");
  reason.id = `composer-reason-${instanceId}`;
  reason.setAttribute("aria-live", "polite");
  reason.setAttribute("hidden", ""); // no reason yet → never an empty visible box
  const reasonLink = h("button", "composer-reason-link") as HTMLButtonElement;
  reasonLink.type = "button";
  reasonLink.addEventListener("click", () => { activateOpenRequest(); });
  let reasonMode: "empty" | "text" | "link" = "empty";
  let reasonShown = "";

  const tagOf = (el: Element): string => {
    const tag = (el as { tagName?: string }).tagName ?? (el as unknown as { tag?: string }).tag;
    return typeof tag === "string" ? tag.toLowerCase() : "";
  };
  const isControlDisabled = (el: Element): boolean =>
    (el as HTMLButtonElement).disabled === true || el.hasAttribute("disabled") || el.getAttribute("aria-disabled") === "true";
  const isHiddenNode = (el: Element): boolean =>
    el.hasAttribute("hidden") || (el as HTMLElement).hidden === true;
  const isPendingCard = (el: Element): el is HTMLElement =>
    (el.classList.contains("permission-card") || el.classList.contains("elicitation-card"))
    && !el.classList.contains("frozen") && !isHiddenNode(el)
    && (el.hasAttribute("data-interaction-id") || (el as HTMLElement).dataset.interactionId !== undefined);
  const findPendingCard = (parent: Element): HTMLElement | null => {
    for (const child of Array.from(parent.children) as Element[]) {
      if (isPendingCard(child)) return child;
      const nested = findPendingCard(child);
      if (nested !== null) return nested;
    }
    return null;
  };
  const firstControlOf = (card: Element): HTMLElement | null => {
    for (const child of Array.from(card.children) as Element[]) {
      const tag = tagOf(child);
      if ((tag === "button" || tag === "input" || tag === "select" || tag === "textarea" || tag === "a")
        && !isControlDisabled(child) && !isHiddenNode(child)) {
        return child as HTMLElement;
      }
      const nested = firstControlOf(child);
      if (nested !== null) return nested;
    }
    return null;
  };
  /** Scroll the open request card into view and focus its first control. */
  function activateOpenRequest(): void {
    if (disposed) return;
    const doc = root.ownerDocument;
    let scope: Element | null = (doc as Document & { getElementById?(id: string): HTMLElement | null }).getElementById?.("app") ?? null;
    if (scope === null) {
      scope = root;
      while (scope.parentElement !== null && scope.parentElement !== undefined) scope = scope.parentElement;
    }
    const card = findPendingCard(scope);
    if (card === null) return;
    if (typeof card.scrollIntoView === "function") card.scrollIntoView({ block: "center" });
    firstControlOf(card)?.focus();
  }

  function setReason(projected: ComposerReason | null): void {
    const text = projected?.text ?? "";
    reason.classList.toggle("warn", projected?.tone === "warn");
    if (text === "") {
      if (reasonShown !== "") {
        reason.textContent = "";
        reasonShown = "";
        reasonMode = "empty";
      }
      reason.setAttribute("hidden", "");
      return;
    }
    reason.removeAttribute("hidden");
    if (projected?.action === "reveal-request") {
      if (reasonMode !== "link") {
        reason.textContent = "";
        reason.appendChild(reasonLink);
        reasonMode = "link";
        reasonShown = "";
      }
      if (reasonShown !== text) {
        reasonLink.textContent = text;
        reasonShown = text;
      }
      return;
    }
    if (reasonMode === "link") {
      reason.textContent = text;
      reasonMode = "text";
      reasonShown = text;
      return;
    }
    if (reasonMode !== "text" || reasonShown !== text) {
      reason.textContent = text;
      reasonMode = "text";
      reasonShown = text;
    }
  }
  const btn = h("button", "acp-btn") as HTMLButtonElement;
  btn.dataset.role = "composer-btn";
  btn.dataset.variant = "primary";
  /** Stage 4: which action the label swap already rendered (no rebuild churn). */
  let renderedAction: "Send" | "Stop" | "Cancelling…" | null = null;
  function setActionLabel(label: "Send" | "Stop" | "Cancelling…"): void {
    if (label === renderedAction) return;
    renderedAction = label;
    btn.textContent = "";
    const [name, size] = ACTION_ICONS[label];
    btn.dataset.action = label === "Send" ? "send" : label === "Stop" ? "stop" : "cancelling";
    btn.setAttribute("aria-label", label);
    // The label stays in the DOM as sr-only text so text locators keep working.
    const text = h("span", "sr-only");
    text.textContent = label;
    btn.append(icon(name, size), text);
  }
  setActionLabel("Send");
  btn.setAttribute("aria-describedby", reason.id);
  const attachBtn = h("button", "composer-attach acp-icon-btn") as HTMLButtonElement;
  attachBtn.dataset.role = "composer-attach";
  attachBtn.type = "button";
  attachBtn.append(icon("paperclip", 16));
  const attachLabel = h("span", "sr-only");
  attachLabel.textContent = "Attach";
  attachBtn.append(attachLabel);
  attachBtn.setAttribute("aria-label", "Attach");
  attachBtn.title = "Attach files to your next message";
  attachBtn.setAttribute("hidden", ""); // capability unknown until the host pushes support
  const attachNote = h("div", "sr-only");
  attachNote.dataset.role = "composer-attach-note";
  // Renderer-side oversized-paste rejections are
  // VISIBLE — same treatment as the file note (UI-SPEC rows 87/103/119).
  const pasteNote = h("div", "composer-paste-note attachment-notice-error");
  pasteNote.dataset.role = "composer-paste-note";
  pasteNote.setAttribute("aria-live", "polite");
  const imageNote = h("div", "sr-only");
  imageNote.dataset.role = "composer-image-note";
  // The Attach button drives a hidden <input type=file
  // multiple> — the webview renders locally even for remote workspaces, so
  // this opens the LOCAL OS picker with identical local/remote behavior.
  const fileInput = h("input") as HTMLInputElement;
  fileInput.dataset.role = "composer-file-input";
  fileInput.setAttribute("type", "file");
  fileInput.setAttribute("multiple", "");
  fileInput.setAttribute("aria-hidden", "true");
  fileInput.setAttribute("tabindex", "-1");
  fileInput.style.display = "none";
  // A VISIBLE error notice — the sr-only
  // treatment clipped it to 1px, so a sighted user saw nothing (rows 119/137/183).
  const fileNote = h("div", "composer-file-note attachment-notice-error");
  fileNote.dataset.role = "composer-file-note";
  fileNote.setAttribute("aria-live", "polite");
  const actions = h("div", "composer-actions");
  // Non-interactive pending-count chip immediately LEFT
  // of Send/Stop, styled after .card-draft; hidden (never "0 queued") at 0.
  const queueChip = h("span", "composer-pending-chip");
  queueChip.setAttribute("hidden", "");
  const queue = createComposerQueue({
    queueStrip,
    queueLive,
    queueChip,
    input,
    intents,
    getState: () => state,
    isDisposed: () => disposed,
    ...(opts.connectionLive !== undefined ? { connectionLive: opts.connectionLive } : {}),
  });
  // The alternate-mode send action is mounted only while the host offers it
  // (hidden leaves the composer layout unchanged).
  const sendNowBtn = h("button", "acp-btn composer-send-now") as HTMLButtonElement;
  // Same accent as the Send button: it is the visible send action while busy.
  sendNowBtn.dataset.variant = "primary";
  sendNowBtn.type = "button";
  sendNowBtn.dataset.role = "composer-send-now";
  sendNowBtn.textContent = SEND_NOW_LABEL;
  sendNowBtn.addEventListener("click", () => {
    if (disposed) return;
    send(alternateMode(state));
  });
  const laterBtn = h("button", "composer-later acp-icon-btn") as HTMLButtonElement;
  laterBtn.type = "button";
  laterBtn.dataset.role = "composer-later";
  laterBtn.title = SEND_LATER_COPY.action;
  laterBtn.setAttribute("aria-label", SEND_LATER_COPY.action);
  laterBtn.setAttribute("aria-expanded", "false");
  laterBtn.append(icon("clock", 16));
  /** The open time form, between the message box and the buttons. */
  const laterSlot = h("div", "composer-later-slot");
  /** The form whose message waits for the host's answer. */
  let laterSent: SendLaterForm | undefined;
  function closeLater(): void {
    laterSent = undefined;
    laterSlot.textContent = "";
    laterBtn.setAttribute("aria-expanded", "false");
  }
  laterBtn.addEventListener("click", () => {
    if (disposed) return;
    if (laterSlot.children.length > 0) return closeLater();
    if (!inputEligible()) return;
    const form = createSendLaterForm({
      confirm: SEND_LATER_COPY.confirm,
      submit({ at }) {
        if (input.value.trim() === "" && chips.ids().length === 0) return SEND_LATER_COPY.empty;
        if (tooLong()) return tooLongText(input.value.length);
        if (!inputEligible() || submissionPending()) return "The message cannot be sent now.";
        send("queue", at);
        if (submissionPending()) {
          // A refusal must not lose the chosen time.
          laterSent = form;
          form.setBusy(true);
          return undefined;
        }
        closeLater();
        input.focus();
        return undefined;
      },
      close: () => { closeLater(); input.focus(); },
    });
    laterSlot.append(form.el);
    laterBtn.setAttribute("aria-expanded", "true");
    form.focus();
  });
  actions.append(attachBtn, queueChip, laterBtn, btn);
  root.append(queueStrip, input, laterSlot, actions, help, reason, attachNote, pasteNote, imageNote, fileInput, fileNote, queueLive);

  /** Stage 4: the key hint lives below the card, so the mount owns its place. */
  let keyHint: HTMLElement | null = null;
  let altKeyHint: HTMLElement[] | null = null;
  let altKeyHintText: HTMLElement | null = null;
  keyHint = h("div", "composer-key-hint");
  keyHint.setAttribute("aria-hidden", "true");
  const enter = h("kbd", "acp-kbd");
  enter.textContent = "Enter";
  const toSend = h("span");
  toSend.textContent = "to send ·";
  const shiftEnter = h("kbd", "acp-kbd");
  shiftEnter.textContent = "Shift+Enter";
  const forNewline = h("span");
  forNewline.textContent = "for newline";
  keyHint.append(enter, toSend, shiftEnter, forNewline);
  const altEnter = h("kbd", "acp-kbd");
  altEnter.textContent = "Alt+Enter";
  const forAlternate = h("span");
  altKeyHint = [altEnter, forAlternate];
  altKeyHintText = forAlternate;
  /** Mounted only while the text is too long. */
  const lengthNote = h("div", "composer-length-note attachment-notice-error");
  lengthNote.dataset.role = "composer-length-note";
  lengthNote.id = `composer-length-${instanceId}`;
  const tooLong = (): boolean => input.value.length > MESSAGE_CAP;

  function showLength(): void {
    const long = tooLong();
    if (!long && lengthNote.parentElement !== root) return;
    if (long) {
      lengthNote.removeAttribute("role"); // not read out again at every key
      lengthNote.textContent = `${tooLongText(input.value.length)} ${TOO_LONG_HINT}`;
      if (lengthNote.parentElement === root) return;
      root.insertBefore(lengthNote, laterSlot);
      input.setAttribute("aria-invalid", "true");
      input.setAttribute("aria-describedby", `${help.id} ${lengthNote.id}`);
    } else {
      lengthNote.remove();
      input.removeAttribute("aria-invalid");
      input.setAttribute("aria-describedby", help.id);
    }
    sendNowBtn.disabled = long;
    if (renderedAction === "Send" && !submissionPending()) btn.disabled = sendDisabled();
  }

  /** A send was refused for the length: read the note out. */
  function announceLength(): void {
    showLength();
    lengthNote.remove();
    lengthNote.setAttribute("role", "alert");
    root.insertBefore(lengthNote, laterSlot);
  }

  function valueChanged(): void {
    syncAutoHeight();
    showLength();
  }

  /** What the host was told last; undefined after it set the text itself. */
  let reported: string | undefined;
  function reportDraft(text: string): void {
    const draft = draftOf(text);
    if (text.length > MESSAGE_CAP) {
      opts.longTexts?.set(chatId, text);
      // Typing behind the limit changes nothing for the host.
      if (draft === reported) return;
    } else {
      opts.longTexts?.delete(chatId);
    }
    reported = draft;
    intents.draft(draft);
  }

  /** The host's text, or the longer one it is the beginning of. */
  function mirror(text: string): void {
    input.value = wholeText(opts.longTexts?.get(chatId), text) ?? text;
    userEdited = false;
    reported = undefined;
  }

  const chips = createAttachmentChips({
    chatId,
    // UI-SPEC: the chip strip is a subordinate band directly above the textarea.
    getAnchor: () => {
      const parent = input.parentElement;
      return parent ? { parent, ref: input } : null;
    },
    getAttachButton: () => (disposed || state.attachSupported !== true ? undefined : attachBtn),
    onRemove: (id) => { if (!disposed) intents.removeAttachment(id); },
  });

  const slash = createSlashController({
    chatId,
    getInput: () => (disposed ? undefined : input),
    getCommands: () => (disposed ? null : state.commands),
    getAnchor: () => {
      const parent = handle.parentElement;
      return parent ? { parent, ref: handle } : null;
    },
    intents: {
      draft: (text) => { if (!disposed) { userEdited = true; reportDraft(text); } },
      // A slash completion is a send; the pending round trip
      // must not gain a second submission from that channel either.
      send: (text) => {
        if (!disposed) sendSlashCommand(text);
      },
      popupOpened: () => { if (!disposed) intents.popupOpened(); },
      popupClosed: () => { if (!disposed) intents.popupClosed(); },
    },
    // An input-less command completion is a send.
    canDirectSend: () => inputEligible() && !submissionPending(),
    refreshPlaceholder: () => refreshPlaceholder(),
  });

  const files = createFilePopup({
    input,
    anchor: () => handle.parentElement === null ? null : { parent: handle.parentElement, ref: handle },
    request: path => !disposed && intents.listFiles(path),
    changed: () => onInput(),
    popupOpened: () => { if (!disposed) intents.popupOpened(); },
    popupClosed: () => { if (!disposed) intents.popupClosed(); },
  });

  function applyHeight(px: number): void {
    if (autoHeight) return; // the saved path owns the field once a user resized
    height = clampHeight(px);
    if (input.style) input.style.height = `${height}px`;
  }

  /** Stage 4: auto-grow — the field follows its content up to the cap.
   *  The 0px probe is what makes `scrollHeight` report the content: with a bare
   *  `height: auto` the textarea's intrinsic rows mask a short value. */
  function syncAutoHeight(): void {
    if (!autoHeight || disposed) return;
    if (tooLong()) {
      // Such a text always fills the box; measuring it makes typing slow.
      height = COMPOSER_MAX_PX;
      if (input.style) input.style.height = `${height}px`;
      return;
    }
    if (input.style) input.style.height = "0px";
    const content = input.scrollHeight;
    height = Math.min(COMPOSER_MAX_PX, Math.max(COMPOSER_AUTO_MIN_PX, content));
    if (input.style) input.style.height = `${height}px`;
  }

  function persistHeight(): void {
    if (!disposed) intents.heightChange(height);
  }

  /** Drag + keyboard resize handle on the composer's top edge (ns-resize). */
  const handle = h("div", "resize-handle");
  handle.dataset.role = "composer-resize";
  handle.setAttribute("aria-label", "Resize composer");
  handle.setAttribute("tabindex", "0");
  handle.title = "Resize composer";
  let drag: { startY: number; startH: number } | null = null;
  const onPointerDown = (e: Event): void => {
    e.preventDefault();
    // Capture the pointer so fast drags keep delivering moves.
    const pe = e as PointerEvent;
    (pe.target as { setPointerCapture?: (id: number) => void } | null)?.setPointerCapture?.(pe.pointerId);
    drag = { startY: clientY(e), startH: height };
  };
  const onPointerMove = (e: Event): void => {
    if (drag === null) return;
    e.preventDefault();
    // Top-edge handle: dragging up grows the composer (matches ArrowUp).
    autoHeight = false; // an explicit resize ends auto-grow for good
    applyHeight(drag.startH + (drag.startY - clientY(e)));
  };
  const onPointerEnd = (): void => {
    if (drag === null) return;
    drag = null;
    if (!autoHeight) persistHeight();
  };
  const onHandleKey = (e: KeyboardEvent): void => {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    autoHeight = false;
    applyHeight(height + (e.key === "ArrowUp" ? COMPOSER_KEY_STEP_PX : -COMPOSER_KEY_STEP_PX));
    persistHeight();
  };
  handle.addEventListener("pointerdown", onPointerDown);
  handle.addEventListener("pointermove", onPointerMove);
  handle.addEventListener("pointerup", onPointerEnd);
  handle.addEventListener("pointercancel", onPointerEnd);
  handle.addEventListener("keydown", onHandleKey);

  /** The shipped accepted-send clear sequence (gate off clears at emit; the
   * shared boundary clears on the host's `accepted`, never before). A
   * text-only slash command keeps attached chips. */
  function clearCapturedSubmission(keepChips = false): void {
    userEdited = false;
    input.value = ""; // cleared only on accepted send — draft survives blur otherwise
    pasteNote.textContent = ""; // A send retires the paste rejection note
    fileNote.textContent = ""; // …and the file rejection note
    if (!keepChips) {
      chips.clear(); // Parity: chips clear at the same accepted-send boundary
      state = { ...state, attachments: [] }; // host repushes the list on failure
    }
    slash.close();
    files.close();
    slash.clearHint();
    slash.setEmptyHint(false); // programmatic clear fires no input event
    refreshPlaceholder();
    valueChanged();
    reportDraft("");
    updateSendAction();
  }

  function beginSubmission(options?: { keepsAttachments?: boolean }): void {
    laterSent = undefined;
    submission.begin(options);
    applyPendingSubmission();
  }

  /** The round trip owns the controls. */
  function applyPendingSubmission(): void {
    root.dataset.submission = "pending";
    input.readOnly = true;
    input.setAttribute("readonly", "");
    input.setAttribute("aria-readonly", "true");
    btn.disabled = false; // never the native disabled property while focused
    btn.setAttribute("aria-busy", "true");
    btn.setAttribute("aria-disabled", "true");
    setActionLabel("Send");
  }

  function clearPendingSubmission(): void {
    delete root.dataset.submission;
    input.readOnly = false;
    input.removeAttribute("readonly");
    input.removeAttribute("aria-readonly");
    btn.removeAttribute("aria-busy");
    btn.removeAttribute("aria-disabled");
  }

  function updateSendAction(): void {
    const label = state.sendNowDefault ? QUEUE_LABEL : SEND_NOW_LABEL;
    if (sendNowBtn.textContent !== label) sendNowBtn.textContent = label;
    sendNowBtn.setAttribute("aria-label", state.sendNowDefault ? ADD_TO_QUEUE_LABEL : SEND_NOW_LABEL);
    if (altKeyHintText !== null) {
      const hint = state.sendNowDefault ? "to queue" : "to send now";
      if (altKeyHintText.textContent !== hint) altKeyHintText.textContent = hint;
    }
    if (keyHint !== null && altKeyHint !== null) {
      if (state.sendNowOffered) keyHint.append(...altKeyHint);
      else for (const node of altKeyHint) node.remove();
    }
  }

  /** Emit one submission with the explicit selected mode. */
  function emitSubmission(text: string, attachmentIds: string[] | undefined, mode: SubmissionMode, sendAt?: number): void {
    intents.send(text, attachmentIds, mode, sendAt);
  }

  function sendShared(mode: SubmissionMode, sendAt?: number): void {
    if (submissionPending()) return; // one in-flight submission
    const ids = chips.ids();
    const text = input.value;
    if (text.trim() === "" && ids.length === 0) return;
    beginSubmission();
    emitSubmission(text, ids, mode, sendAt);
  }

  /** An input-less slash command sends its full name as a text-only prompt.
   * In the shared composer it keeps the command in the field until the host
   * answers, so a refusal leaves the text like a refused normal prompt. */
  function sendSlashCommand(text: string): void {
    if (disposed || !inputEligible() || submissionPending()) return;
    if (state.sharedQueue) {
      input.value = text;
      userEdited = false;
      beginSubmission({ keepsAttachments: true });
      reportDraft(text);
      emitSubmission(text, undefined, enterMode(state));
      return;
    }
    clearCapturedSubmission(true);
    emitSubmission(text, undefined, enterMode(state));
  }

  function send(mode: SubmissionMode = enterMode(state), sendAt?: number): void {
    if (!inputEligible()) return; // Not ready, crashed, replaced or recovery-owned
    if (tooLong()) return announceLength(); // never cut without a word
    // The busy-turn gate is GONE — Enter during a running/
    // waiting/cancelling turn still emits chat/send at the accepted-send
    // boundary; the HOST decides queue-vs-send (panel chat/send routing).
    if (state.sharedQueue) {
      sendShared(mode, sendAt);
      return;
    }
    const ids = chips.ids();
    const text = input.value;
    if (text.trim() === "" && ids.length === 0) return;
    clearCapturedSubmission();
    emitSubmission(text, ids, mode, sendAt);
  }

  /** The host answered the pending send. `accepted` runs the
   * shipped clear sequence here and only here; `refused` keeps the draft;
   * `unconfirmed` keeps it and marks the round trip as unsettled. */
  function acceptance(next: SubmissionState): void {
    if (disposed || !state.sharedQueue) return;
    const answer = submission.answer(next);
    if (answer === undefined) return;
    clearPendingSubmission();
    settleLater(next);
    if (answer.clear) clearCapturedSubmission(answer.keepsAttachments);
    else if (next === "unconfirmed") root.dataset.submission = "unconfirmed";
    update(state); // re-derive the controls from the last host-pushed state
  }

  /** The host answered a "Send later". */
  function settleLater(next: SubmissionState): void {
    const form = laterSent;
    if (form === undefined) return;
    if (next === "accepted") {
      const focused = laterSlot.contains(document.activeElement);
      closeLater();
      if (focused) input.focus();
      return;
    }
    form.setBusy(false);
    if (next === "refused") laterSent = undefined;
  }

  function stop(): void {
    if (disposed) return;
    if (state.cancelling) return; // no repeat cancellation
    intents.cancelTurn();
    update({ ...state, cancelling: true });
  }

  const onKeydown = (e: KeyboardEvent): void => {
    if (disposed) return;
    if (isImeComposing(e)) return;
    if (slash.handleKeydown(e) || files.handleKeydown(e)) return;
    if (pressed("send", e) && !pressed("newLine", e)) {
      e.preventDefault();
      send(pressed("sendOther", e) && state.sendNowOffered ? alternateMode(state) : enterMode(state));
    } else if (e.key === "Escape" && state.loadOverlayUp) {
      // The overlay owns Escape — cancel the load, never the turn.
      e.preventDefault();
      e.stopPropagation();
      intents.cancelLoad();
    } else if (e.key === "Escape" && state.optionsOpen) {
      // Popup-wins: Escape closes the panel before the ladder floor.
      e.preventDefault();
      e.stopPropagation();
      intents.closeOptions();
    } else if (pressed("stop", e) && (state.turnPhase === "running" || state.turnPhase === "waiting")) {
      // Ladder floor: no popup or card holds focus — Escape cancels.
      e.preventDefault();
      e.stopPropagation();
      stop();
    }
  };
  const onInput = (): void => {
    if (disposed) return;
    userEdited = true;
    slash.refreshFromInput();
    files.refresh();
    valueChanged();
    updateSendAction();
    reportDraft(input.value);
  };
  const onClick = (): void => {
    if (disposed) return;
    if (submissionPending()) return; // The acceptance round trip is inert
    if (state.crashed) return;
    if (state.cancelling || state.turnPhase === "cancelRequested") return;
    if (state.turnPhase === "running" || state.turnPhase === "waiting") stop();
    else send();
  };
  /** The box stopped taking input while a file was read. */
  function readRefused(note: HTMLElement): void {
    if (!disposed) note.textContent = NOT_READY_NOTE;
  }
  const onPaste = createPasteHandler({
    input, pasteNote, intents, inputEligible,
    loadOverlayUp: () => state.loadOverlayUp,
    readRefused: () => readRefused(pasteNote),
    changed: () => onInput(),
  });
  const onAttachClick = (): void => {
    if (!inputEligible()) return;
    // No busy-turn gate — Attach stays usable during a turn.
    if (state.loadOverlayUp) return;
    fileInput.click();
  };
  const onFilesChosen = (e: Event): void => {
    // Snapshot BEFORE clearing: value="" empties the live FileList (real DOM).
    const list = (e.target as HTMLInputElement).files ?? [];
    const files: { name: string; size: number; type?: string; arrayBuffer(): Promise<ArrayBuffer> }[] = [];
    for (let i = 0; i < list.length; i++) files.push(list[i]!);
    fileInput.value = ""; // re-picking the same file re-fires change
    // Same gate as Attach: no divergent input channel while the
    // chat crashed or the session is not ready. Busy-turn gate removed.
    // Recovery joins the same predicate.
    if (!inputEligible() || state.loadOverlayUp) {
      fileNote.textContent = NOT_READY_NOTE;
      return;
    }
    const rejected: string[] = [];
    for (const file of files) {
      // Client-side per-kind size gate: reject on file.size
      // BEFORE reading/encoding — the host cap stays authoritative, this only
      // avoids the ~4/3 base64 memory spike in the webview. Browsers
      // often hand back an empty File.type; key on the same signals the host
      // uses to resolve the kind (sniffable extension, then sniffable mime,
      // then extension-less image/*) so the pre-gate never blocks a file the
      // host would accept under the 8 MiB image cap.
      const isImage = isImageFile(file);
      const cap = fileSizeCap(file);
      if (typeof file.size === "number" && file.size > cap) {
        rejected.push(`${file.name} is larger than ${isImage ? "8" : "2"} MB and was not added.`);
        continue;
      }
      void file.arrayBuffer().then((buffer) => {
        // The gate may have closed while arrayBuffer was pending
        // (busy-turn excluded).
        // Recovery is re-checked here too.
        if (!inputEligible() || state.loadOverlayUp) return readRefused(fileNote);
        intents.attachClientFile({
          bytesBase64: toBase64(new Uint8Array(buffer)),
          name: file.name,
          ...(file.type !== undefined && file.type !== "" ? { mimeType: file.type } : {}),
        });
      }).catch(() => {
        if (!inputEligible() || state.loadOverlayUp) return readRefused(fileNote);
        rejected.push(`${file.name} could not be read and was not added.`);
        fileNote.textContent = rejected.join(" ");
      });
    }
    // Set once after the loop so an accepted file cannot erase a refusal
    // from the same pick batch.
    fileNote.textContent = rejected.join(" ");
  };
  input.addEventListener("keydown", onKeydown);
  input.addEventListener("input", onInput);
  input.addEventListener("paste", onPaste);
  btn.addEventListener("click", onClick);
  attachBtn.addEventListener("click", onAttachClick);
  fileInput.addEventListener("change", onFilesChosen);

  function refreshPlaceholder(): void {
    if (disposed) return;
    const hint = slash.placeholderHint();
    if (hint !== null) {
      input.placeholder = hint;
      return;
    }
    const commands = state.commands ?? [];
    input.placeholder = commands.length > 0
      ? `${state.bannerText.length > 0 ? state.bannerText : "Message the agent"} — / for commands`
      : "Message the agent…";
  }

  const sendDisabled = (): boolean =>
    state.crashed || isAwaitingReady(state) || state.recoveryBlocked ||
    state.loadOverlayUp || tooLong();

  function update(next: ComposerState): void {
    if (disposed) return;
    state = next;
    if (state.sendNowOffered) {
      if (sendNowBtn.parentElement !== actions) actions.insertBefore(sendNowBtn, btn);
    } else if (sendNowBtn.parentElement === actions) {
      sendNowBtn.remove();
    }
    updateSendAction();
    const busy = state.turnPhase === "running" || state.turnPhase === "waiting" || state.turnPhase === "cancelRequested";
    // Becoming-ready: no session yet → composer disabled with a reason;
    // once a crash item lands, the crash row owns the explanation.
    const waiting = isAwaitingReady(state);
    let actionLabel: "Send" | "Stop" | "Cancelling…";
    if (state.cancelling || state.turnPhase === "cancelRequested") {
      actionLabel = "Cancelling…";
      btn.disabled = true;
    } else if (busy) {
      actionLabel = "Stop";
      btn.disabled = false;
    } else {
      actionLabel = "Send";
      btn.disabled = sendDisabled();
    }
    setActionLabel(actionLabel);
    // The visible state line is the pure host-fact projection.
    // Reveal BEFORE mutating text (and clear before hiding) so the polite live
    // region announces from the accessibility tree. Write only when
    // the projected line changes — unrelated pushes must not re-announce it.
    setReason(composerReason(state));
    // One mutually exclusive writer for the action button's
    // hint attributes — recovery keeps its title precedence.
    if (state.recoveryBlocked) {
      btn.setAttribute("title", "Context unavailable");
      btn.removeAttribute("aria-keyshortcuts");
    } else if (actionLabel === "Stop") {
      btn.setAttribute("title", STOP_HINT);
      btn.setAttribute("aria-keyshortcuts", "Escape");
    } else {
      btn.removeAttribute("title");
      btn.removeAttribute("aria-keyshortcuts");
    }
    input.disabled = state.loadOverlayUp || waiting;
    if (waiting) input.setAttribute("title", "Waiting for the agent to become ready…");
    else input.removeAttribute?.("title");
    if (state.loadOverlayUp) btn.disabled = true;
    // Attach mirrors Send's hard gates but is HIDDEN — not
    // merely disabled — without usable attachment support. The busy-turn
    // disablement is GONE — Attach stays usable
    // while a turn runs/cancels (chips ride the next queued item).
    laterBtn.disabled =
    attachBtn.disabled =
      state.crashed || waiting || state.recoveryBlocked || state.loadOverlayUp;
    if (state.attachSupported === true) attachBtn.removeAttribute?.("hidden");
    else attachBtn.setAttribute("hidden", ""); // hidden, not disabled
    attachNote.textContent =
      state.attachSupported === false && state.sessionReady
        ? "This agent does not support file attachments."
        : "";
    // Persists across re-pushes while any image draft exists on a
    // promptImage=false chat — clears only when the chip goes or a send lands.
    imageNote.textContent = state.imageUnsupported ? IMAGE_UNSUPPORTED_NOTE : "";
    chips.update(state.attachments);
    updateSendAction();
    queue.update(state.queued);
    refreshPlaceholder();
    // A host push never ends the pending round trip on its own.
    if (submissionPending()) applyPendingSubmission();
  }



  function onPromptError(draft: string): void {
    if (disposed) return;
    if (input.value.length === 0) {
      mirror(draft); // recover the dropped text
    }
    valueChanged();
    slash.onPromptError();
  }

  function setDraft(text: string): void {
    if (disposed) return;
    mirror(text); // Verbatim restore, before user interaction
    valueChanged();
  }

  function carryOver(): ComposerCarryOver {
    const unanswered = submissionPending() || root.dataset.submission !== undefined;
    return {
      edit: userEdited && !unanswered ? input.value : null,
      focused: document.activeElement === input,
      selection: [input.selectionStart ?? input.value.length, input.selectionEnd ?? input.value.length],
    };
  }

  function restore(carried: ComposerCarryOver, hostDraft: string): void {
    if (disposed) return;
    if (carried.edit !== null) {
      input.value = carried.edit;
      userEdited = true;
      refreshPlaceholder();
      valueChanged();
      // The view was built before (or without) this edit: tell the host again.
      if (draftOf(carried.edit) !== hostDraft) reportDraft(carried.edit);
    }
    if (!carried.focused) return;
    input.focus();
    input.setSelectionRange(...carried.selection);
  }

  /** The host already wrote this tab's draft,
   * so this never emits `chat/draft`; it only mirrors the committed text. */
  function setRecoveredDraft(text: string, authoritative = false): void {
    if (disposed) return;
    // The composer's own text is newer than the host copy a restore tail
    // carries; mirroring it would discard an edit made during the restore.
    if (!authoritative && input.value.length > 0) return;
    mirror(text);
    refreshPlaceholder();
    valueChanged();
    // A restore must not pull focus out of the control the user moved to.
    if (document.activeElement === input) input.setSelectionRange(input.value.length, input.value.length);
  }

  function insertText(text: string): void {
    if (disposed) return;
    if (!submissionPending() && !input.disabled) {
      const start = input.selectionStart ?? input.value.length;
      const end = input.selectionEnd ?? start;
      input.value = input.value.slice(0, start) + text + input.value.slice(end);
      input.setSelectionRange(start + text.length, start + text.length);
      onInput();
      slash.close(); // an earlier command is chosen, not being typed
      files.close();
    }
    input.focus();
  }

  const fits = (part: string): boolean => withPart(input.value, part).length <= MESSAGE_CAP;

  function append(part: string): boolean {
    if (disposed || submissionPending() || input.disabled) return false;
    if (!fits(part)) return false;
    const text = withPart(input.value, part);
    input.value = text;
    input.setSelectionRange(text.length, text.length);
    onInput();
    slash.close();
    files.close();
    input.focus();
    return true;
  }

  function runCommand(name: string): boolean {
    if (!inputEligible() || submissionPending() || input.value.trim() !== "") return false;
    sendSlashCommand(`/${name}`);
    return true;
  }

  function focus(): void {
    if (!disposed) input.focus();
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    slash.dispose();
    files.dispose();
    input.removeEventListener("keydown", onKeydown);
    input.removeEventListener("input", onInput);
    input.removeEventListener("paste", onPaste);
    btn.removeEventListener("click", onClick);
    attachBtn.removeEventListener("click", onAttachClick);
    fileInput.removeEventListener("change", onFilesChosen);
    chips.dispose();
    handle.removeEventListener("pointerdown", onPointerDown);
    handle.removeEventListener("pointermove", onPointerMove);
    handle.removeEventListener("pointerup", onPointerEnd);
    handle.removeEventListener("pointercancel", onPointerEnd);
    handle.removeEventListener("keydown", onHandleKey);
    queue.dispose();
  }

  update(state);
  valueChanged(); // Stage 4: the field starts at its content height

  return {
    chatId,
    root,
    handle,
    toolbar: actions,
    keyHint,
    get input() { return input; },
    get button() { return btn; },
    slash,
    files,
    chips,
    update,
    setDraft,
    carryOver,
    restore,
    applyHeight,
    refreshPlaceholder,
    onPromptError,
    acceptance,
    queuedTextResult: queue.queuedTextResult,
    setRecoveredDraft,
    /** Host-owned refusal copy; the renderer only writes it
     * to the existing polite note and never derives authority or a path. */
    showPasteRefusal(text: string) {
      if (disposed) return;
      pasteNote.textContent = text;
    },
    insertText,
    append,
    fits,
    runCommand,
    revealQuestion: activateOpenRequest,
    focus,
    dispose,
  };
}
