// The rows of the displayed chat: one component per item, kept by id.

import { Container } from "@earendil-works/pi-tui";
import type { Transcript, TranscriptChange } from "../../client/transcript.js";
import { findPattern, rowHolds } from "../../presentation/findInChat.js";
import { toolRunFacts, toolRuns } from "../../presentation/toolRuns.js";
import type { TurnReceipt } from "../../presentation/turnReceipt.js";
import type { TimelineItem, ToolItem } from "../../timeline/types.js";
import type { VisibilityMode } from "../../wire/visibilityMode.js";
import { cleanLine } from "../sanitize.js";
import { ChatRow, type RowContext } from "./chatRow.js";

function runText(items: readonly ToolItem[]): string {
  const { count, lines, kinds } = toolRunFacts(items);
  return [count, ...(lines === undefined ? [] : [`+${lines.added} -${lines.removed}`]), ...kinds.map(cleanLine)].join(", ");
}

/** A place in the transcript that survives another width and new rows. The
 * offset counts from the row's own first line: the mark of unseen text above it
 * comes and goes while the user is in another chat. */
export type TranscriptAnchor = { readonly id: string; readonly offset: number };

/** The search box over the transcript. */
type TranscriptFind = {
  /** Empty while nothing is searched. */
  query(): string;
  /** Lines of the last draw whose rows must be found again after rows opened or closed. */
  lines(): readonly number[];
  /** Where those rows are now. */
  moved(lines: readonly (number | undefined)[]): void;
  /** Lines on the screen: rows the search opened there stay open after it. */
  shown(): { readonly from: number; readonly to: number };
};

export class TranscriptView extends Container {
  private query = "";
  private pattern: RegExp | undefined;
  private readonly rows = new Map<string, ChatRow>();
  /** Everything open or closed, until the modes change. */
  private forced: boolean | undefined;
  private readonly context: RowContext;
  private notes: ReadonlyMap<string, readonly string[]> = new Map();
  private receipts: ReadonlyMap<string, TurnReceipt> = new Map();
  private unread: string | undefined;
  private unreadAbout = "";
  /** Runs of tool calls the user opened, by the id of their first row. */
  private readonly openRuns = new Set<string>();
  private runs: readonly { readonly key: string; readonly items: readonly ToolItem[]; readonly rows: readonly ChatRow[]; readonly text: string }[] = [];
  /** The rows changed since the runs were found. */
  private regroups = true;

  constructor(private readonly transcript: Transcript, context: RowContext, private readonly find?: TranscriptFind) {
    super();
    this.context = { ...context, mode: kind => this.mode(context.mode(kind)), allOpen: () => this.forced === true };
    this.apply({ kind: "reset" });
  }

  apply(change: TranscriptChange): void {
    if (change.kind === "none") return;
    this.regroups = true;
    if (change.kind === "reset") {
      this.reset();
      return;
    }
    const item = this.transcript.get(change.id);
    const row = this.rows.get(change.id);
    if (change.kind === "remove" || item === undefined) {
      if (row !== undefined) this.removeChild(row);
      this.rows.delete(change.id);
    } else if (row !== undefined) {
      row.update(item);
      if (this.pattern !== undefined) row.setFound(rowHolds(item, this.pattern));
    } else {
      const added = this.create(item);
      this.rows.set(change.id, added);
      this.addChild(added);
    }
  }

  private create(item: TimelineItem): ChatRow {
    const row = new ChatRow(item, this.context);
    row.setNotes(this.notes.get(item.id) ?? []);
    row.setReceipt(this.receipts.get(item.id));
    row.setUnread(item.id === this.unread ? this.unreadAbout : undefined);
    if (this.pattern !== undefined) row.setFound(rowHolds(item, this.pattern));
    return row;
  }

