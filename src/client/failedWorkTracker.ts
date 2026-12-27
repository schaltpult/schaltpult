// What a client has asked the host about messages that were not delivered, and
// what is still unanswered. The host answers each recovery id exactly once;
// after a lost connection the client asks for the answer it missed. Drawing
// the rows and showing the answers is each client's own part.

import { commandOf } from "../wire/clientCommands.js";
import type { ClientCommand } from "../wire/clientCommands.js";
import type { FailedWorkRowView, HostMessage } from "../wire/protocol.js";

export type FailedIntent = "recover" | "discard" | "retry";

export type FailedTarget = {
  readonly chatId: string;
  readonly itemId: string;
  readonly recoveryId: string;
  readonly resolution?: "replace" | "append";
  readonly expectedRevision?: number;
};

type Request = {
  readonly chatId: string;
  readonly itemId: string;
  /** Absent: only the view still waited for it when the connection was lost. */
  readonly intent?: FailedIntent;
  /** Its answer may be lost: to ask for after the next snapshot, or asked. */
  lookup?: "due" | "asked";
};

export type SettledRequest = {
  readonly chatId?: string;
  readonly itemId: string;
  readonly intent?: FailedIntent;
  /** The answer to a question asked after a reconnect. */
  readonly wasLookup: boolean;
};

export type FailedWorkTracker = {
  /** Remember a request before it is sent. */
  begin(target: FailedTarget, intent: FailedIntent): void;
  send(target: FailedTarget, intent: FailedIntent): void;
  /** The request was given up before the host saw it. */
  forget(recoveryId: string): void;
  busy(itemId: string): boolean;
  /** The request an outcome answers; undefined when it names no item. A
   * `pending` outcome is no answer yet, so its request stays. */
  settle(frame: Extract<HostMessage, { t: "failed-work-outcome" }>): SettledRequest | undefined;
  /** The host's rows, and those it removed before it answered for them. */
  withUnanswered(chatId: string, rows: readonly FailedWorkRowView[], shown: readonly FailedWorkRowView[]): FailedWorkRowView[];
  /** `waiting`: what the view still shows as unanswered. */
  socketClosed(waiting?: readonly { readonly chatId: string; readonly itemId: string; readonly recoveryId: string }[]): void;
  /** The rows of a chat arrived again after a reconnect. */
  snapshotArrived(chatId: string): void;
};

export function createFailedWorkTracker(post: (message: ClientCommand) => void): FailedWorkTracker {
  const requests = new Map<string, Request>();
  return {
    begin(target, intent) {
      requests.set(target.recoveryId, { chatId: target.chatId, itemId: target.itemId, intent });
    },
    send(target, intent) {
      // The host refuses what the row's own command does not carry.
      post(commandOf(`failed/${intent}`, {
        chatId: target.chatId, itemId: target.itemId, recoveryId: target.recoveryId,
        ...(target.resolution === undefined ? {} : { resolution: target.resolution }),
        ...(target.expectedRevision === undefined ? {} : { expectedRevision: target.expectedRevision }),
      }));
    },
    forget(recoveryId) { requests.delete(recoveryId); },
    busy: itemId => [...requests.values()].some(request => request.itemId === itemId),
    settle(frame) {
      if (typeof frame.recoveryId !== "string") return undefined;
      const request = requests.get(frame.recoveryId);
      if (frame.kind !== "pending") requests.delete(frame.recoveryId);
      // An `unknown` answer names no item; the request does.
      const itemId = typeof frame.itemId === "string" ? frame.itemId : request?.itemId;
      if (itemId === undefined) return undefined;
      return {
        itemId, wasLookup: request?.lookup !== undefined,
        ...(request === undefined ? {} : { chatId: request.chatId }),
        ...(request?.intent === undefined ? {} : { intent: request.intent }),
      };
    },
    withUnanswered(chatId, rows, shown) {
      const all = [...rows];
      for (const request of requests.values()) {
        if (request.intent === undefined || request.chatId !== chatId || all.some(row => row.itemId === request.itemId)) continue;
        const held = shown.find(row => row.itemId === request.itemId);
        if (held !== undefined) all.push(held);
      }
      return all.sort((a, b) => a.sequence - b.sequence);
    },
    socketClosed(waiting = []) {
      for (const { chatId, itemId, recoveryId } of waiting) {
        if (!requests.has(recoveryId)) requests.set(recoveryId, { chatId, itemId });
      }
      for (const request of requests.values()) request.lookup = "due";
    },
    snapshotArrived(chatId) {
      for (const [recoveryId, request] of requests) {
        if (request.chatId !== chatId || request.lookup !== "due") continue;
        request.lookup = "asked";
        post({ command: "failed/recovery-state", chatId, recoveryId });
      }
    },
  };
}
