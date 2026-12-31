// Session cursors (`cursor_update`) and the positions a chat can be forked at or
// rewound to.
// The agent announces every position; nothing here guesses one. Pure state: no
// RPC, no emission. The aggregate owns when placements are applied to rows.

import type { ForkAction, TimelineItem } from "../timeline/types.js";
import type { NormalizedCursor } from "../protocol/normalized.js";
import { isPlainObject } from "../util/guards.js";

/** The anchor types that name a timeline row, with the wire field holding the id. */
const ANCHOR_ID_FIELD = {
  user_message: "messageId",
  agent_message: "messageId",
  agent_thought: "messageId",
  session_message: "messageId",
  tool_call: "toolCallId",
  compaction: "compactionId",
} as const;

type AnchorType = keyof typeof ANCHOR_ID_FIELD;
type CursorAnchor = { type: AnchorType; id: string; position: "before" | "after" };

/** The timeline as the placement rules read it. */
export type CursorTimeline = {
  /** Live rows in timeline order (read-only). */
  rows: readonly TimelineItem[];
  /** The row an anchored entity is shown as; undefined = this client does not hold it. */
  rowOf(type: AnchorType, id: string): string | undefined;
  /** The entity's first row, where one entity spans several (default: `rowOf`). */
  firstRowOf?(type: AnchorType, id: string): string | undefined;
  /** The entity's last row, including its image/placeholder rows (default: `rowOf`). */
  lastRowOf?(type: AnchorType, id: string): string | undefined;
};

type ForkPoint = { cursorId: string; action: ForkAction };

type Cursor = { anchor?: CursorAnchor; unplaceable: boolean; fork: boolean; rewind: boolean };

function parseAnchor(raw: Record<string, unknown>): CursorAnchor | undefined {
  const { type, position } = raw;
  if (typeof type !== "string" || !Object.hasOwn(ANCHOR_ID_FIELD, type)) return undefined;
  if (position !== "before" && position !== "after") return undefined;
  const id = raw[ANCHOR_ID_FIELD[type as AnchorType]];
  return typeof id === "string" && id.length > 0 ? { type: type as AnchorType, id, position } : undefined;
}

/** Rows the host adds between entities; they are no part of the session history. */
function isHostRow(item: TimelineItem): boolean {
  return item.type === "notice" || item.type === "stderr" || item.type === "crash" || item.type === "plan";
}

