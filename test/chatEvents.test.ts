// The events of a chat.
import assert from "node:assert/strict";
import type { CardPrimaryState } from "../src/agentOverview/contract.js";
import { createChatEventWatcher } from "../src/presentation/chatEvents.js";

describe("events of a chat", () => {
  const card = (primary: CardPrimaryState, queued = 0) => [{ projectId: "p", projectName: "P", card: { chatId: "c", title: "T", primary, queued } }];
  const asks = () => { const [one] = card("needs-input"); return [{ ...one!, card: { ...one!.card, pendingRequests: ["permission" as const] } }]; };
  function kinds(...states: ReturnType<typeof card>[]): string[] {
    const watcher = createChatEventWatcher();
    return states.flatMap(cards => watcher.observe(cards)).map(event => event.kind);
  }

  it("tells the end of a turn, a failure and a question once", () => {
    assert.deepEqual(kinds(card("working"), card("ready"), card("ready")), ["finished"]);
    assert.deepEqual(kinds(card("working"), card("crashed"), card("crashed")), ["failed"]);
    assert.deepEqual(kinds(card("working"), asks(), asks(), card("working"), card("ready")), ["needs-answer", "finished"]);
  });

  it("says nothing about the first look, the user's own stop, or a turn with more in the queue", () => {
    assert.deepEqual(kinds(asks()), []);
    assert.deepEqual(kinds(card("working"), card("needs-input"), card("working")), [], "a wait that asks nothing");
    assert.deepEqual(kinds(card("working"), card("needs-input"), asks()), ["needs-answer"]);
    assert.deepEqual(kinds(card("working"), card("sign-in-required"), card("sign-in-required")), ["needs-sign-in"]);
    assert.deepEqual(kinds(card("working"), card("cancelling"), card("ready")), []);
    assert.deepEqual(kinds(card("working", 1), card("ready", 1)), []);
  });
});
