// Where the text begins that arrived while the user did not look. The server's
// own mark waits for a key and goes with the first one, which may be the one
// that scrolls to it; so this client keeps its own from what it saw arrive.

import type { HostMessage } from "../wire/protocol.js";

type UnreadLine = {
  /** `away`: the user does not see what comes now. */
  onFrame(frame: HostMessage, away: boolean): void;
  /** The first row the user did not see. */
  row(): string | undefined;
  /** The user says that all is read. */
  clear(): void;
};

export function createUnreadLine(): UnreadLine {
  let shown: string | undefined;
  let row: string | undefined;
  /** The user was here since the row was marked: the next absence has a line of its own. */
  let seen = true;
  const mark = (id: string): void => { row = id; seen = false; };
  return {
    onFrame(frame, away) {
      if (frame.t === "view") {
        const next = frame.view === "show-chat" ? frame.chatId : undefined;
        if (next !== shown) row = undefined;
        shown = next;
        return;
      }
      if (!away) seen = true;
      if (shown === undefined || !("chatId" in frame) || frame.chatId !== shown) return;
      if (frame.t === "snapshot") {
        if (frame.childId === undefined && frame.firstUnseenItemId != null) mark(frame.firstUnseenItemId);
      } else if (frame.t === "op") {
        const id = frame.op.kind === "append" ? frame.op.item?.id : undefined;
        if (away && seen && frame.childId === undefined && id !== undefined) mark(id);
      } else if (frame.t === "submission-state" && frame.state === "accepted") row = undefined;
    },
    row: () => row,
    clear() { row = undefined; seen = true; },
  };
}
