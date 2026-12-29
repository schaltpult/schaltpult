// Renderer side of the host MessageCenter (messages refactor 3A). Browser-safe:
// no DOM, no vscode. Feeds `message/set`, `message/clear` and `messages` frames
// into a message bar next to the client adapter's own entries, and remembers
// which keys the host owns so a snapshot replaces exactly those.

import type { MessageSurface } from "./ports.js";
import type { UserMessage } from "../messages/model.js";
import { parseHostUserMessage } from "../messages/hostMessage.js";
import { isPlainObject } from "../util/guards.js";

export type HostMessageFeed = {
  /** Apply one host frame; false when the frame is not a message frame. */
  apply(frame: unknown): boolean;
  /** Withdraw everything the host raised (the connection is gone). */
  reset(): void;
  /** The keys the host currently owns in the bar. */
  keys(): ReadonlySet<string>;
};

/** A host message the bar may show, or undefined for a malformed one. The host
 * stamp is forced: whatever arrives here is host-owned. */
export function acceptHostMessage(raw: unknown): UserMessage | undefined {
  return parseHostUserMessage(raw);
}

/**
 * `receivedAt`: the browser's own clock. A transient lives for a span measured on the
 * bar's clock, so its start is the moment it arrived here, not the host's `createdAt`
 * (the server may be another machine with a skewed clock). Absent: the host stamp stays.
 */
export function createHostMessageFeed(
  bar: Pick<MessageSurface, "set" | "clear">,
  receivedAt?: () => number,
): HostMessageFeed {
  const owned = new Set<string>();
  /** Records live in the timeline: the host never lists them in a snapshot, so a snapshot keeps them. */
  const records = new Set<string>();

  function set(incoming: UserMessage): void {
    const message = receivedAt !== undefined && incoming.lifetime === "transient"
      ? { ...incoming, createdAt: receivedAt() }
      : incoming;
    owned.add(message.key);
    if (message.lifetime === "record") records.add(message.key);
    else records.delete(message.key);
    bar.set(message);
  }

  function clear(key: string): void {
    records.delete(key);
    if (!owned.delete(key)) return;
    bar.clear(key);
  }

  return {
    apply(frame) {
      if (!isPlainObject(frame)) return false;
      switch (frame.t) {
        case "message/set": {
          const message = acceptHostMessage(frame.message);
          if (message !== undefined) set(message);
          return true;
        }
        case "message/clear": {
          if (typeof frame.key === "string") clear(frame.key);
          return true;
        }
        case "messages": {
          const list = Array.isArray(frame.list) ? frame.list : [];
          const next = new Map<string, UserMessage>();
          for (const item of list) {
            const message = acceptHostMessage(item);
            if (message !== undefined) next.set(message.key, message);
          }
          for (const key of [...owned]) if (!next.has(key) && !records.has(key)) clear(key);
          // A snapshot rehydrates: what it lists was announced when it was raised, so a
          // reload, a reconnect or a re-shown panel never repeats it.
          for (const message of next.values()) set(owned.has(message.key) ? message : { ...message, silent: true });
          return true;
        }
        default:
          return false;
      }
    },
    reset() {
      for (const key of [...owned]) clear(key);
    },
    keys: () => owned,
  };
}