  override render(width: number): readonly string[] {
    const query = this.find?.query().trim() ?? "";
    if (this.find === undefined || query === this.query) return this.draw(width);
    const places = this.find.lines().map(line => this.anchorAt(line));
    this.search(query, this.find.shown());
    const drawn = this.draw(width);
    this.find.moved(places.map(place => place === undefined ? undefined : this.lineOf(place)));
    return drawn;
  }

  private draw(width: number): readonly string[] {
    if (this.regroups) this.group();
    return super.render(width);
  }

  /** Fold runs of finished tool calls, by the same rule as the web app. */
  private group(): void {
    this.regroups = false;
    const mode = this.context.mode("tool");
    const logical: (ChatRow | undefined)[] = [];
    if (mode !== "show" && mode !== "hide") {
      for (const [id, row] of this.rows) {
        if (id === this.unread) logical.push(undefined);
        if (row.finishedTool !== undefined) logical.push(row); else if (!row.isHidden) logical.push(undefined);
        if (row.hasEnd) logical.push(undefined);
      }
    }
    const before = new Map(this.runs.map(run => [run.key, run]));
    this.runs = toolRuns(logical).map(({ members: rows }) => {
      const items = rows.map(row => row.finishedTool!);
      const key = items[0]!.id;
      const old = before.get(key);
      // Counting changed lines compares files, so only for a run that changed.
      const same = old !== undefined && old.items.length === items.length && items.every((item, at) => item === old.items[at]);
      return { key, items, rows, text: same ? old.text : runText(items) };
    });
    const grouped = new Set<ChatRow>();
    for (const { key, rows, text } of this.runs) {
      const open = this.openRuns.has(key) || rows.some(row => row.isFound);
      rows.forEach((row, at) => {
        grouped.add(row);
        row.setRun(at === 0 ? { text, open, toggle: () => this.toggleRun(key, rows, open) } : open ? undefined : "folded");
      });
    }
    for (const row of this.rows.values()) if (!grouped.has(row)) row.setRun(undefined);
  }

  private toggleRun(key: string, rows: readonly ChatRow[], open: boolean): void {
    if (open) {
      this.openRuns.delete(key);
      for (const row of rows) row.setFound(false);
    } else this.openRuns.add(key);
    this.regroups = true;
  }

  /** Unfold the run that holds this row; false when it was in sight. */
  reveal(id: string): boolean {
    const row = this.rows.get(id);
    const run = row === undefined ? undefined : this.runs.find(({ rows }) => rows.includes(row));
    if (run === undefined || this.openRuns.has(run.key)) return false;
    this.openRuns.add(run.key);
    this.regroups = true;
    return true;
  }

  /** Open the rows that hold the text, and fold the others again. */
  private search(query: string, shown: { readonly from: number; readonly to: number }): void {
    this.query = query;
    this.pattern = findPattern(query);
    this.regroups = true;
    const keyOf = new Map(this.runs.flatMap(({ key, rows }) => rows.map(row => [row, key] as const)));
    let top = 0;
    for (const [id, row] of this.rows) {
      const visible = top < shown.to && top + row.height > shown.from;
      top += row.height;
      const item = this.transcript.get(id);
      const run = keyOf.get(row);
      // A run the search opened stays open with the rows that stay open in it.
      if (this.pattern === undefined && visible && row.isFound && run !== undefined) this.openRuns.add(run);
      row.setFound(this.pattern === undefined ? visible && "keep" : item !== undefined && rowHolds(item, this.pattern));
    }
  }

  /** Open or close the details of every tool, thought and compaction. */
  toggleDetails(): boolean {
    this.forced = !(this.forced ?? (this.context.mode("tool") === "show" && this.context.mode("reasoning") === "show"));
    this.decideAgain();
    return this.forced;
  }

  private mode(chosen: VisibilityMode): VisibilityMode {
    if (this.forced === undefined) return chosen;
    return this.forced ? "show" : chosen === "hide" ? "hide" : "collapsed";
  }

  /** The user chose another display mode. */
  modesChanged(): void {
    this.forced = undefined;
    this.decideAgain();
  }

