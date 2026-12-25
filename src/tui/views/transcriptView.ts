// The rows of the displayed chat: one component per item, kept by id.

import { Container } from "@earendil-works/pi-tui";
import type { Transcript, TranscriptChange } from "../../client/transcript.js";
import { findPattern, rowHolds } from "../../presentation/findInChat.js";
import type { TurnReceipt } from "../../presentation/turnReceipt.js";
import type { TimelineItem } from "../../timeline/types.js";
import type { VisibilityMode } from "../../wire/visibilityMode.js";
import { ChatRow, type RowContext } from "./chatRow.js";

/** A place in the transcript that survives another width and new rows. The
 * offset counts from the row's own first line: the mark of unseen text above it
 * comes and goes while the user is in another chat. */
export type TranscriptAnchor = { readonly id: string; readonly offset: number };

/** The search box over the transcript. */
export type TranscriptFind = {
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

  constructor(private readonly transcript: Transcript, context: RowContext, private readonly find?: TranscriptFind) {
    super();
    this.context = { ...context, mode: kind => this.mode(context.mode(kind)) };
    this.apply({ kind: "reset" });
  }

  apply(change: TranscriptChange): void {
    if (change.kind === "none") return;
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
    if (this.find === undefined || query === this.query) return super.render(width);
    const places = this.find.lines().map(line => this.anchorAt(line));
    this.search(query, this.find.shown());
    const drawn = super.render(width);
    this.find.moved(places.map(place => place === undefined ? undefined : this.lineOf(place)));
    return drawn;
  }

  /** Open the rows that hold the text, and fold the others again. */
  private search(query: string, shown: { readonly from: number; readonly to: number }): void {
    this.query = query;
    this.pattern = findPattern(query);
    let top = 0;
    for (const [id, row] of this.rows) {
      const visible = top < shown.to && top + row.height > shown.from;
      top += row.height;
      const item = this.transcript.get(id);
      row.setFound(this.pattern === undefined ? visible && "keep" : item !== undefined && rowHolds(item, this.pattern));
    }
  }

  /** Open or close the details of every tool and thought. */
  toggleDetails(): boolean {
    this.forced = !(this.forced ?? (this.context.mode("tool") === "show" && this.context.mode("reasoning") === "show"));
    for (const row of this.rows.values()) row.modeChanged();
    return this.forced;
  }

  private mode(chosen: VisibilityMode): VisibilityMode {
    if (this.forced === undefined) return chosen;
    return this.forced ? "show" : chosen === "hide" ? "hide" : "collapsed";
  }

  /** The user chose another display mode. */
  modesChanged(): void {
    this.forced = undefined;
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
    for (const [id, row] of this.rows) {
      if (id === anchor.id) return top + Math.max(0, Math.min(row.markHeight + anchor.offset, row.height - 1));
      top += row.height;
    }
    return undefined;
  }

  /** Mark the row where unseen text begins, and say what came since. */
  setUnread(id: string | undefined, about = ""): void {
    if (id === this.unread && about === this.unreadAbout) return;
    if (this.unread !== undefined && id !== this.unread) this.rows.get(this.unread)?.setUnread(undefined);
    this.unread = id;
    this.unreadAbout = about;
    if (id !== undefined) this.rows.get(id)?.setUnread(about);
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
    for (const [id, row] of this.rows) row.setNotes(notes.get(id) ?? []);
  }

  /** The line that closes a turn, below its last row. */
  setReceipts(receipts: readonly TurnReceipt[]): void {
    if (receipts.length === 0 && this.receipts.size === 0) return;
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
