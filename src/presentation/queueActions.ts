// The buttons of the queue in "This chat", for the terminal and the web app.

import type { QueuedPromptView } from "../wire/protocol.js";
import { COMMAND_COPY } from "./commandCopy.js";
import { canSendQueued, queuedOnItsWay } from "./queueText.js";
import { SEND_LATER_COPY } from "./sendLater.js";

export type QueueAction = {
  readonly label: string;
  readonly run:
    | { readonly command: "chat/queue-send" | "chat/queue-remove"; readonly id: string }
    | { readonly command: "chat/queue-clear"; readonly includeNext?: true }
    | { readonly command: "chat/queue-resume" }
    /** Each client has its own form for the text and the time. */
    | { readonly edit: string };
};

/** Those of one message. */
export function queueRowActions(item: QueuedPromptView, facts: { readonly sendNowOffered: boolean }): QueueAction[] {
  const { id } = item;
  const scheduled = item.state === "scheduled";
  return [
    ...(scheduled || canSendQueued(item, facts) ? [{ label: COMMAND_COPY["composer.sendNow"].label, run: { command: "chat/queue-send", id } } as const] : []),
    ...(scheduled ? [{ label: SEND_LATER_COPY.edit, run: { edit: id } }] : []),
    ...(queuedOnItsWay(item) && item.cancelable !== true ? [] : [{ label: COMMAND_COPY["queue.remove"].label, run: { command: "chat/queue-remove", id } } as const]),
  ];
}

/** Those of the whole queue. Scheduled messages are not part of it, and
 * messages that go out next only while it is paused. */
export function queueActions(queue: { readonly count: number; readonly paused?: true; readonly items: readonly QueuedPromptView[] }): QueueAction[] {
  if (queue.paused === true && (queue.count > 0 || queue.items.some(item => item.state === "next"))) {
    return [
      { label: COMMAND_COPY["queue.send"].label, run: { command: "chat/queue-resume" } },
      { label: COMMAND_COPY["queue.discard"].label, run: { command: "chat/queue-clear", includeNext: true } },
    ];
  }
  return queue.count > 0 ? [{ label: COMMAND_COPY["queue.clearAll"].label, run: { command: "chat/queue-clear" } }] : [];
}
