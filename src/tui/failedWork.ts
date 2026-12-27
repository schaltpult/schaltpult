// Messages of the displayed chat that were not delivered. The host keeps them
// until this client takes one back, sends it again or discards it.

import type { ClientCommand } from "../wire/clientCommands.js";
import { randomUUID } from "node:crypto";
import { framesOf, type ShellFrames } from "../client/frameHandler.js";
import { createFailedWorkTracker, type FailedIntent } from "../client/failedWorkTracker.js";
import { DISCARDED_SENTENCE, recoveredSentence, RECOVERY_NOT_CONFIRMED, refusedSentence, RETRIED_SENTENCE } from "../presentation/failedWorkCopy.js";
import type { FailedWorkRowView, HostMessage } from "../wire/protocol.js";
import { OFFLINE_COMMAND_NOTICE } from "./offlineNotice.js";

type Frame = Extract<HostMessage, { t: "failed-work" | "failed-work-outcome" }>;

export type FailedMessage = {
  readonly row: FailedWorkRowView;
  readonly count: number;
  readonly canRetry: boolean;
  /** An answer from the host is on its way. */
  readonly busy: boolean;
  /** The message box has a text of its own: replace it or add to it? */
  readonly conflict: boolean;
};

export type FailedWork = {
  readonly frames: ShellFrames;
  /** The oldest one, if any. */
  first(): FailedMessage | undefined;
  recover(itemId: string, resolution?: "replace" | "append"): void;
  retry(itemId: string): void;
  discard(itemId: string): void;
  forgetConflict(): void;
  socketClosed(): void;
};

export function createFailedWork(deps: {
  chatId(): string | undefined;
  post(message: ClientCommand): void;
  /** Put a recovered text into the message box. */
  recovered(chatId: string, text: string): void;
  live(): boolean;
  tell(text: string): void;
  changed(): void;
}): FailedWork {
  let owner: string | undefined;
  let rows: readonly FailedWorkRowView[] = [];
  let retryOffered = false;
  let conflict: { itemId: string; revision?: number } | undefined;
  const requests = createFailedWorkTracker(deps.post);

  function send(intent: FailedIntent, itemId: string, extra: { resolution?: "replace" | "append"; expectedRevision?: number } = {}): void {
    const chatId = deps.chatId();
    if (chatId === undefined) return;
    if (!deps.live()) {
      deps.tell(OFFLINE_COMMAND_NOTICE);
      return;
    }
    if (requests.busy(itemId)) return;
    const target = { chatId, itemId, recoveryId: randomUUID(), ...extra };
    requests.begin(target, intent);
    requests.send(target, intent);
    deps.changed();
  }

  function outcome(frame: Extract<Frame, { t: "failed-work-outcome" }>): void {
    const request = requests.settle(frame);
    if (request?.chatId === undefined || frame.kind === "pending") return;
    conflict = undefined;
    switch (frame.kind) {
      case "recovered": {
        const destination = frame.destination === "retained" ? "retained" : "draft";
        if (destination === "draft") deps.recovered(request.chatId, frame.text ?? "");
        deps.tell(recoveredSentence(destination, frame.resolution));
        break;
      }
      case "discarded": deps.tell(DISCARDED_SENTENCE); break;
      case "retried": deps.tell(RETRIED_SENTENCE); break;
      case "conflict":
        conflict = { itemId: request.itemId, ...(frame.destinationRevision === undefined ? {} : { revision: frame.destinationRevision }) };
        break;
      case "unknown": deps.tell(RECOVERY_NOT_CONFIRMED); break;
      default: deps.tell(refusedSentence(request.intent, frame.reason ?? "unknown"));
    }
    deps.changed();
  }

  return {
    frames: framesOf("early", frame => {
      if (frame.t === "failed-work-outcome") return outcome(frame);
      if (frame.chatId !== deps.chatId()) return;
      if (owner !== frame.chatId) conflict = undefined;
      owner = frame.chatId;
      rows = frame.rows;
      retryOffered = frame.retry === true;
      if (frame.live !== true) requests.snapshotArrived(frame.chatId);
      deps.changed();
    }, ["failed-work", "failed-work-outcome"]),
    first() {
      const row = owner !== undefined && owner === deps.chatId() ? rows[0] : undefined;
      return row === undefined ? undefined : {
        row, count: rows.length,
        canRetry: retryOffered && row.outcome === "uncertain",
        busy: requests.busy(row.itemId),
        conflict: conflict?.itemId === row.itemId,
      };
    },
    recover: (itemId, resolution) => send("recover", itemId, resolution === undefined ? {} : {
      resolution, ...(conflict?.revision === undefined ? {} : { expectedRevision: conflict.revision }),
    }),
    retry: itemId => send("retry", itemId),
    discard: itemId => send("discard", itemId),
    forgetConflict() { conflict = undefined; deps.changed(); },
    socketClosed: () => requests.socketClosed(),
  };
}
