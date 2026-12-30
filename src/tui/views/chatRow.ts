// One transcript row. It keeps its lines until its item changes, so a streamed
// token renders one row and not the whole transcript.

import { SHARED_TERMS } from "../../presentation/commandCopy.js";
import { Markdown, truncateToWidth, visibleWidth, wrapTextWithAnsi, type Component, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";
import type { TurnReceipt } from "../../presentation/turnReceipt.js";
import { JOINED_TEXT } from "../../presentation/queueText.js";
import type { CompactionItem, PlanItem, TimelineItem, ToolItem, UserItem } from "../../timeline/types.js";
import { foldSign } from "../foldSign.js";
import { cleanLine, cleanText } from "../sanitize.js";
import type { Theme } from "../theme.js";
import { diffTotals } from "../../presentation/diffView.js";
import { isSuccessStatus } from "../../presentation/toolRuns.js";
import type { DisplayModeKind, VisibilityMode } from "../../wire/visibilityMode.js";
import { COPY_WORD, toolDetails, type CopyTarget, type SessionLine } from "./toolDetails.js";

const TOOL_STATUS: Readonly<Record<ToolItem["status"], readonly [symbol: string, word: string]>> = {
  running: ["…", "running"],
  done: ["✓", "done"],
  failed: ["✗", "failed"],
  paused: ["‖", "paused"],
  cancelled: ["⊘", "cancelled"],
  "cancel-requested": ["…", "cancelling"],
};

function unreadLine(width: number, about: string): string {
  const text = `── New since you left${about === "" ? "" : `: ${about}`} `;
  return truncateToWidth(text + "─".repeat(Math.max(0, width - text.length)), width);
}

/** Before a message of the user in the dense layout. */
const PROMPT = "> ";

/** Markdown keeps its parsed blocks between updates of one message. */
type Body = { text: string; view: Markdown };

/** What the rows of one transcript share. */
export type RowContext = {
  readonly theme: Theme;
  mode(kind: DisplayModeKind): VisibilityMode;
  /** The user opened the details of every row. */
  allOpen?(): boolean;
  /** An empty line only before a message of the user, and no line for who speaks. */
  dense?(): boolean;
  copy(text: string): void;
  /** Go to a subagent; undefined: to the root conversation. */
  openSession?(childId: string | undefined): void;
};

/** A run of finished tool calls folds into one line, which its first row draws.
 * The others are "folded": only what belongs below them stays. */
type RunPart = { readonly text: string; readonly open: boolean; toggle(): void } | "folded" | undefined;
export class ChatRow implements Component {
  private run: RunPart;
  private item: TimelineItem;
  private body: Body | undefined;
  private width = -1;
  private lines: readonly string[] = [];
  private markLines = 0;
  /** Empty lines above the row's first line at the last draw. */
  private gap = 1;
  private notes: readonly string[] = [];
  private receipt: TurnReceipt | undefined;
  /** What came since the user left; undefined: nothing begins here. */
  private unread: string | undefined;

  /** The user opened or closed this row; it wins over the display mode. */
  private choice: boolean | undefined;
  /** The search found its text in here, so the row is open while it lasts. */
  private found = false;
  /** Where a click copies, by drawn line. */
  private copies: readonly CopyTarget[] = [];
  /** Lines that lead to another conversation. */
  private sessions: readonly SessionLine[] = [];
  private readonly theme: Theme;

  constructor(item: TimelineItem, private readonly context: RowContext) {
    this.item = item;
    this.theme = context.theme;
  }

  /** Lines at the last draw. */
  get height(): number { return this.lines.length; }
  /** How many of them are the mark of unseen text, above the row itself. */
  get markHeight(): number { return this.markLines; }
  get fromUser(): boolean { return this.item.type === "user"; }
  /** The call this row shows, when it may fold into a run. */
  get finishedTool(): ToolItem | undefined { return this.item.type === "tool" && isSuccessStatus(this.item.status) ? this.item : undefined; }
  /** Nothing of the item itself is drawn. */
  get isHidden(): boolean { return this.hidden; }
  /** Something stands below the item: answers or the end of the turn. */
  get hasEnd(): boolean { return this.notes.length > 0 || this.receipt !== undefined; }
  get isFound(): boolean { return this.found; }
  get isFolded(): boolean { return this.run === "folded"; }

  setRun(run: RunPart): void {
    const { run: before } = this;
    this.run = run;
    if (typeof run === "object" && typeof before === "object" ? run.text !== before.text || run.open !== before.open : run !== before) this.width = -1;
  }

  /** Lines below the row, already cleaned: the answers given after it. */
  setNotes(notes: readonly string[]): void {
    if (notes.length === this.notes.length && notes.every((note, index) => note === this.notes[index])) return;
    this.notes = notes;
    this.width = -1;
  }

  setReceipt(receipt: TurnReceipt | undefined): void {
    if (receipt?.text === this.receipt?.text) return;
    this.receipt = receipt;
    this.width = -1;
  }

  /** Text the user has not seen begins with this row. */
  setUnread(unread: string | undefined): void {
    if (unread === this.unread) return;
    this.unread = unread;
    this.width = -1;
  }

  /** The display modes changed: they decide again for every row. */
  modeChanged(): void {
    this.choice = undefined;
    if (this.item.type === "tool" || this.item.type === "thought" || this.item.type === "compaction") this.width = -1;
  }

  private mode(): VisibilityMode { return this.context.mode(this.item.type === "thought" ? "reasoning" : "tool"); }

  /** Details of a tool or thought; the modes mean what they mean in the web app. */
  private get open(): boolean {
    if (this.found) return true;
    if (this.choice !== undefined) return this.choice;
    // No display mode is about compactions: the summary stays folded.
    if (this.item.type === "compaction") return this.context.allOpen?.() === true;
    const mode = this.mode();
    if (mode !== "auto") return mode === "show";
    return this.item.type === "thought" ? this.item.endedAt === undefined : this.item.type === "tool" && this.item.status === "failed";
  }

  /** A failed tool stays visible as one line. */
  private get hidden(): boolean {
    const { item } = this;
    return (item.type === "thought" || (item.type === "tool" && item.status !== "failed")) && this.mode() === "hide";
  }

  private opens(): boolean { return this.item.type === "tool" || ((this.item.type === "thought" || this.item.type === "compaction") && this.item.text.trim() !== ""); }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type !== "click" || event.button !== "left") return undefined;
    let y = event.y - this.markLines;
    if (typeof this.run === "object") {
      if (y === this.gap) {
        this.run.toggle();
        return { handled: true };
      }
      if (!this.run.open) return undefined;
      y -= this.gap + 1;
    }
    const target = this.copies.find(({ line, from }) => line === y && event.x >= from && event.x < from + COPY_WORD.length);
    if (target !== undefined) {
      this.context.copy(target.text);
      return { handled: true };
    }
    const session = this.sessions.find(({ line }) => line === y);
    if (session !== undefined && this.context.openSession !== undefined) {
      this.context.openSession(session.childId);
      return { handled: true };
    }
    if (y !== this.gap || this.hidden || this.isFolded || !this.opens()) return undefined;
    this.choice = !this.open;
    this.found = false;
    this.width = -1;
    return { handled: true };
  }

  /** Does the search text stand in this row? `false` folds it again, `"keep"` leaves it open. */
  setFound(found: boolean | "keep"): void {
    if (!this.opens() || (found === true) === this.found) return;
    if (found === "keep") this.choice = true;
    this.found = found === true;
    this.width = -1;
  }

  update(item: TimelineItem): void {
    if (item === this.item) return;
    this.item = item;
    this.width = -1;
  }

  invalidate(): void {
    this.width = -1;
    this.body?.view.invalidate();
  }

  render(width: number): readonly string[] {
    if (width !== this.width) {
      this.copies = [];
      this.sessions = [];
      const { run } = this;
      // One blank line before every row separates speakers without a frame.
      this.gap = this.dense && !this.fromUser ? 0 : 1;
      const gap = this.gap === 1 ? [""] : [];
      const folded = this.hidden || run === "folded" || run?.open === false;
      const lines = [...(folded ? [] : this.content(width)), ...this.notes.flatMap(note => wrapTextWithAnsi(note, width))];
      if (this.receipt !== undefined) lines.push(this.theme.dim(truncateToWidth(this.receipt.text, width)));
      const own = lines.length === 0 ? [] : [...(folded && typeof run === "object" ? [] : gap), ...lines];
      const row = typeof run === "object" ? [...gap, this.runLine(run, width), ...own] : own;
      const mark = this.unread === undefined ? [] : [...(this.dense ? [] : [""]), this.theme.accent(unreadLine(width, this.unread))];
      this.lines = [...mark, ...row];
      this.markLines = mark.length;
      this.width = width;
    }
    return this.lines;
  }

  private get dense(): boolean { return this.context.dense?.() === true; }

  private content(width: number): readonly string[] {
    const { item, theme } = this;
    switch (item.type) {
      case "user":
        if (this.dense) return this.densePrompt(item, width);
        return [
          truncateToWidth(`${this.speaker("You", theme.accent, item.text)}${item.joined === true ? `  ${theme.dim(JOINED_TEXT)}` : ""}`, width),
          ...this.plain(item.text, width),
          ...(item.attachments ?? []).map(file => theme.dim(truncateToWidth(`[${cleanLine(file.kind) || "file"}: ${cleanLine(file.name)}]`, width))),
        ];
      case "agent":
        if (this.dense) return this.withCopy(this.markdown(item.text, width), item.text, width);
        return [this.speaker("Agent", text => text, item.text), ...this.markdown(item.text, width)];
      case "thought":
        return [
          theme.dim(`${this.sign()}${item.endedAt === undefined ? "Thinking…" : "Thought"}`),
          ...(this.open ? this.plain(item.text, width).map(line => theme.dim(line)) : []),
        ];
      case "tool":
        return this.tool(item, width);
      case "plan":
        return this.plan(item, width);
      case "compaction":
        return this.compaction(item, width);
      case "sessionMessage":
        return this.titled(cleanLine(item.label), theme.bold, item.content, width);
      case "notice":
        return this.labelled(item.tone === "error" ? "Error" : item.tone === "warning" ? "Warning" : "Note",
          item.tone, [item.text, item.subLine].filter(Boolean).join("\n"), width);
      case "crash":
        return this.labelled("Crashed", "error", item.text, width);
      case "stderr":
        return this.labelled("Agent log", undefined, item.text, width).map(line => theme.dim(line));
      case "image":
        return [theme.dim(truncateToWidth(`[Image: ${cleanLine(item.alt ?? item.title ?? "")} ${item.width}x${item.height}]`, width))];
      case "placeholder":
        return [theme.dim(truncateToWidth(`[${cleanLine(item.label)}]`, width))];
      default:
        // A newer server may send rows this client does not know yet.
        return [theme.dim(truncateToWidth(`[Not shown here: ${cleanLine(String((item as { type: unknown }).type))}]`, width))];
    }
  }

  /** `>` stands for the speaker; the text begins beside it. */
  private densePrompt(item: UserItem, width: number): readonly string[] {
    const { theme } = this;
    const room = Math.max(1, width - PROMPT.length);
    const files = (item.attachments ?? []).map(file => theme.dim(truncateToWidth(`[${cleanLine(file.kind) || "file"}: ${cleanLine(file.name)}]`, room)));
    const text = item.text.trim() === "" ? [] : this.plain(item.text, room);
    const lines = [...text, ...files].map((line, at) => (at === 0 ? theme.bold(theme.accent(PROMPT)) : " ".repeat(PROMPT.length)) + line);
    if (lines.length === 0) lines.push(theme.bold(theme.accent(PROMPT)));
    if (item.joined === true) lines.push(theme.dim(truncateToWidth(`${" ".repeat(PROMPT.length)}${JOINED_TEXT}`, width)));
    return this.withCopy(lines, item.text, width);
  }

  /** The word to click stands after the last line, or below it when that is full. */
  private withCopy(lines: readonly string[], text: string, width: number): readonly string[] {
    if (text.trim() === "") return lines;
    // Markdown fills its lines with spaces.
    const last = (lines[lines.length - 1] ?? "").trimEnd();
    const from = visibleWidth(last) + 2;
    const fits = lines.length > 0 && from + COPY_WORD.length <= width;
    this.copies = [{ line: this.gap + lines.length - (fits ? 1 : 0), from: fits ? from : 0, text }];
    const word = this.theme.dim(COPY_WORD);
    return fits ? [...lines.slice(0, -1), `${last}  ${word}`] : [...lines, word];
  }

  /** Who speaks, and a word to click that copies the whole text. */
  private speaker(name: string, style: (text: string) => string, text: string): string {
    if (text.trim() === "") return this.theme.bold(style(name));
    this.copies = [{ line: 1, from: name.length + 2, text }];
    return `${this.theme.bold(style(name))}  ${this.theme.dim(COPY_WORD)}`;
  }

  private runLine({ open, text }: Exclude<RunPart, "folded" | undefined>, width: number): string {
    return truncateToWidth(`${foldSign(open)}${this.theme.success(TOOL_STATUS.done[0])} ${text}`, width);
  }

  /** `▸` can be opened, `▾` can be closed. */
  private sign(): string { return this.opens() ? foldSign(this.open) : ""; }

  /** `lead`: styled text of this client before it. */
  private plain(text: string, width: number, lead = ""): string[] {
    return wrapTextWithAnsi(lead + cleanText(text).trimEnd(), width);
  }

  private markdown(raw: string, width: number): readonly string[] {
    const text = cleanText(raw);
    if (this.body === undefined) {
      this.body = { text, view: new Markdown(text, 0, 0, this.theme.markdown, undefined, { renderLatex: false }) };
    } else if (this.body.text !== text) {
      this.body.text = text;
      this.body.view.setText(text);
    }
    return this.body.view.render(width);
  }

  private labelled(label: string, tone: "error" | "warning" | undefined, text: string, width: number): string[] {
    const style = tone === "error" ? this.theme.error : tone === "warning" ? this.theme.warning : this.theme.dim;
    return this.titled(label, style, text, width);
  }

  /** A title above its text; dense: before it. */
  private titled(title: string, style: (text: string) => string, text: string, width: number): string[] {
    if (this.dense && text.trim() !== "") return this.plain(text, width, `${style(`${title}:`)} `);
    return [truncateToWidth(style(title), width), ...this.plain(text, width)];
  }

  private tool(item: ToolItem, width: number): string[] {
    const { theme } = this;
    const [symbol, word] = TOOL_STATUS[item.status] ?? ["?", cleanLine(String(item.status))];
    const style = item.status === "failed" ? theme.error : item.status === "done" ? theme.success : item.status === "cancelled" ? theme.dim : theme.warning;
    const diffs = item.diffs?.length ?? 0;
    const totals = diffTotals(item);
    const facts = [word, ...(diffs === 0 ? [] : [`${diffs} changed file${diffs === 1 ? "" : "s"} +${totals.added} -${totals.removed}`])].join(", ");
    const details = this.open ? toolDetails(item, theme, width) : undefined;
    // Below the title.
    const above = this.gap + 1;
    this.copies = (details?.copies ?? []).map(target => ({ ...target, line: target.line + above }));
    this.sessions = (details?.sessions ?? []).map(target => ({ ...target, line: target.line + above }));
    // The state comes first: a long title must not push it out of sight.
    return [
      truncateToWidth(`${this.sign()}${style(symbol)} ${theme.dim(`${facts}:`)} ${cleanLine(item.title)}`, width),
      ...(details?.lines ?? []),
    ];
  }

  private compaction(item: CompactionItem, width: number): string[] {
    const { theme } = this;
    return [
      theme.dim(truncateToWidth(`${this.sign()}${cleanLine(item.label)}`, width)),
      ...(item.error === undefined ? [] : this.plain(item.error, width).map(line => theme.error(line))),
      ...(this.open && this.opens() ? this.markdown(item.text, width) : []),
    ];
  }

  private plan(item: PlanItem, width: number): string[] {
    const head = this.theme.bold(SHARED_TERMS.sidebar.plan);
    if (item.markdownHtml !== undefined) {
      const path = item.path === undefined ? [] : this.plain(cleanLine(item.path), width).map(line => this.theme.dim(line));
      return [head, ...path, ...this.plain(textOfHtml(item.markdownHtml), width)];
    }
    if (item.entries.length === 0) return [head, this.theme.dim(truncateToWidth(cleanLine(item.emptyLabel), width))];
    return [head, ...item.entries.flatMap(entry =>
      wrapTextWithAnsi(`${cleanLine(entry.glyph)} ${cleanLine(entry.content)} (${cleanLine(entry.statusLabel)})`, width))];
  }
}

const ENTITIES: Readonly<Record<string, string>> = { "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&#x27;": "'", "&nbsp;": " ", "&amp;": "&" };

/** The readable text of a host-rendered plan; the source rides the row for exports. */
function textOfHtml(html: string): string {
  return html
    .replace(/<li[^>]*>/g, "- ")
    .replace(/<br\s*\/?>|<\/(?:p|li|h[1-6]|pre|tr|blockquote)>/g, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&(?:lt|gt|quot|#39|#x27|nbsp|amp);/g, entity => ENTITIES[entity]!)
    .replace(/\n{2,}/g, "\n");
}
