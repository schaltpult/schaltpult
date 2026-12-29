// Messages refactor 3A: the renderer-side host message feed.
import assert from "node:assert/strict";
import { createCenterHarness } from "./support/messageCenterFixture.js";
import type { UserMessage } from "../src/messages/model.js";
import { acceptHostMessage, createHostMessageFeed } from "../src/client/hostMessages.js";

function fixture(start = 1_000_000) {
  return createCenterHarness({ now: start });
}

const APP = { kind: "app" } as const;
const CHAT = (chatId: string, childId?: string) => ({ kind: "chat", chatId, ...(childId === undefined ? {} : { childId }) }) as const;

describe("renderer host feed (3A)", () => {
  function setup() {
    const f = fixture();
    const bar = new Map<string, UserMessage>();
    const feed = createHostMessageFeed({
      set: (m) => { bar.set(m.key, m); },
      clear: (key) => { bar.delete(key); },
    });
    return { f, bar, feed };
  }

  it("stamps a transient with the receiving clock, so a skewed host clock cannot expire or stretch it", () => {
    const bar = new Map<string, UserMessage>();
    const feed = createHostMessageFeed({
      set: (m) => { bar.set(m.key, m); },
      clear: (key) => { bar.delete(key); },
    }, () => 5_000);
    const f = fixture(9_000_000); // a host clock hours ahead of the browser
    const transient = f.center.raise("internal.unexpected", APP)!;
    assert.equal(transient.lifetime, "transient");
    feed.apply({ t: "message/set", message: transient });
    assert.equal(bar.get(transient.key)!.createdAt, 5_000);
    const sticky = f.center.raise("connection.reconnecting", APP)!;
    feed.apply({ t: "message/set", message: sticky });
    assert.equal(bar.get(sticky.key)!.createdAt, sticky.createdAt, "a sticky keeps the host stamp");
  });

  it("applies message/set and message/clear and marks the entry host-owned", () => {
    const { f, bar, feed } = setup();
    const message = f.center.raise("connection.reconnecting", APP)!;
    assert.equal(feed.apply({ t: "message/set", message: { ...message, owner: undefined } }), true);
    assert.equal(bar.get(message.key)!.owner, "host");
    assert.equal(feed.apply({ t: "message/clear", key: message.key }), true);
    assert.equal(bar.size, 0);
  });

  it("a snapshot replaces exactly the host-owned entries, never the adapter's", () => {
    const { f, bar, feed } = setup();
    bar.set("notice", { key: "notice" } as UserMessage); // an adapter entry, not fed by the host
    const a = f.center.raise("connection.reconnecting", APP)!;
    const b = f.center.raise("turn.stalled", CHAT("c1"), { secondsSinceProgress: 400, thresholdSeconds: 300 })!;
    feed.apply({ t: "messages", list: [a, b] });
    assert.deepEqual([...feed.keys()].sort(), [a.key, b.key].sort());
    feed.apply({ t: "messages", list: [b] });
    assert.deepEqual([...bar.keys()].sort(), ["notice", b.key].sort());
    feed.apply({ t: "messages", list: [] });
    assert.deepEqual([...bar.keys()], ["notice"]);
  });

  it("a clear for a key the host does not own leaves the adapter's entry alone", () => {
    const { bar, feed } = setup();
    bar.set("notice", { key: "notice" } as UserMessage);
    feed.apply({ t: "message/clear", key: "notice" });
    assert.equal(bar.has("notice"), true);
  });

  it("ignores malformed messages and non-message frames", () => {
    const { f, bar, feed } = setup();
    const good = f.center.raise("connection.reconnecting", APP)!;
    assert.equal(feed.apply({ t: "turn", chatId: "c" }), false);
    assert.equal(feed.apply(null), false);
    for (const bad of [
      null, 4, {}, { ...good, key: "" }, { ...good, code: "not.a.code" }, { ...good, severity: "fatal" },
      { ...good, lifetime: "forever" }, { ...good, text: 4 }, { ...good, createdAt: "now" }, { ...good, scope: { kind: "chat" } },
      { ...good, scope: { kind: "galaxy" } }, { ...good, dismissible: "yes" },
    ]) {
      assert.equal(acceptHostMessage(bad), undefined, JSON.stringify(bad));
      assert.equal(feed.apply({ t: "message/set", message: bad }), true);
    }
    assert.equal(bar.size, 0);
  });

  it("rejects a malformed optional field the same way as a malformed required field", () => {
    const base = {
      key: "k1",
      code: "connection.reconnecting",
      scope: { kind: "app" },
      severity: "info",
      lifetime: "transient",
      text: "Reconnecting",
      dismissible: true,
      createdAt: 1,
    };
    assert.notEqual(acceptHostMessage(base), undefined, "the base message is well-formed");
    const malformed: Array<[string, unknown]> = [
      ["detail", 4],
      ["actions", [{ id: "retry" }]],
      ["needsAction", "yes"],
      ["episode", "2"],
      ["diagnosticRef", "line 3"],
      ["count", "2"],
      ["anchor", { kind: "timeline" }],
      ["silent", "yes"],
      ["owner", "client"],
    ];
    for (const [field, value] of malformed) {
      assert.equal(acceptHostMessage({ ...base, [field]: value }), undefined, field);
    }
  });

  it("accepts well-formed messages with and without each optional field", () => {
    const base = {
      key: "k1",
      code: "connection.reconnecting",
      scope: { kind: "app" },
      severity: "info",
      lifetime: "transient",
      text: "Reconnecting",
      dismissible: true,
      createdAt: 1,
    };
    const wellFormed: Array<[string, unknown]> = [
      ["detail", "technical detail"],
      ["actions", [{ id: "details", label: "Details" }]],
      ["needsAction", true],
      ["episode", 2],
      ["diagnosticRef", 7],
      ["count", 2],
      ["anchor", { kind: "timeline", rowId: "row-1" }],
      ["silent", true],
      ["owner", "host"],
    ];
    assert.notEqual(acceptHostMessage(base), undefined, "without any optional field");
    for (const [field, value] of wellFormed) {
      const accepted = acceptHostMessage({ ...base, [field]: value });
      assert.notEqual(accepted, undefined, field);
      assert.deepEqual((accepted as unknown as Record<string, unknown>)[field], value, field);
    }
    assert.notEqual(
      acceptHostMessage({ ...base, anchor: { kind: "card", cardId: "card-1" } }),
      undefined,
      "card anchor",
    );
    assert.notEqual(
      acceptHostMessage({ ...base, anchor: { kind: "field", field: "composer" } }),
      undefined,
      "field anchor",
    );
  });

  it("reset withdraws everything the host raised", () => {
    const { f, bar, feed } = setup();
    feed.apply({ t: "messages", list: [f.center.raise("connection.reconnecting", APP)!] });
    feed.reset();
    assert.equal(bar.size, 0);
    assert.equal(feed.keys().size, 0);
  });
});
