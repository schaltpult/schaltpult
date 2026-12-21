// Messages refactor 3A: the host MessageCenter, its dismissal stores, the
// message/dismiss and message/action field validators and the renderer-side
// host feed. Pure: injected clock, in-memory ports, no filesystem, no DOM.
import assert from "node:assert/strict";
import {
  DISMISSAL_TTL_MS,
  MAX_DISMISSALS,
  createDismissalSet,
  parseDismissalRecords,
} from "../src/messages/dismissals.js";
import { createMemoryDismissalStore } from "./support/memoryDismissals.js";
import { createMessageCenter } from "../src/messages/messageCenter.js";
import { scopeKey } from "../src/messages/compose.js";
import type { MessageFrame, PublishTarget } from "../src/messages/messageCenter.js";
import { DETAILS_ACTION_ID, OPEN_CHAT_ACTION_ID, dispatchMessageAction, offersAction } from "../src/messages/messageActions.js";
import { parseMessageAction, parseMessageDismiss } from "../src/messages/messageIntents.js";
import type { UserMessage } from "../src/messages/model.js";
import { MAX_MESSAGE_ACTION_ID_LENGTH, MAX_MESSAGE_KEY_LENGTH } from "../src/messages/model.js";
import {
  MESSAGE_DISMISSALS_STORAGE_KEY,
  MESSAGE_DISMISSALS_VERSION,
  createWorkspaceDismissals,
} from "../src/messages/workspaceDismissals.js";
import { TRANSIENT_MS } from "../src/presentation/messagePlacement.js";
import { acceptHostMessage, createHostMessageFeed } from "../src/webview/hostMessages.js";

