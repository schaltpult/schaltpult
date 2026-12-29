// Messages refactor 3A: the host MessageCenter.
import assert from "node:assert/strict";
import { createCenterHarness } from "./support/messageCenterFixture.js";
import { scopeKey } from "../src/messages/compose.js";
import { DISMISSAL_TTL_MS } from "../src/messages/dismissals.js";
import { TRANSIENT_MS } from "../src/presentation/messagePlacement.js";

function fixture(start = 1_000_000) {
  return createCenterHarness({ now: start });
}

const APP = { kind: "app" } as const;
const CHAT = (chatId: string, childId?: string) => ({ kind: "chat", chatId, ...(childId === undefined ? {} : { childId }) }) as const;

describe("MessageCenter (3A)", () => {
  describe("raise", () => {
    it("takes text, severity, lifetime and dismissibility from the catalog and publishes message/set", () => {
      const f = fixture();
      const message = f.center.raise("turn.stalled", CHAT("c1"), { secondsSinceProgress: 450, thresholdSeconds: 300 })!;
      assert.equal(message.key, "turn.stalled:chat:c1");
      assert.equal(message.code, "turn.stalled");
      assert.equal(message.severity, "warning");
      assert.equal(message.lifetime, "sticky");
      assert.equal(message.dismissible, true);
      assert.equal(message.owner, "host");
      assert.equal(message.createdAt, f.now());
      assert.match(message.text, /^No agent activity for 450s/);
      assert.deepEqual(f.frames, [{ t: "message/set", message }]);
    });

    it("builds default keys from the scope and honours an explicit key", () => {
      assert.equal(scopeKey(APP), "app");
      assert.equal(scopeKey({ kind: "project", projectId: "p1" }), "project:p1");
      assert.equal(scopeKey(CHAT("c1")), "chat:c1");
      assert.equal(scopeKey(CHAT("c1", "k1")), "chat:c1:k1");
      assert.equal(scopeKey({ kind: "field", chatId: "c1", field: "option:model" }), "field:c1:option:model");
      const f = fixture();
      assert.equal(f.center.raise("connection.reconnecting", APP)!.key, "connection.reconnecting:app");
      assert.equal(f.center.raise("connection.reconnecting", APP, undefined, { key: "mine" })!.key, "mine");
    });

    it("carries detail, actions, anchor, diagnosticRef, episode and needsAction from the options", () => {
      const f = fixture();
      const message = f.center.raise("agent.auth-required", CHAT("c1"), { agent: "Claude" }, {
        detail: "Claude said: nope",
        actions: [{ id: "retry", label: "Retry" }],
        anchor: { kind: "card", cardId: "auth-card" },
        diagnosticRef: 9,
        episode: 2,
      })!;
      assert.equal(message.detail, "Claude said: nope");
      assert.deepEqual(message.actions, [{ id: "retry", label: "Retry" }]);
      assert.deepEqual(message.anchor, { kind: "card", cardId: "auth-card" });
      assert.equal(message.diagnosticRef, 9);
      assert.equal(message.episode, 2);
      assert.equal(message.needsAction, true, "the catalog entry needs action");
      const overridden = f.center.raise("agent.auth-required", CHAT("c2"), { agent: "Claude" }, { needsAction: false })!;
      assert.equal(overridden.needsAction, undefined);
    });

    it("merges a repeat with identical text into a count and refreshes it; different text replaces it", () => {
      const f = fixture();
      const first = f.center.raise("tab.renamed", { kind: "project", projectId: "p1" }, { title: "Alpha" })!;
      f.advance(1000);
      const second = f.center.raise("tab.renamed", { kind: "project", projectId: "p1" }, { title: "Alpha" })!;
      assert.equal(second.count, 2);
      assert.equal(second.createdAt, first.createdAt + 1000, "a repeat refreshes the message");
      const third = f.center.raise("tab.renamed", { kind: "project", projectId: "p1" }, { title: "Alpha" })!;
      assert.equal(third.count, 3);
      const replaced = f.center.raise("tab.renamed", { kind: "project", projectId: "p1" }, { title: "Beta" })!;
      assert.equal(replaced.count, undefined);
      assert.equal(f.center.get(replaced.key)!.text, "Renamed in another tab: Beta.", "same key: one entry");
    });

    it("an idempotent re-raise of the same live message publishes nothing and counts no repeat (4D)", () => {
      const f = fixture();
      const opts = { key: "card:recovery:c1", idempotent: true as const };
      const first = f.center.raise("recovery.gone", CHAT("c1"), undefined, opts)!;
      f.advance(1000);
      const again = f.center.raise("recovery.gone", CHAT("c1"), undefined, opts)!;
      assert.equal(f.frames.length, 1, "no second frame");
      assert.equal(again.count, undefined);
      assert.equal(again.createdAt, first.createdAt, "it keeps its place on the line");
      // A different sentence under the same key is a change and is published.
      f.center.raise("recovery.unsupported", CHAT("c1"), undefined, opts);
      assert.equal(f.frames.length, 2);
      // A repeat without the flag still counts (events, not conditions).
      f.center.raise("tab.renamed", { kind: "project", projectId: "p1" }, { title: "A" });
      assert.equal(f.center.raise("tab.renamed", { kind: "project", projectId: "p1" }, { title: "A" })!.count, 2);
    });

    it("runs a message's onDismiss hook after the dismissal is saved and the message withdrawn (4D)", () => {
      const f = fixture();
      const seen: string[] = [];
      f.center.raise("turn.stalled", CHAT("c1"), { secondsSinceProgress: 450, thresholdSeconds: 300 }, {
        key: "stall",
        episode: 7,
        onDismiss: () => {
          seen.push(`live:${f.center.get("stall") === undefined ? "gone" : "still"}`);
          seen.push(`saved:${f.dismissals.has("stall", 7)}`);
        },
      });
      assert.equal(f.center.dismiss("stall", 7), true);
      assert.deepEqual(seen, ["live:gone", "saved:true"]);
      assert.equal(f.center.dismiss("stall", 7), false, "a second dismissal finds nothing live and runs no hook");
      assert.equal(seen.length, 2);
      assert.equal(f.center.raise("turn.stalled", CHAT("c1"), { secondsSinceProgress: 500, thresholdSeconds: 300 }, { key: "stall", episode: 7 }), undefined, "the saved episode stays dismissed");
      assert.ok(f.center.raise("turn.stalled", CHAT("c1"), { secondsSinceProgress: 500, thresholdSeconds: 300 }, { key: "stall", episode: 8 }), "a new episode shows again");
    });

    it("does not merge across episodes", () => {
      const f = fixture();
      f.center.raise("connection.reconnecting", APP, undefined, { episode: 1 });
      const next = f.center.raise("connection.reconnecting", APP, undefined, { episode: 2 })!;
      assert.equal(next.count, undefined);
    });

    it("publishes a record message but never lists it in a snapshot", () => {
      const f = fixture();
      const message = f.center.raise("stop.refusal", CHAT("c1"))!;
      assert.equal(message.lifetime, "record");
      assert.equal(f.frames.length, 1);
      assert.deepEqual(f.center.snapshot({}), []);
      // 4A: the last record of a key is remembered, so a repeat merges and "Details" finds it ...
      assert.equal(f.center.get(message.key)?.text, message.text);
      // ... and the host can still withdraw it from a bar when the next turn starts.
      assert.equal(f.center.clear(message.key), true);
      assert.deepEqual(f.frames.at(-1), { t: "message/clear", key: message.key });
      assert.equal(f.center.get(message.key), undefined);
      assert.equal(f.center.clear(message.key), false, "nothing left to withdraw");
    });

    it("merges a repeated record into a count, and lets an agent notice bring its own severity", () => {
      const f = fixture();
      const first = f.center.raise("stop.refusal", CHAT("c1"))!;
      const second = f.center.raise("stop.refusal", CHAT("c1"))!;
      assert.equal(first.count, undefined);
      assert.equal(second.count, 2);
      const notice = f.center.raise("agent.notice", CHAT("c1"), { agent: "Claude", title: "Slow" }, { severity: "warning" })!;
      assert.equal(notice.severity, "warning");
      assert.equal(f.center.raise("agent.notice", CHAT("c1"), { agent: "Claude", title: "Slow" }, { severity: "warning", key: "other" })!.severity, "warning");
    });
  });

  describe("transients", () => {
    it("are published once, never replayed in a snapshot, and remembered for TRANSIENT_MS", () => {
      const f = fixture();
      const message = f.center.raise("chats.none-open", APP)!;
      assert.equal(f.frames.length, 1);
      assert.deepEqual(f.center.snapshot({}), [], "a reconnecting or reloading tab never sees an old event");
      f.advance(TRANSIENT_MS - 1);
      assert.notEqual(f.center.get(message.key), undefined, "still live for repeat merging");
      f.advance(1);
      assert.equal(f.center.get(message.key), undefined);
      assert.equal(f.frames.length, 1, "expiry publishes nothing: the bar expires it itself");
    });

    it("a transient addressed to one tab is replayed only to that tab's snapshot", () => {
      const f = fixture();
      f.center.raise("chats.none-open", APP, undefined, { key: "evicted-a", targetTabId: "tab-a" });
      assert.deepEqual(f.center.snapshot({ tabId: "tab-a" }).map((m) => m.key), ["evicted-a"]);
      assert.deepEqual(f.center.snapshot({ tabId: "tab-b" }), []);
      f.advance(TRANSIENT_MS);
      assert.deepEqual(f.center.snapshot({ tabId: "tab-a" }), []);
    });

    it("a sticky message never expires", () => {
      const f = fixture();
      f.center.raise("connection.reconnecting", APP);
      f.advance(TRANSIENT_MS * 100);
      assert.equal(f.center.snapshot({}).length, 1);
    });
  });

  describe("clear and clearScope", () => {
    it("clear withdraws a live message and publishes message/clear once", () => {
      const f = fixture();
      const message = f.center.raise("connection.reconnecting", APP)!;
      assert.equal(f.center.clear(message.key), true);
      assert.equal(f.center.clear(message.key), false);
      assert.deepEqual(f.frames.slice(1), [{ t: "message/clear", key: message.key }]);
      assert.deepEqual(f.center.snapshot({}), []);
    });

    it("clearScope(chat) clears the chat, its subagents and its fields only", () => {
      const f = fixture();
      f.center.raise("turn.stalled", CHAT("c1"), { secondsSinceProgress: 400, thresholdSeconds: 300 });
      f.center.raise("turn.stalled", CHAT("c1", "k1"), { secondsSinceProgress: 400, thresholdSeconds: 300 });
      f.center.raise("recovery.gone", { kind: "field", chatId: "c1", field: "composer" });
      f.center.raise("turn.stalled", CHAT("c2"), { secondsSinceProgress: 400, thresholdSeconds: 300 });
      f.center.raise("connection.reconnecting", APP);
      assert.equal(f.center.clearScope(CHAT("c1")), 3);
      assert.deepEqual(f.center.snapshot({}).map((m) => m.key).sort(), ["connection.reconnecting:app", "turn.stalled:chat:c2"]);
    });

    it("clearScope(app) and clearScope(project) touch only their own kind", () => {
      const f = fixture();
      f.center.raise("connection.reconnecting", APP);
      f.center.raise("recovery.gone", { kind: "project", projectId: "p1" });
      f.center.raise("recovery.gone", { kind: "project", projectId: "p2" });
      assert.equal(f.center.clearScope({ kind: "project", projectId: "p1" }), 1);
      assert.equal(f.center.clearScope(APP), 1);
      assert.deepEqual(f.center.snapshot({}).map((m) => m.key), ["recovery.gone:project:p2"]);
    });
  });

  describe("snapshot", () => {
    it("holds the app, the project and every chat of the center, in raise order", () => {
      const f = fixture();
      f.center.raise("connection.reconnecting", APP);
      f.center.raise("recovery.gone", { kind: "project", projectId: "p1" });
      f.center.raise("turn.stalled", CHAT("c1"), { secondsSinceProgress: 400, thresholdSeconds: 300 });
      f.center.raise("turn.stalled", CHAT("c2"), { secondsSinceProgress: 400, thresholdSeconds: 300 });
      const keys = f.center.snapshot({ projectId: "p1", chatId: "c1" }).map((m) => m.key);
      assert.deepEqual(keys, [
        "connection.reconnecting:app",
        "recovery.gone:project:p1",
        "turn.stalled:chat:c1",
        "turn.stalled:chat:c2",
      ], "other chats are listed and counted, never hidden");
    });

    it("leaves out another project's messages", () => {
      const f = fixture();
      f.center.raise("recovery.gone", { kind: "project", projectId: "p1" });
      f.center.raise("recovery.gone", { kind: "project", projectId: "p2" });
      f.center.raise("recovery.gone", { kind: "field", projectId: "p2", field: "setting:x" });
      assert.deepEqual(f.center.snapshot({ projectId: "p1" }).map((m) => m.key), ["recovery.gone:project:p1"]);
    });

    it("returns copies, so a caller cannot change the live message", () => {
      const f = fixture();
      f.center.raise("connection.reconnecting", APP);
      f.center.snapshot({})[0]!.text = "changed";
      assert.equal(f.center.snapshot({})[0]!.text, "Reconnecting…");
    });

    it("honours acting-tab-only and origin targeting per tab", () => {
      const f = fixture();
      f.center.raise("connection.reconnecting", APP, undefined, { key: "only-a", targetTabId: "tab-a" });
      f.center.raise("connection.reconnecting", APP, undefined, { key: "not-a", originTabId: "tab-a" });
      f.center.raise("connection.reconnecting", APP, undefined, { key: "all" });
      assert.deepEqual(f.center.snapshot({ tabId: "tab-a" }).map((m) => m.key), ["only-a", "all"]);
      assert.deepEqual(f.center.snapshot({ tabId: "tab-b" }).map((m) => m.key), ["not-a", "all"]);
      assert.deepEqual(f.center.snapshot({}).map((m) => m.key), ["not-a", "all"], "no tab: never an acting-tab message");
      assert.deepEqual(f.published.map((p) => p.target), [{ targetTabId: "tab-a" }, { originTabId: "tab-a" }, {}]);
    });
  });

  describe("dismiss", () => {
    it("saves the dismissal for the message's episode, withdraws it and publishes message/clear", () => {
      const f = fixture();
      const message = f.center.raise("turn.stalled", CHAT("c1"), { secondsSinceProgress: 400, thresholdSeconds: 300 }, { episode: 3 })!;
      assert.equal(f.center.dismiss(message.key), true);
      assert.equal(f.dismissals.has(message.key, 3), true);
      assert.equal(f.dismissals.has(message.key, 4), false);
      assert.deepEqual(f.center.snapshot({}), []);
      assert.deepEqual(f.frames.at(-1), { t: "message/clear", key: message.key });
    });

    it("keeps a dismissed (key, episode) away, and lets the next episode through", () => {
      const f = fixture();
      const params = { secondsSinceProgress: 400, thresholdSeconds: 300 };
      f.center.raise("turn.stalled", CHAT("c1"), params, { episode: 1 });
      f.center.dismiss("turn.stalled:chat:c1");
      const before = f.frames.length;
      assert.equal(f.center.raise("turn.stalled", CHAT("c1"), params, { episode: 1 }), undefined);
      assert.equal(f.frames.length, before, "a dismissed message publishes nothing");
      assert.ok(f.center.raise("turn.stalled", CHAT("c1"), params, { episode: 2 }));
    });

    it("an explicit episode wins over the message's own; a message without one saves nothing", () => {
      const f = fixture();
      f.center.raise("tab.renamed", { kind: "project", projectId: "p1" }, { title: "A" });
      f.center.dismiss("tab.renamed:project:p1");
      assert.equal(f.dismissals.records().length, 0);
      f.center.raise("turn.stalled", CHAT("c1"), { secondsSinceProgress: 400, thresholdSeconds: 300 }, { episode: 1 });
      f.center.dismiss("turn.stalled:chat:c1", 5);
      assert.equal(f.dismissals.has("turn.stalled:chat:c1", 5), true);
      assert.equal(f.dismissals.has("turn.stalled:chat:c1", 1), false);
    });

    it("a dismissed episode-less or transient message is withdrawn but a later raise of its key still shows", () => {
      const f = fixture();
      const first = f.center.raise("internal.unexpected", { kind: "project", projectId: "p1" }, undefined)!;
      assert.equal(f.center.dismiss(first.key), true);
      assert.equal(f.dismissals.records().length, 0);
      f.advance(6 * 24 * 60 * 60 * 1000);
      assert.ok(f.center.raise("internal.unexpected", { kind: "project", projectId: "p1" }, undefined), "the next failure is shown");
    });

    it("refuses a key that is not live and a message that cannot be dismissed", () => {
      const f = fixture();
      assert.equal(f.center.dismiss("forged"), false);
      f.center.raise("connection.reconnecting", APP);
      assert.equal(f.center.dismiss("connection.reconnecting:app"), false, "dismissible: false");
      assert.equal(f.center.snapshot({}).length, 1);
      assert.equal(f.dismissals.records().length, 0);
    });

    it("a dismissal expires after DISMISSAL_TTL_MS", () => {
      const f = fixture();
      f.center.raise("turn.stalled", CHAT("c1"), { secondsSinceProgress: 400, thresholdSeconds: 300 }, { episode: 1 });
      f.center.dismiss("turn.stalled:chat:c1");
      f.advance(DISMISSAL_TTL_MS - 1);
      assert.equal(f.dismissals.has("turn.stalled:chat:c1", 1), true);
      f.advance(1);
      assert.equal(f.dismissals.has("turn.stalled:chat:c1", 1), false);
      assert.ok(f.center.raise("turn.stalled", CHAT("c1"), { secondsSinceProgress: 400, thresholdSeconds: 300 }));
    });
  });
});
