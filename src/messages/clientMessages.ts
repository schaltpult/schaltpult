// The browser's local message sink (messages refactor 4C). Pure: no DOM, no
// node. A fact only the browser knows (the socket's state, a pop-up's fate, a
// local composer check) is raised into the same message bar through the same
// catalog code and keyed API as a host message, without a host round trip.
//
// Host-owned entries arrive through `MessageCenter` frames and are replaced by
// the host snapshot; entries raised here are local session facts and are never
// part of that snapshot.

import type { CatalogParams } from "./catalog.js";
import { composeMessage } from "./compose.js";
import type { MessageOptions } from "./compose.js";
import type { MessageCode, MessageScope, UserMessage } from "./model.js";

export type ClientMessagePorts = {
  now(): number;
  set(message: UserMessage): void;
  clear(key: string): void;
};

export type ClientMessageSink = {
  /** Show a local message; returns it. */
  raise<C extends MessageCode>(code: C, scope: MessageScope, ...rest: ClientRaiseRest<C>): UserMessage;
  /** Withdraw one local message by key. */
  clear(key: string): boolean;
};

type ClientRaiseOptions = Omit<MessageOptions, "owner" | "episode">;

type ClientRaiseRest<C extends MessageCode> = [CatalogParams[C]] extends [undefined]
  ? [params?: undefined, opts?: ClientRaiseOptions]
  : [params: CatalogParams[C], opts?: ClientRaiseOptions];

export function createClientMessages(ports: ClientMessagePorts): ClientMessageSink {
  const live = new Set<string>();
  return {
    raise<C extends MessageCode>(code: C, scope: MessageScope, ...rest: ClientRaiseRest<C>): UserMessage {
      const params = rest[0] as CatalogParams[C];
      const opts = rest[1];
      const message = composeMessage(code, scope, params, opts, ports.now());
      live.add(message.key);
      ports.set(message);
      return message;
    },
    clear(key) {
      if (!live.delete(key)) return false;
      ports.clear(key);
      return true;
    },
  };
}
