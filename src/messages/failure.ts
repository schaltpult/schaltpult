// Typed failures at the edges. Pure: no DOM, no vscode.
//
// A handler returns `Result<T>` instead of choosing between notify, post and
// log; the boundary that owns the surface turns a `Failure` into a message.

import type { MessageCode, MessageScope } from "./model.js";

export type Failure = {
  code: MessageCode;
  /** Catalog parameters for `code`. */
  params?: object;
  /** The underlying error, for diagnostics only. Never shown. */
  cause?: unknown;
  /** Agent-authored text, shown only as attributed detail. */
  detail?: string;
  /**
   * Where the message belongs when the command's target is not its place
   * (4B: an option/favorite failure names the picker field it is about).
   */
  scope?: MessageScope;
  /** Replaces the center's default key (one live entry per chat, as before). */
  key?: string;
};

