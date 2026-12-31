// The web app's local message keys and the one sink bound to the window's bar
// (messages refactor 4C). Facts only this browser knows (the socket, a pop-up,
// a local composer check) reach the bar through the same catalog codes and
// keyed API as host messages.

import { createClientMessages } from "../messages/clientMessages.js";
import { clientStatusSink, type StatusSink } from "../messages/deliveryMessages.js";
import type { MessageSurface } from "./ports.js";

/** One local slot per source; a newer sentence replaces it in place. */
export const LOCAL_KEYS = {
  connection: "connection:local",
  reconnecting: "connection:local:reconnecting",
  unreachable: "connection:local:unreachable",
  build: "connection:local:build",
  clone: "ticket:local:clone",
  duplicate: "ticket:local:duplicate",
  /** Shell-level slots: the pending chat switch, the Running announcement
   * fallback and a project-drawer refusal shown outside the drawer. */
  loading: "status:loading",
  overview: "status:overview",
  projects: "status:projects",
} as const;

export function createLocalStatus(bar: Pick<MessageSurface, "set" | "clear">, now: () => number = Date.now): StatusSink {
  return clientStatusSink(createClientMessages({
    now,
    set: message => bar.set(message),
    clear: key => bar.clear(key),
  }));
}
