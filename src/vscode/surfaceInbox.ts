// The chat surface's inbound webview message route: the reset-all state-clear
// acknowledgement, the focus context signal, and the allow-listed intents.

import { CHAT_FOCUS_COMMAND } from "../wire/chatFocus.js";
import { RESET_STATE_CLEARED_COMMAND } from "../wire/resetState.js";
import { ALLOWED_COMMANDS } from "../wire/intentValidator.js";
import { isPlainObject } from "../util/guards.js";
import type { Log } from "../util/log.js";

export type SurfaceInbox = {
  /** The current chat surface; a retired surface's late message is inert. */
  isCurrent(): boolean;
  /** The webview acknowledged the reset-all state clear with this nonce. */
  stateCleared(nonce: unknown): void;
  /** The chat webview reported its keyboard focus. */
  focusChanged(focused: boolean): void;
  /** One allow-listed intent frame. */
  handleIntent(raw: Record<string, unknown>): Promise<void>;
  log: Log;
};

export function createSurfaceInbox(inbox: SurfaceInbox): (raw: unknown) => void {
  return (raw: unknown): void => {
    if (!inbox.isCurrent()) return;
    if (!isPlainObject(raw) || typeof raw.command !== "string") return;
    if (raw.command === RESET_STATE_CLEARED_COMMAND) {
      inbox.stateCleared(raw.nonce);
      return;
    }
    if (raw.command === CHAT_FOCUS_COMMAND) {
      inbox.focusChanged(raw.focused === true);
      return;
    }
    if (!ALLOWED_COMMANDS.has(raw.command)) {
      inbox.log.warn(
        `panel: dropped unknown webview message: ${String(raw.command)}`,
      );
      return;
    }
    void inbox.handleIntent(raw);
  };
}
