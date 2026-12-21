// The browser's local message sink (messages refactor 4C): the same catalog
// code and keyed API as the host center, without dismissals or a snapshot.

import assert from "node:assert/strict";
import { createClientMessages } from "../src/messages/clientMessages.js";
import type { UserMessage } from "../src/messages/model.js";

function sink() {
  const set: UserMessage[] = [];
  const cleared: string[] = [];
  const messages = createClientMessages({
    now: () => 1000,
    set: message => { set.push(message); },
    clear: key => { cleared.push(key); },
  });
  return { messages, set, cleared };
}

describe("client message sink (4C)", () => {
  it("composes the catalog sentence, severity, lifetime and dismissal for a fixed code", () => {
    const h = sink();
    const message = h.messages.raise("connection.unreachable", { kind: "app" });
    assert.equal(message.text, "Server unreachable — retrying…");
    assert.equal(message.severity, "warning");
    assert.equal(message.lifetime, "sticky");
    assert.equal(message.dismissible, false);
    assert.equal(message.key, "connection.unreachable:app");
    assert.equal(message.owner, undefined, "a local message is not host-owned");
    assert.deepEqual(h.set, [message]);
  });

  it("takes parameters and an explicit key, and a repeat replaces in place", () => {
    const h = sink();
    h.messages.raise("delivery.uncertain", { kind: "chat", chatId: "c1" }, { count: 2 }, { key: "local" });
    const next = h.messages.raise("delivery.accepted", { kind: "chat", chatId: "c1" }, undefined, { key: "local" });
    assert.equal(next.text, "The message was accepted.");
    assert.deepEqual(h.set.map(message => message.key), ["local", "local"]);
  });

  it("clears only a key it raised; a host-owned key is left alone", () => {
    const h = sink();
    h.messages.raise("duplicate.retry", { kind: "app" }, undefined, { key: "dup" });
    assert.equal(h.messages.clear("dup"), true);
    assert.equal(h.messages.clear("host:key"), false);
    assert.equal(h.messages.clear("dup"), false, "a key is withdrawn once");
    assert.deepEqual(h.cleared, ["dup"]);
  });

});
