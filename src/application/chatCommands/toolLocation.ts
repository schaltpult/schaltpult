// tool/open-location: store lookup and relative-path base directory.

import type { ChatAggregate } from "../../chat/chatTypes.js";
import { childNodeOf } from "../../subagents/childNode.js";
import { ownerInScope, type AnsweredPermission } from "../../wire/interactionTypes.js";

// ---------------------------------------------------------------------------
// Tool locations
// ---------------------------------------------------------------------------

/** A bounded `tool/open-location` target: a stored tool row, or a permission card's
 * location (a pending card, or a settled card's frozen location list). */
type ToolLocationTarget =
  | { toolCallId: string; locationIndex: number }
  | { interactionId: string; index: number };

type LocatedToolLocation = {
  location: { path: string; line?: number } | undefined;
  cwd: string;
};

type ToolLocationOptions = {
  /** The child the view displays, or undefined for the root chat. The tool row is read from that
   * scope's own snapshot, the permission card is filtered to that scope's owner, and in a child
   * view the cwd is the call's receipt-time dir, then the child's effective dir, then the root's. */
  displayedChildId: string | undefined;
};

/** `tool/open-location`: find the stored location and the directory its relative path resolves
 * against. Containment and opening stay in each host. */
export function locateToolLocation(
  entry: {
    chat: Pick<ChatAggregate, "childNodes" | "snapshot" | "pendingInteractions"> & {
      /** Optional for hand-built test stubs; live aggregates carry it. */
      answeredPermissions?: () => readonly AnsweredPermission[] | undefined;
    };
    cwd: string;
  },
  target: ToolLocationTarget,
  options: ToolLocationOptions,
): LocatedToolLocation {
  const displayed = options.displayedChildId;
  const node = displayed === undefined
    ? undefined
    : childNodeOf(entry.chat, displayed);
  let cwd = entry.cwd;
  if ("interactionId" in target) {
    const pending = entry.chat.pendingInteractions().find(
      (c) => c.kind === "permission" && c.interactionId === target.interactionId
        && ownerInScope(c, displayed),
    );
    const card = pending?.kind === "permission" ? pending : undefined;
    const settled = card === undefined
      ? (entry.chat.answeredPermissions?.() ?? []).find(
          (c) => c.interactionId === target.interactionId && ownerInScope(c, displayed),
        )
      : undefined;
    const location = card !== undefined
      ? card.locations[target.index]
      : settled?.locations?.[target.index];
    if (displayed !== undefined) cwd = node?.effectiveDirs().cwd ?? entry.cwd;
    return { location, cwd };
  }
  const items = displayed === undefined ? entry.chat.snapshot().items : node?.snapshot().items ?? [];
  const item = items.find((i) => i.type === "tool" && i.toolCallId === target.toolCallId);
  const location = item?.type === "tool" ? item.locations?.[target.locationIndex] : undefined;
  if (displayed !== undefined) {
    cwd = node?.receiptContext(target.toolCallId)?.cwd ?? node?.effectiveDirs().cwd ?? entry.cwd;
  }
  return { location, cwd };
}
