// Delivery, restore, stop, tab and ticket status producers (messages refactor
// 4C): both hosts raise one catalog message per fact under a per-tab key.

import assert from "node:assert/strict";
import type { ClientMessageSink } from "../src/messages/clientMessages.js";
import { createMessageCenter } from "../src/messages/messageCenter.js";
import type { DismissalStore } from "../src/messages/dismissals.js";
import type { MessageClearFrame, MessageSetFrame } from "../src/wire/protocol.js";
import {
  clientStatusSink,
  deliveryStatusKey,
  hostStatusSink,
  provesTurnUnderWay,
  turnShowsWork,
  localDeliveryKey,
  localRestoreKey,
  localUnconfirmedKey,
  raiseDeliveryAccepted,
  raiseDeliveryFailed,
  raiseDeliveryNotAccepted,
  raiseDeliverySending,
  raiseDeliveryUnconfirmed,
  raiseDeliveryUncertain,
  raiseDuplicateFailed,
  raiseRestoreStatus,
  raiseStopStopped,
  raiseStopSuccessor,
  raiseStopSuccessorLauncher,
  raiseTabStatus,
  raiseTicketStatus,
  restoreStatusKey,
  stopStatusKey,
  tabStatusKey,
  type StatusSink,
} from "../src/messages/deliveryMessages.js";
import type { UserMessage } from "../src/messages/model.js";

type Raised = { code: string; scope: unknown; params: unknown; opts: { key?: string; targetTabId?: string } | undefined };

function recordingSink() {
  const raised: Raised[] = [];
  const cleared: string[] = [];
  const sink: StatusSink = {
    raise: (code, scope, params, opts) => {
      raised.push({ code, scope, params, opts });
      return undefined;
    },
    clear: key => {
      cleared.push(key);
      return true;
    },
  };
  return { sink, raised, cleared };
}

const memoryDismissals: DismissalStore = { has: () => false, add: () => {} };

/** A real center with its frames collected, to prove the helpers compose into it. */
function centerFrames() {
  const frames: Array<MessageSetFrame | MessageClearFrame> = [];
  const center = createMessageCenter({
    now: () => 500,
    dismissals: memoryDismissals,
    publish: frame => { frames.push(frame); },
  });
  return { center, frames };
}