export function createForkCursors() {
  let cursors = new Map<string, Cursor>();
  let replaced: Map<string, Cursor> | undefined;

  return {
    /** Upsert by `cursorId`. The first anchor is kept; `capabilities` is replaced
     * as a whole, cleared by null and unchanged when omitted. */
    apply(update: NormalizedCursor): void {
      const { cursorId, capabilities, anchor } = update;
      const cursor = cursors.get(cursorId) ?? { unplaceable: false, fork: false, rewind: false };
      if (cursor.anchor === undefined && !cursor.unplaceable && isPlainObject(anchor)) {
        const parsed = parseAnchor(anchor);
        if (parsed === undefined) cursor.unplaceable = true;
        else cursor.anchor = parsed;
      }
      if (capabilities !== undefined) {
        cursor.fork = isPlainObject(capabilities) && isPlainObject(capabilities.fork);
        cursor.rewind = isPlainObject(capabilities) && isPlainObject(capabilities.rewind);
      }
      // Re-inserted, so iteration order is announcement order (the newest wins).
      cursors.delete(cursorId);
      cursors.set(cursorId, cursor);
    },
    /** The agent rejected this cursor: stop offering it. A position it cannot rewind
     * to (before a compaction, say) can still be a fork point. */
    drop(cursorId: string, capability: "fork" | "rewind" = "fork"): void {
      if (capability === "fork") cursors.delete(cursorId);
      else {
        const cursor = cursors.get(cursorId);
        if (cursor !== undefined) cursor.rewind = false;
      }
    },
    has: (cursorId: string): boolean => cursors.has(cursorId),
    /** Where a rewind to this cursor cuts; undefined = the position is not in this
     * timeline. `row` is the first row that goes: host rows right after the anchor
     * stay. `child`: a subagent first announced after this row, or a later one, goes. */
    rewindCut(timeline: CursorTimeline, cursorId: string): { row: number; child: number } | undefined {
      const anchor = cursors.get(cursorId)?.anchor;
      if (anchor === undefined) return undefined;
      const { rows } = timeline;
      const before = anchor.position === "before";
      const indexOf = (rowId: string | undefined): number => rowId === undefined ? -1 : rows.findIndex((row) => row.id === rowId);
      const only = timeline.rowOf(anchor.type, anchor.id);
      const child = indexOf(timeline.firstRowOf?.(anchor.type, anchor.id) ?? only);
      const index = before ? child : indexOf(timeline.lastRowOf?.(anchor.type, anchor.id) ?? only);
      if (index < 0 || child < 0) return undefined;
      if (before) return { row: index, child };
      let next = index + 1;
      while (next < rows.length && isHostRow(rows[next]!)) next++;
      return { row: next, child };
    },
    /** A rewind ends its own cursor and every cursor anchored to a removed row. Call it
     * before the rows go. */
    rewound(timeline: CursorTimeline, cursorId: string, removed: ReadonlySet<string>): void {
      cursors.delete(cursorId);
      for (const [id, { anchor }] of cursors) {
        const rowId = anchor === undefined ? undefined : timeline.rowOf(anchor.type, anchor.id);
        if (rowId !== undefined && removed.has(rowId)) cursors.delete(id);
      }
    },
    /** A full replay rebuilds the cursors; `rollback` brings the old set back. */
    beginReplay(): void {
      replaced = cursors;
      cursors = new Map();
    },
    commitReplay(): void {
      replaced = undefined;
    },
    rollbackReplay(): void {
      if (replaced === undefined) return;
      cursors = replaced;
      replaced = undefined;
    },
    /** The action each message row offers for one capability. `promptAfterNeighbour` is the v1 rule: the
     * position before a prompt sent here is announced `after` the entity preceding it. */
    placements(timeline: CursorTimeline, options: { promptAfterNeighbour: boolean; capability?: "fork" | "rewind" }): Map<string, ForkPoint> {
      const out = new Map<string, ForkPoint>();
      if (cursors.size === 0) return out;
      const { rows } = timeline;
      const indexOf = new Map(rows.map((row, index) => [row.id, index]));
      const neighbours = new Map<string, ForkPoint>();
      for (const [cursorId, cursor] of cursors) {
        const { anchor } = cursor;
        if (!cursor[options.capability ?? "fork"] || anchor === undefined) continue;
        const rowId = timeline.rowOf(anchor.type, anchor.id);
        const index = rowId === undefined ? undefined : indexOf.get(rowId);
        if (rowId === undefined || index === undefined) continue;
        if (anchor.position === "before") {
          if (anchor.type === "user_message") out.set(rowId, { cursorId, action: "edit" });
          continue;
        }
        if (anchor.type === "agent_message") out.set(rowId, { cursorId, action: "branch" });
        if (!options.promptAfterNeighbour) continue;
        const lastId = timeline.lastRowOf?.(anchor.type, anchor.id) ?? rowId;
        let next = (indexOf.get(lastId) ?? index) + 1;
        while (next < rows.length && isHostRow(rows[next]!)) next++;
        const prompt = rows[next];
        if (prompt?.type === "user") {
          neighbours.set(prompt.id, { cursorId, action: "edit" });
        } else if (prompt !== undefined && (prompt.type === "image" || prompt.type === "placeholder")
          && prompt.messageRole === "user" && prompt.messageId !== undefined) {
          // The prompt starts with its own image/placeholder row.
          const target = timeline.rowOf("user_message", prompt.messageId);
          if (target !== undefined) neighbours.set(target, { cursorId, action: "edit" });
        }
      }
      for (const [rowId, point] of neighbours) if (!out.has(rowId)) out.set(rowId, point);
      return out;
    },
    /** The cursor `after` the last entity held here, for a fork of the whole chat. */
    endCursor(timeline: CursorTimeline): string | undefined {
      let last = timeline.rows.length - 1;
      while (last >= 0 && isHostRow(timeline.rows[last]!)) last--;
      const lastRow = timeline.rows[last];
      if (lastRow === undefined) return undefined;
      let found: string | undefined;
      for (const [cursorId, { anchor, fork }] of cursors) {
        if (!fork || anchor?.position !== "after") continue;
        const rowId = timeline.lastRowOf?.(anchor.type, anchor.id) ?? timeline.rowOf(anchor.type, anchor.id);
        if (rowId === lastRow.id) found = cursorId;
      }
      return found;
    },
  };
}
export type ForkCursors = ReturnType<typeof createForkCursors>;
