// The port a chat aggregate raises its messages through (messages refactor 4A).
// Pure: no DOM, no vscode, no node. Each host builds one over its own
// `MessageCenter` (the VS Code panel's, or the project's on the server), so the
// same event raises the same message in both. Absent in hand-built aggregates
// (tests, doubles): the aggregate then writes its timeline rows exactly as before.

import { raiseUnchecked } from "./boundary.js";
import type { MessageCenter, RaiseOptions } from "./messageCenter.js";
import type { MessageCode, MessageScope, UserMessage } from "./model.js";

export type ChatMessagePort = {
  /** Raise a catalog message; `params` are the catalog's parameters for `code`. */
  raise(code: MessageCode, scope: MessageScope, params?: unknown, opts?: RaiseOptions): UserMessage | undefined;
  /** Withdraw one message by key. */
  clear(key: string): boolean;
  /** The user dismissed this live message's episode elsewhere (a chat command): remember it and withdraw it. */
  dismiss?(key: string, episode?: number): boolean;
  /**
   * Keep the full (redacted) technical text where "Details" opens it: the
   * diagnostics ring (web app) or the client log (VS Code). Returns the entry's
   * reference, or undefined when the host keeps none.
   */
  diagnose?(outcome: string, detail: string, chatId: string): number | undefined;
};


/** A port over one center; the typed `raise` overloads cannot see a runtime code. */
export function chatMessagePort(
  center: Pick<MessageCenter, "raise" | "clear" | "dismiss">,
  diagnose?: ChatMessagePort["diagnose"],
): ChatMessagePort {
  return {
    raise: (code, scope, params, opts) => raiseUnchecked(center, code, scope, params, opts),
    clear: (key) => center.clear(key),
    dismiss: (key, episode) => center.dismiss(key, episode),
    ...(diagnose === undefined ? {} : { diagnose }),
  };
}