describe("delivery status producers (4C)", () => {
  it("keys one status slot per tab and chat, never shared across tabs", () => {
    assert.equal(deliveryStatusKey("t1", "c1"), "delivery:t1:c1");
    assert.notEqual(deliveryStatusKey("t1", "c1"), deliveryStatusKey("t2", "c1"));
    assert.equal(stopStatusKey("t1"), "stop:t1");
    assert.equal(restoreStatusKey("t1", "c1"), "restore:t1:c1");
    assert.equal(tabStatusKey("t1"), "tab:t1");
    assert.equal(localDeliveryKey("c1"), "delivery:local:c1");
    assert.notEqual(localDeliveryKey("c1"), localUnconfirmedKey("c1"));
    assert.equal(localRestoreKey(undefined), "restore:local:app");
  });

  it("raises every delivery sentence under its key, chat-scoped and targeted at the tab", () => {
    const h = recordingSink();
    const key = deliveryStatusKey("t1", "c1");
    raiseDeliverySending(h.sink, key, "c1", "t1");
    raiseDeliveryNotAccepted(h.sink, key, "c1", "t1");
    raiseDeliveryUncertain(h.sink, key, "c1", 3, "t1");
    raiseDeliveryAccepted(h.sink, key, "c1");
    raiseDeliveryUnconfirmed(h.sink, key, "c1");
    raiseDeliveryFailed(h.sink, key, "c1", "the agent refused it", false);
    assert.deepEqual(h.raised.map(item => item.code), [
      "delivery.sending",
      "delivery.not-accepted",
      "delivery.uncertain",
      "delivery.accepted",
      "delivery.unconfirmed-acceptance",
      "delivery.failed",
    ]);
    for (const item of h.raised.slice(0, 3)) {
      assert.deepEqual(item.scope, { kind: "chat", chatId: "c1" });
      assert.deepEqual(item.opts, { key, targetTabId: "t1" });
    }
    assert.deepEqual(h.raised[5]!.params, { reason: "the agent refused it", restored: false });
  });

  it("has no uncertain sentence for a count below one", () => {
    const h = recordingSink();
    raiseDeliveryUncertain(h.sink, "k", "c1", 0);
    assert.deepEqual(h.raised, []);
  });

  it("raises stop, restore, tab and ticket sentences with their old copy", () => {
    const h = recordingSink();
    raiseStopStopped(h.sink, "stop:t", 2, true, "t");
    raiseStopSuccessor(h.sink, "stop:t", "Alpha", "Beta", "t");
    raiseStopSuccessorLauncher(h.sink, "stop:t", "Alpha", "t");
    raiseRestoreStatus(h.sink, "restore:t:c1", "c1", "restore.refused-draft");
    raiseRestoreStatus(h.sink, "restore:local:app", undefined, "restore.origin-gone");
    raiseTabStatus(h.sink, "tab:t", "tab.superseded", "t");
    raiseTicketStatus(h.sink, "ticket:t", "clone.used");
    raiseDuplicateFailed(h.sink, "ticket:t", "mint-failed");
    assert.deepEqual(h.raised.map(item => item.code), [
      "stop.conversation-stopped",
      "stop.successor",
      "stop.successor-launcher",
      "restore.refused-draft",
      "restore.origin-gone",
      "tab.superseded",
      "clone.used",
      "duplicate.failed",
    ]);
    assert.deepEqual(h.raised[0]!.params, { cleared: 2, hasFailed: true });
    assert.deepEqual(h.raised[4]!.scope, { kind: "app" });
    assert.deepEqual(h.raised[7]!.params, { reason: "mint-failed" });
  });

  it("composes through a real center: the status entry is host-owned and replaceable", () => {
    const h = centerFrames();
    const key = deliveryStatusKey("t1", "c1");
    raiseDeliverySending(hostStatusSink(h.center), key, "c1", "t1");
    const sending = h.frames.at(-1) as MessageSetFrame;
    assert.equal(sending.message.code, "delivery.sending");
    assert.equal(sending.message.owner, "host");
    assert.equal(sending.message.text, "Sending…");
    raiseDeliveryNotAccepted(hostStatusSink(h.center), key, "c1", "t1");
    const refused = h.frames.at(-1) as MessageSetFrame;
    assert.equal(refused.message.key, sending.message.key, "one live delivery slot per tab and chat");
    assert.equal(refused.message.text, "The server did not accept this message. It is still in the composer.");
    hostStatusSink(h.center).clear(key);
    assert.equal((h.frames.at(-1) as MessageClearFrame).key, key);
  });

  it("adapts the browser's local sink to the same helpers", () => {
    const set: UserMessage[] = [];
    const cleared: string[] = [];
    const client: ClientMessageSink = {
      raise: ((code: string, scope: unknown) => {
        const message = { key: `${code}:x`, code, scope } as unknown as UserMessage;
        set.push(message);
        return message;
      }) as unknown as ClientMessageSink["raise"],
      clear: key => { cleared.push(key); return true; },
    };
    const sink = clientStatusSink(client);
    raiseDeliverySending(sink, "local", "c1");
    sink.clear("local");
    assert.deepEqual(set.map(message => message.code), ["delivery.sending"]);
    assert.deepEqual(cleared, ["local"]);
  });

  it("agent rows always end Sending…, stderr and notice only once the turn runs, user rows never", () => {
    const append = (turnActive: boolean) => (type: string) =>
      provesTurnUnderWay({ kind: "append", item: { type, id: "i", text: "x" } } as never, turnActive);
    assert.deepEqual(["user", "stderr", "notice"].map(append(false)), [false, false, false]);
    assert.deepEqual(["user", "stderr", "notice"].map(append(true)), [false, true, true]);
    for (const active of [false, true]) {
      assert.deepEqual(["agent", "thought", "tool", "plan", "crash"].map(append(active)), [true, true, true, true, true]);
      assert.equal(provesTurnUnderWay({ kind: "remove", id: "i" }, active), false);
    }
  });

  it("a client that comes back sees the turn under way once a row follows the last prompt", () => {
    const shows = (types: string[], turnActive = true): boolean =>
      turnShowsWork(types.map(type => ({ type, id: "i", text: "x" })) as never, turnActive);
    assert.equal(shows([]), false);
    assert.equal(shows(["user", "agent", "user"]), false, "the work of the turn before does not count");
    assert.equal(shows(["user", "agent", "user", "tool"]), true);
    assert.equal(shows(["user", "stderr"], false), false, "the session is still being created");
    assert.equal(shows(["user", "agent"], false), false);
  });
});
