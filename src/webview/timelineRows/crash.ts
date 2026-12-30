// The crash row. Moved out of createTimelineView; it reads only what its
// parameters carry.

import { COMMAND_COPY } from "../../presentation/commandCopy.js";
import { h } from "../dom.js";
import { stderrTail } from "./stderr.js";
import type { CrashRowEnv, Item, RowHandle, RowCacheState } from "../timelineTypes.js";
import { rowId } from "../timelineTypes.js";

/** The prominent crash item: snippet pre-expanded, Reconnect action. */
export function buildCrashRow(item: Item, env: CrashRowEnv, rowCache: RowCacheState): RowHandle {
  const id = rowId(item);
  // Prominent crash item, snippet pre-expanded, Reconnect action
  const row = h("div", "row crash");
  row.dataset.id = id;
  const title = h("div");
  title.textContent = "⚠ Agent process exited unexpectedly";
  const text = h("div", "text");
  const tail = stderrTail(String(item.text ?? ""));
  text.textContent = tail.text;
  const reconnect = h("button", "btn-secondary");
  reconnect.textContent = COMMAND_COPY["recovery.reconnect"].label;
  // One intent per activation. The row is never removed
  // optimistically; busy clears only when the host fact changes.
  if (rowCache.reconnectInFlight) {
    reconnect.setAttribute("aria-busy", "true");
    reconnect.setAttribute("aria-disabled", "true");
  }
  reconnect.addEventListener("click", () => {
    if (rowCache.reconnectInFlight) return;
    rowCache.reconnectInFlight = true;
    reconnect.setAttribute("aria-busy", "true");
    reconnect.setAttribute("aria-disabled", "true");
    env.emit("chat/reconnect", { chatId: env.chatId() });
  });
  row.append(title, text, reconnect);
  return {
    el: row,
    resetReconnect() {
      rowCache.reconnectInFlight = false;
      reconnect.removeAttribute("aria-busy");
      reconnect.removeAttribute("aria-disabled");
    },
  };
}