function fixture(start = 1_000_000) {
  let at = start;
  const published: { frame: MessageFrame; target: PublishTarget | undefined }[] = [];
  const dismissals = createMemoryDismissalStore(() => at);
  const center = createMessageCenter({
    now: () => at,
    dismissals,
    publish: (frame, target) => { published.push({ frame, target }); },
  });
  return {
    center,
    dismissals,
    published,
    frames: () => published.map((entry) => entry.frame),
    advance: (ms: number) => { at += ms; },
    now: () => at,
  };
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
      assert.deepEqual(f.frames(), [{ t: "message/set", message }]);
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
      assert.equal(f.frames().length, 1, "no second frame");
      assert.equal(again.count, undefined);
      assert.equal(again.createdAt, first.createdAt, "it keeps its place on the line");
      // A different sentence under the same key is a change and is published.
      f.center.raise("recovery.unsupported", CHAT("c1"), undefined, opts);
      assert.equal(f.frames().length, 2);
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
      assert.equal(f.frames().length, 1);
      assert.deepEqual(f.center.snapshot({}), []);
      // 4A: the last record of a key is remembered, so a repeat merges and "Details" finds it ...
      assert.equal(f.center.get(message.key)?.text, message.text);
      // ... and the host can still withdraw it from a bar when the next turn starts.
      assert.equal(f.center.clear(message.key), true);
      assert.deepEqual(f.frames().at(-1), { t: "message/clear", key: message.key });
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
      assert.equal(f.frames().length, 1);
      assert.deepEqual(f.center.snapshot({}), [], "a reconnecting or reloading tab never sees an old event");
      f.advance(TRANSIENT_MS - 1);
      assert.notEqual(f.center.get(message.key), undefined, "still live for repeat merging");
      f.advance(1);
      assert.equal(f.center.get(message.key), undefined);
      assert.equal(f.frames().length, 1, "expiry publishes nothing: the bar expires it itself");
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
      assert.deepEqual(f.frames().slice(1), [{ t: "message/clear", key: message.key }]);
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
      assert.deepEqual(f.frames().at(-1), { t: "message/clear", key: message.key });
    });

    it("keeps a dismissed (key, episode) away, and lets the next episode through", () => {
      const f = fixture();
      const params = { secondsSinceProgress: 400, thresholdSeconds: 300 };
      f.center.raise("turn.stalled", CHAT("c1"), params, { episode: 1 });
      f.center.dismiss("turn.stalled:chat:c1");
      const before = f.frames().length;
      assert.equal(f.center.raise("turn.stalled", CHAT("c1"), params, { episode: 1 }), undefined);
      assert.equal(f.frames().length, before, "a dismissed message publishes nothing");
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
      const first = f.center.raise("internal.unexpected", { kind: "project", projectId: "p1" }, undefined as never)!;
      assert.equal(f.center.dismiss(first.key), true);
      assert.equal(f.dismissals.records().length, 0);
      f.advance(6 * 24 * 60 * 60 * 1000);
      assert.ok(f.center.raise("internal.unexpected", { kind: "project", projectId: "p1" }, undefined as never), "the next failure is shown");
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

describe("dismissal sets (3A)", () => {
  it("parseDismissalRecords keeps only well-formed records", () => {
    const good = { key: "k", episode: 0, expiresAt: 10 };
    assert.deepEqual(parseDismissalRecords([good, null, 3, [], { key: "", episode: 0, expiresAt: 1 },
      { key: "k", episode: -1, expiresAt: 1 }, { key: "k", episode: 1.5, expiresAt: 1 },
      { key: "k", episode: 0, expiresAt: Number.NaN }, { key: 4, episode: 0, expiresAt: 1 }]), [good]);
    assert.deepEqual(parseDismissalRecords("nope"), []);
  });

  it("prunes expired records on load and on add, and caps the set", () => {
    let at = 100;
    const set = createDismissalSet({
      now: () => at,
      records: [{ key: "old", episode: 0, expiresAt: 50 }, { key: "live", episode: 0, expiresAt: 500 }],
    });
    assert.deepEqual(set.records().map((r) => r.key), ["live"]);
    for (let i = 0; i < MAX_DISMISSALS + 10; i += 1) set.add(`k${i}`, 0, 1000 + i);
    assert.equal(set.records().length, MAX_DISMISSALS);
    assert.equal(set.has("k0", 0), false, "the soonest to expire went first");
    assert.equal(set.has(`k${MAX_DISMISSALS + 9}`, 0), true);
    at = 100_000;
    assert.deepEqual(set.records(), []);
  });

  it("reports every change to onChange", () => {
    const seen: number[] = [];
    const set = createDismissalSet({ now: () => 0, onChange: (records) => seen.push(records.length) });
    set.add("a", 0, 10);
    set.add("a", 1, 10);
    assert.deepEqual(seen, [1, 2]);
  });
});

describe("workspace dismissal store (3A)", () => {
  function state() {
    const values = new Map<string, unknown>();
    return {
      values,
      get: (key: string) => values.get(key),
      update: (key: string, value: unknown) => { values.set(key, value); },
    };
  }

  it("round-trips through a versioned workspaceState key", async () => {
    const ws = state();
    const first = createWorkspaceDismissals(ws, { now: () => 1000 });
    first.add("turn.stalled:chat:c1", 2, 5000);
    await first.flush();
    assert.deepEqual(ws.values.get(MESSAGE_DISMISSALS_STORAGE_KEY), {
      version: MESSAGE_DISMISSALS_VERSION,
      dismissals: [{ key: "turn.stalled:chat:c1", episode: 2, expiresAt: 5000 }],
    });
    const second = createWorkspaceDismissals(ws, { now: () => 1000 });
    assert.equal(second.has("turn.stalled:chat:c1", 2), true);
    assert.equal(second.has("turn.stalled:chat:c1", 3), false);
  });

  it("prunes expired records on load and ignores a wrong version or a malformed value", () => {
    const ws = state();
    ws.values.set(MESSAGE_DISMISSALS_STORAGE_KEY, {
      version: MESSAGE_DISMISSALS_VERSION,
      dismissals: [{ key: "old", episode: 0, expiresAt: 5 }, { key: "live", episode: 0, expiresAt: 5000 }, "junk"],
    });
    assert.deepEqual(createWorkspaceDismissals(ws, { now: () => 1000 }).records().map((r) => r.key), ["live"]);
    ws.values.set(MESSAGE_DISMISSALS_STORAGE_KEY, { version: 99, dismissals: [{ key: "live", episode: 0, expiresAt: 5000 }] });
    assert.deepEqual(createWorkspaceDismissals(ws).records(), []);
    ws.values.set(MESSAGE_DISMISSALS_STORAGE_KEY, "not an object");
    assert.deepEqual(createWorkspaceDismissals(ws).records(), []);
  });
});

describe("message/action dispatch (3A)", () => {
  it("offersAction: listed ids, and details only with a diagnosticRef", () => {
    const f = fixture();
    const plain = f.center.raise("agent.auth-required", CHAT("c1"), { agent: "A" }, { actions: [{ id: "retry", label: "Retry" }] })!;
    assert.equal(offersAction(plain, "retry"), true);
    assert.equal(offersAction(plain, "other"), false);
    assert.equal(offersAction(plain, DETAILS_ACTION_ID), false);
    const withRef = f.center.raise("agent.auth-required", CHAT("c2"), { agent: "A" }, { diagnosticRef: 4 })!;
    assert.equal(offersAction(withRef, DETAILS_ACTION_ID), true);
  });

  it("runs the details handler for a message that offers it, and nothing else", () => {
    const f = fixture();
    const message = f.center.raise("agent.auth-required", CHAT("c1"), { agent: "A" }, {
      diagnosticRef: 4,
      actions: [{ id: "retry", label: "Retry" }],
    })!;
    const opened: UserMessage[] = [];
    const table = { details: (m: UserMessage) => { opened.push(m); } };
    assert.equal(dispatchMessageAction(f.center, message.key, "details", table), true);
    assert.equal(opened.length, 1);
    assert.equal(opened[0]!.key, message.key);
    assert.equal(dispatchMessageAction(f.center, message.key, "retry", table), false, "no handler for it yet");
    assert.equal(dispatchMessageAction(f.center, message.key, "forged", table), false);
    assert.equal(dispatchMessageAction(f.center, "unknown", "details", table), false);
    assert.equal(opened.length, 1);
  });

  it("open-chat is offered for a chat-scoped message and focuses the chat that raised it", () => {
    const f = fixture();
    const message = f.center.raise("turn.stalled", CHAT("c7"), { secondsSinceProgress: 400, thresholdSeconds: 300 })!;
    const app = f.center.raise("connection.reconnecting", APP)!;
    assert.equal(offersAction(message, OPEN_CHAT_ACTION_ID), true);
    assert.equal(offersAction(app, OPEN_CHAT_ACTION_ID), false, "an app message has no chat");
    const opened: string[] = [];
    const table = { details: () => {}, openChat: (m: UserMessage) => { opened.push(m.key); } };
    assert.equal(dispatchMessageAction(f.center, message.key, OPEN_CHAT_ACTION_ID, table), true);
    assert.deepEqual(opened, [message.key]);
    assert.equal(dispatchMessageAction(f.center, message.key, OPEN_CHAT_ACTION_ID, { details: () => {} }), false, "a surface without it");
  });
});
describe("message intent fields (3A)", () => {
  it("message/dismiss: bounded key, optional non-negative integer episode", () => {
    assert.deepEqual(parseMessageDismiss({ key: "k" }), { ok: true, fields: { key: "k" } });
    assert.deepEqual(parseMessageDismiss({ key: "k", episode: 0 }), { ok: true, fields: { key: "k", episode: 0 } });
    assert.equal(parseMessageDismiss({ key: "k".repeat(MAX_MESSAGE_KEY_LENGTH) }).ok, true);
    for (const bad of [
      {}, { key: "" }, { key: 1 }, { key: "k".repeat(MAX_MESSAGE_KEY_LENGTH + 1) }, { key: "a\nb" },
      { key: "k", episode: -1 }, { key: "k", episode: 1.5 }, { key: "k", episode: "1" }, { key: "k", episode: Number.MAX_SAFE_INTEGER + 1 },
    ]) assert.equal(parseMessageDismiss(bad).ok, false, JSON.stringify(bad));
  });

  it("message/action: bounded key and action id", () => {
    assert.deepEqual(parseMessageAction({ key: "k", actionId: "details" }), { ok: true, fields: { key: "k", actionId: "details" } });
    for (const bad of [
      {}, { key: "k" }, { actionId: "a" }, { key: "k", actionId: "" }, { key: "k", actionId: 3 },
      { key: "k", actionId: "a".repeat(MAX_MESSAGE_ACTION_ID_LENGTH + 1) }, { key: "", actionId: "a" },
    ]) assert.equal(parseMessageAction(bad).ok, false, JSON.stringify(bad));
  });
});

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
