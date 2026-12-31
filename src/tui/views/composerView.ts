// The message box. The host owns the draft and decides about every send; the
// text stays here until it is accepted, so a refusal or a lost connection
// never loses it.

import type { EmitChatCommand } from "../../wire/clientCommands.js";
import { SEND_LATER_COPY } from "../../presentation/sendLater.js";
import { joinContinueDraft } from "../../domain/continueWith.js";
import { messageText } from "../../messages/catalog.js";
import { placeEditorCursor } from "../editorCursor.js";
import { Editor, matchesKey, truncateToWidth, type Component, type Focusable, type TUI, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";
import type { ChatFeed } from "../../client/chatFeed.js";
import { acceptsInput, alternateMode, createSubmissions, draftOf, enterMode, MESSAGE_CAP, tooLongText, wholeText } from "../../client/composerSubmission.js";
import { withPart } from "../../presentation/messageParts.js";
import { composerReason } from "../../presentation/composerReason.js";
import type { SlashCommandLite } from "../../presentation/slashCommands.js";
import type { FilesEntryView } from "../../files/contract.js";
import type { HostMessage, SubmissionMode } from "../../wire/protocol.js";
import type { ComposerPort } from "../client.js";
import { createCompletion } from "../completion.js";
import { cleanLine, cleanText } from "../sanitize.js";
import type { Keymap } from "../keymap.js";
import type { Theme } from "../theme.js";

/** A slash command that this client carries out; the agent never sees it. */
type OwnCommand = { readonly name: string; readonly description: string; run(argument: string): void };

type ComposerOptions = {
  theme: Theme;
  keys: Keymap;
  tui: TUI;
  feed: ChatFeed;
  readonly command: EmitChatCommand<unknown>;
  ownCommands(): readonly OwnCommand[];
  listFiles(directory: string): Promise<readonly FilesEntryView[]>;
  focus(): void;
  /** A line above the box about the chat, such as a full context window. */
  notice?(): string | undefined;
  /** The server handed over this unsent text of the chat. */
  received?(text: string): void;
  /** A long text is not sent whole; say so. */
  tell(text: string): void;
};

export class ComposerView implements Component, Focusable, ComposerPort {
  private editor: Editor;
  private isFocused = false;
  private readonly submissions = createSubmissions();
  private chatId: string | undefined;
  /** The user changed the text since the host last set it. */
  private edited = false;
  /** The host's text goes in without being sent back as an edit. */
  private filling = false;
  /** Texts of this session that were cleared or left behind; Up brings them back. */
  private readonly kept: string[] = [];
  private historyLoaded = false;
  private readonly drafts = new Map<string, string>();

  /** Of the displayed chat. */
  private get submission() { return this.submissions.of(this.chatId ?? ""); }

  constructor(private readonly options: ComposerOptions) {
    this.editor = this.newEditor();
  }

  get focused(): boolean { return this.isFocused; }
  set focused(value: boolean) { this.isFocused = value; this.editor.focused = value; }
  /** The completion menu is open and takes paging keys. */
  get capturesViewportInput(): boolean { return this.editor.capturesViewportInput; }

  private newEditor(): Editor {
    const { theme, tui, listFiles } = this.options;
    const editor = new Editor(tui, {
      borderColor: theme.border,
      selectList: {
        selectedPrefix: theme.accent, selectedText: theme.selected,
        description: theme.dim, scrollInfo: theme.dim, noMatch: theme.dim,
      },
    }, { autocompleteMaxVisible: 7 });
    editor.setAutocompleteProvider(createCompletion({ commands: () => this.commands(), listFiles }));
    editor.onChange = () => {
      if (this.filling) return;
      this.edited = true;
      this.sendDraft();
    };
    editor.focused = this.isFocused;
    return editor;
  }

  /** Of the agent and of this client; an own one stands for an agent's of the same name. */
  private commands(): readonly SlashCommandLite[] {
    const own = this.options.ownCommands();
    return [...own, ...(this.options.feed.model.session.availableCommands ?? []).filter(command => !own.some(entry => entry.name === command.name))];
  }

  /** Carry out an own command; false when the box holds something else. */
  private runOwn(): boolean {
    const [, name, argument = ""] = /^\/(\S+)(?:[ \t]+([^\n]*))?\s*$/.exec(this.text()) ?? [];
    const own = this.options.ownCommands().find(command => command.name === name);
    if (own === undefined || !this.writable) return false;
    this.setText("");
    this.edited = false;
    this.sendDraft();
    own.run(argument.trim());
    return true;
  }

  private facts() {
    const { session, recovery } = this.options.feed.model;
    return { ...session, recoveryBlocked: recovery.recoveryCard !== null, loadOverlayUp: session.loadOverlay.up, owner: "active-chat" as const };
  }

  text(): string { return this.editor.getExpandedText(); }
  private sendDraft(): void { this.options.command("chat/draft", { text: draftOf(this.text()) }); }
  /** The text this client holds for `chatId`: the displayed box or a stored one. */
  textOf(chatId: string): string {
    return chatId === this.chatId ? this.text() : this.drafts.get(chatId) ?? "";
  }
  /** Take the stored text of a chat that is not displayed. */
  takeStored(chatId: string): string {
    if (chatId === this.chatId) return "";
    const stored = this.drafts.get(chatId) ?? "";
    this.drafts.delete(chatId);
    return stored;
  }
  focus(): void { this.options.focus(); }

  private setText(text: string): void {
    this.filling = true;
    this.editor.setText(cleanText(text));
    this.filling = false;
  }

  /** The caret's offset in `text`; at the end when paste markers make the
   * stored lines differ from the expanded text. */
  private caretOffset(text: string): number {
    const lines = this.editor.getLines();
    if (lines.join("\n") !== text) return text.length;
    const { line, col } = this.editor.getCursor();
    let offset = 0;
    for (let i = 0; i < line && i < lines.length; i++) offset += (lines[i]?.length ?? 0) + 1;
    return Math.min(text.length, offset + col);
  }

  /** The conversation arrives alone; join it before the typed text and keep
   * the caret in that text. Over the cap the text stays and says why. */
  private applyContinueDraft(conversation: string): void {
    const draft = this.text();
    const joined = joinContinueDraft(cleanText(conversation), draft);
    if (!joined.joined) {
      this.sendDraft();
      this.options.tell(cleanLine(messageText("continue.draft-exists", { limit: joined.limit })));
      return;
    }
    const caret = draft === "" ? joined.text.length : joined.prefix + this.caretOffset(draft);
    this.setText(joined.text);
    placeEditorCursor(this.editor, caret);
    this.edited = true;
    this.sendDraft();
  }

  remember(text: string): void {
    this.kept.push(text);
    this.editor.addToHistory(text);
  }

  /** Empty the box; Up brings the text back. False when it was empty. */
  clear(): boolean {
    const text = this.text();
    if (text === "" || this.submission.state() === "pending") return false;
    this.remember(text);
    this.setText("");
    this.edited = false;
    this.sendDraft();
    return true;
  }

  /** Unsent texts by chat, the displayed one included. */
  unsentTexts(): readonly { chatId: string; text: string }[] {
    const { chatId } = this;
    if (chatId !== undefined) this.left(chatId);
    return [...this.drafts].map(([id, text]) => ({ chatId: id, text }));
  }

  /** Put a kept text into the empty box of the displayed chat. */
  insert(text: string): boolean {
    if (this.chatId === undefined || this.options.feed.surface() !== "chat" || this.text() !== "") return false;
    this.setText(text);
    this.edited = true;
    this.sendDraft();
    return true;
  }

  /** Can the text be changed now? */
  get writable(): boolean { return this.chatId !== undefined && this.options.feed.surface() === "chat" && this.submission.state() !== "pending"; }
  get chat(): string | undefined { return this.chatId; }

  /** Put a text where the cursor is. */
  add(text: string): void {
    if (this.writable) this.editor.insertTextAtCursor(cleanText(text));
  }

  /** The whole text, as the user wrote it elsewhere. */
  replace(text: string): void {
    if (text === this.text()) return;
    this.setText(text);
    this.edited = true;
    this.sendDraft();
  }

  /** Add a quote, a prompt or comments below what is there; false when the box cannot take it. */
  append(part: string): boolean {
    if (!this.writable) return false;
    const text = withPart(this.text(), part);
    if (text.length > MESSAGE_CAP) return false;
    this.replace(text);
    return true;
  }

  /** Send a command of the agent; false when the box holds a message. */
  runCommand(name: string): boolean {
    if (!this.insert(`/${name}`)) return false;
    this.send(enterMode(this.facts()));
    return true;
  }

  private left(chatId: string): void {
    const text = this.text();
    if (text.trim() === "") this.drafts.delete(chatId);
    else this.drafts.set(chatId, text);
  }

  chatClosed(): void {
    if (this.chatId !== undefined) {
      this.drafts.delete(this.chatId);
      this.submissions.forget(this.chatId);
    }
    this.start();
  }

  private start(): void {
    this.chatId = undefined;
    this.editor = this.newEditor();
  }

  onFrame(frame: HostMessage): void {
    if (frame.t === "view") {
      if (frame.view === "show-chat") this.present(frame.chatId, frame.draft ?? "");
      return;
    }
    if (!("chatId" in frame) || typeof frame.chatId !== "string") return;
    if (frame.chatId !== this.chatId) {
      if (frame.t === "submission-state" && this.submissions.of(frame.chatId).answer(frame.state)?.clear === true) this.drafts.delete(frame.chatId);
      return;
    }
    switch (frame.t) {
      case "snapshot": this.loadHistory(); return;
      case "submission-state": {
        const answer = this.submission.answer(frame.state);
        if (answer?.clear !== true) return;
        this.editor.addToHistory(this.text());
        this.setText("");
        this.edited = false;
        this.sendDraft();
        return;
      }
      case "prompt-error":
        if (this.text() === "") this.setText(frame.draft);
        return;
      case "draft-recovered":
        if (frame.source === "continue") {
          this.applyContinueDraft(frame.text);
          return;
        }
        // The text here is newer than the copy a reconnect carries.
        if (frame.source !== "recovery" && this.text() !== "") return;
        this.setText(frame.text);
        this.edited = false;
        return;
      default:
    }
  }

  private present(chatId: string, draft: string): void {
    if (draft !== "") this.options.received?.(draft);
    if (chatId !== this.chatId) {
      if (this.chatId !== undefined) this.left(this.chatId);
      this.start();
      this.chatId = chatId;
      this.edited = false;
      this.historyLoaded = false;
      const known = this.drafts.get(chatId);
      const stored = draft === "" ? known : wholeText(known, draft);
      this.drafts.delete(chatId);
      this.setText(stored ?? draft);
      if (stored !== undefined && stored !== "") {
        this.edited = true;
        this.sendDraft();
      }
    } else if (this.edited || this.submission.state() !== "idle") {
      if (this.edited && this.submission.state() === "idle" && draftOf(this.text()) !== draft) this.sendDraft();
    } else if (draftOf(this.text()) !== draft) {
      this.setText(draft);
    }
  }

  private loadHistory(): void {
    if (this.historyLoaded) return;
    this.historyLoaded = true;
    for (const item of this.options.feed.transcript.items()) {
      if (item.type === "user" && item.text !== "") this.editor.addToHistory(cleanText(item.text));
    }
    for (const text of this.kept) this.editor.addToHistory(text);
  }

  send(mode: SubmissionMode, sendAt?: number): void {
    if (sendAt === undefined && this.runOwn()) return;
    const facts = this.facts();
    if (this.submission.state() === "pending" || !acceptsInput(facts) || facts.loadOverlayUp) return;
    const full = this.editor.getExpandedText();
    const { attachments } = this.options.feed.model.compose;
    if (attachments.some(file => file.pending === true)) return this.options.tell("A file is still being read. Try again in a moment.");
    const attachmentIds = attachments.filter(file => file.state === undefined && file.error === undefined).map(file => file.id);
    if (full.trim() === "" && attachmentIds.length === 0) {
      if (sendAt !== undefined) this.options.tell(SEND_LATER_COPY.empty);
      return;
    }
    if (full.length > MESSAGE_CAP) return this.options.tell(tooLongText(full.length));
    this.submission.begin();
    this.options.command("chat/send", { text: full, attachmentIds, mode, ...(sendAt === undefined ? {} : { sendAt }) });
  }

  /** Send the way Enter does not: now instead of queued, or the reverse. */
  sendOther(): void { this.send(alternateMode(this.facts())); }

  handleInput(data: string): void {
    if (this.submission.state() === "pending") return;
    const accepts = this.capturesViewportInput && data !== "\n" && (matchesKey(data, "enter") || matchesKey(data, "tab"));
    if (!accepts && (data === "\n" || !matchesKey(data, "enter"))) return this.editor.handleInput(data);
    if (accepts) {
      this.editor.handleInput("\t");
      const { line, col } = this.editor.getCursor();
      if (this.editor.getLines()[line]?.[col - 1] === "/") {
        // A directory: go on inside it. The editor asks for completions only
        // after a typed letter or a deletion, so do both.
        this.filling = true;
        this.editor.handleInput("x");
        this.filling = false;
        this.editor.handleInput("\x7f");
        return;
      }
      if (matchesKey(data, "tab")) return;
      // A command without arguments is now a whole message.
      const name = /^\/(\S+) $/.exec(this.text())?.[1];
      const command = this.commands().find(entry => entry.name === name);
      if (command === undefined || command.inputHint !== undefined) return;
      this.setText(`/${command.name}`);
    }
    this.send(enterMode(this.facts()));
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const above = this.above().length;
    return event.y < above ? undefined : this.editor.handleMouse({ ...event, y: event.y - above });
  }

  invalidate(): void { this.editor.invalidate(); }

  /** One line that says why the box is not simply waiting for a message. */
  private above(): string[] { return [...this.notice(), ...this.files(), ...this.state()]; }

  private notice(): string[] {
    const text = this.options.notice?.();
    return text === undefined ? [] : [this.options.theme.warning(cleanLine(text))];
  }

  private files(): string[] {
    const { theme, feed } = this.options;
    const { attachments, imageUnsupported } = feed.model.compose;
    if (attachments.length === 0) return [];
    const names = attachments.map(file => `${cleanLine(file.name)}${file.pending === true ? " (reading)" : file.error !== undefined || file.state !== undefined ? " (not usable)" : ""}`);
    return [
      `Files: ${names.join(", ")} ${theme.dim(`(${this.options.keys.name("menu")}: Attach files)`)}`,
      ...attachments.flatMap(file => file.error === undefined ? [] : [theme.warning(cleanLine(`${file.name}: ${file.error}`))]),
      ...(imageUnsupported ? [theme.warning("This agent does not support images. Remove the image to send your message.")] : []),
    ];
  }

  private state(): string[] {
    const { theme } = this.options;
    const facts = this.facts();
    const state = this.submission.state();
    const reason = composerReason(facts);
    if (state === "pending") return [theme.dim("Sending…")];
    if (state === "unconfirmed") return [theme.warning("Not confirmed: the connection was lost while this message was sent.")];
    if (reason !== null) return [reason.tone === "warn" ? theme.warning(reason.text) : theme.dim(reason.text)];
    if (facts.sendNowOffered) {
      const other = this.options.keys.name("sendOther");
      return [theme.dim(enterMode(facts) === "queue" ? `The agent works. Enter: queue  ${other}: send now` : `The agent works. Enter: send now  ${other}: queue`)];
    }
    const hint = facts.availableCommands?.find(command => this.text() === `/${command.name} `)?.inputHint;
    return hint === undefined ? [] : [theme.dim(`Arguments: ${cleanText(hint)}`)];
  }

  render(width: number): string[] {
    this.editor.borderColor = this.isFocused ? this.options.theme.accent : this.options.theme.border;
    return [...this.above().map(line => truncateToWidth(line, width)), ...this.editor.render(width)];
  }
}