  /** The mode counts again for every row and run. */
  private decideAgain(): void {
    this.openRuns.clear();
    this.regroups = true;
    for (const row of this.rows.values()) row.modeChanged();
  }

  /** The row at a line of the last draw. */
  anchorAt(line: number): TranscriptAnchor | undefined {
    let top = 0;
    for (const [id, row] of this.rows) {
      if (line < top + row.height) return { id, offset: line - top - row.markHeight };
      top += row.height;
    }
    return undefined;
  }

  /** Where that row is now; undefined when it is gone. */
  lineOf(anchor: TranscriptAnchor): number | undefined {
    let top = 0;
    /** The line of the run a folded row is in. */
    let runTop = 0;
    for (const [id, row] of this.rows) {
      if (!row.isFolded) runTop = top + row.markHeight;
      if (id === anchor.id) return row.isFolded && row.height === 0 ? runTop : top + Math.max(0, Math.min(row.markHeight + anchor.offset, row.height - 1));
      top += row.height;
    }
    return undefined;
  }

  /** The row is in the transcript, even while hidden or folded. */
  hasRow(id: string): boolean {
    return this.rows.has(id);
  }

  /** The first shown row at or after `id`; hidden and folded rows are skipped. */
  shownFrom(id: string): string | undefined {
    let found = false;
    for (const [rid, row] of this.rows) {
      if (!found) {
        if (rid !== id) continue;
        found = true;
      }
      if (row.height > row.markHeight) return rid;
    }
    return undefined;
  }

  /** The row's place in lines, including a mark above it. */
  placeOf(id: string): { readonly top: number; readonly height: number; readonly markHeight: number } | undefined {
    let top = 0;
    for (const [rid, row] of this.rows) {
      if (rid === id) return { top, height: row.height, markHeight: row.markHeight };
      top += row.height;
    }
    return undefined;
  }

  /** Mark the row where unseen text begins, and say what came since. */
  setUnread(id: string | undefined, about = ""): boolean {
    if (id === this.unread && about === this.unreadAbout) return false;
    if (this.unread !== undefined && id !== this.unread) this.rows.get(this.unread)?.setUnread(undefined);
    this.unread = id;
    this.unreadAbout = about;
    this.regroups = true;
    if (id !== undefined) this.rows.get(id)?.setUnread(about);
    return true;
  }

  /** The next line up or down from `line` with a message of the user, or with
   * the mark of unseen text. */
  stopFrom(line: number, step: 1 | -1): number | undefined {
    let top = 0;
    let before: number | undefined;
    for (const [id, row] of this.rows) {
      if (row.fromUser || id === this.unread) {
        if (step === -1 && top < line) before = top;
        if (step === 1 && top > line) return top;
      }
      top += row.height;
    }
    return before;
  }

  get empty(): boolean { return this.rows.size === 0; }

  /** Lines that belong below a row, by row id. */
  setNotes(notes: ReadonlyMap<string, readonly string[]>): void {
    if (notes.size === 0 && this.notes.size === 0) return;
    this.notes = notes;
    this.regroups = true;
    for (const [id, row] of this.rows) row.setNotes(notes.get(id) ?? []);
  }

  /** The line that closes a turn, below its last row. */
  setReceipts(receipts: readonly TurnReceipt[]): void {
    if (receipts.length === 0 && this.receipts.size === 0) return;
    this.regroups = true;
    this.receipts = new Map(receipts.map(receipt => [receipt.rowId, receipt]));
    for (const [id, row] of this.rows) row.setReceipt(this.receipts.get(id));
  }

  /** A replay keeps the rows it repeats, with their wrapped lines. */
  private reset(): void {
    const kept = new Map(this.rows);
    this.clear();
    this.rows.clear();
    for (const item of this.transcript.items()) {
      const row = kept.get(item.id) ?? this.create(item);
      row.update(item);
      if (this.pattern !== undefined) row.setFound(rowHolds(item, this.pattern));
      this.rows.set(item.id, row);
      this.addChild(row);
    }
  }
}
