// The displayed transcript as ordered rows, for a renderer that keeps no rows
// of its own (the terminal). A frame names the row it changed, so only that row
// has to be rendered again. The DOM renderer applies the same ops to its
// elements directly (`src/webview/timelineView.ts`).

import type { TimelineItem } from "../timeline/types.js";
import type { HostFrame } from "./chatModel.js";

export type TranscriptChange =
  | { readonly kind: "reset" }
  | { readonly kind: "append" | "patch" | "remove"; readonly id: string }
  /** The op named no row this transcript holds, or was malformed. */
  | { readonly kind: "none" };

export type Transcript = {
  /** Rows in arrival order; do not modify. */
  items(): readonly TimelineItem[];
  get(id: string): TimelineItem | undefined;
  replace(frame: Pick<HostFrame<"snapshot">, "items">): TranscriptChange;
  apply(op: HostFrame<"op">["op"]): TranscriptChange;
  clear(): TranscriptChange;
};

const NONE: TranscriptChange = { kind: "none" };
const RESET: TranscriptChange = { kind: "reset" };

/** Rows without an id cannot be patched or removed, so they are not kept. The
 * host sends every timeline row with one. */
function isRow(item: unknown): item is TimelineItem {
  if (typeof item !== "object" || item === null) return false;
  const row = item as { id?: unknown; type?: unknown };
  return typeof row.id === "string" && row.id !== "" && typeof row.type === "string";
}

export function createTranscript(): Transcript {
  let rows: TimelineItem[] = [];
  /** Positions stay valid across appends and patches; a removal rebuilds them. */
  let index = new Map<string, number>();

  function install(items: readonly unknown[]): void {
    rows = items.filter(isRow);
    index = new Map(rows.map((row, position) => [row.id, position]));
  }

  return {
    items: () => rows,
    get: id => rows[index.get(id) ?? -1],
    replace(frame) {
      install(frame.items);
      return RESET;
    },
    clear() {
      install([]);
      return RESET;
    },
    apply(op) {
      if (op.kind === "append") {
        const item: unknown = op.item;
        if (!isRow(item)) return NONE;
        const at = index.get(item.id);
        if (at !== undefined) {
          rows[at] = item;
          return { kind: "patch", id: item.id };
        }
        index.set(item.id, rows.length);
        rows.push(item);
        return { kind: "append", id: item.id };
      }
      const at = op.id === undefined ? undefined : index.get(op.id);
      if (op.id === undefined || at === undefined) return NONE;
      if (op.kind === "remove") {
        install(rows.filter((_, position) => position !== at));
        return { kind: "remove", id: op.id };
      }
      const patch = (op.patch ?? {}) as { type?: unknown } & Record<string, unknown>;
      rows[at] = typeof patch.type === "string"
        ? { ...(patch as object), id: op.id } as TimelineItem
        : { ...rows[at]!, ...op.patch, id: op.id } as TimelineItem;
      return { kind: "patch", id: op.id };
    },
  };
}
