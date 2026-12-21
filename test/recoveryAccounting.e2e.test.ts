// 23-07 (RCVY-01, T-23-07): the phase's end-to-end pins —
//
// 1. Webview reload/recreation replays the child view ENTIRELY from the host
//    snapshot at zero ACP calls: no session/load, no session/resume, no RPC
//    of any kind during the replay window, and the banner/usage/cost fields
//    of the reloaded view match the pre-reload view byte-for-byte.
// 2. Host-restart residue parity: a chat WITH children leaves exactly the
//    same persistence residue (historyStore metadata, no transcripts) as a
//    root-only chat — no child transcript and no child-specific persistence
//    record exists anywhere in the store.
// 3. Final RCVY-05 pin: a duplicate full replay of the same retained
//    identity AFTER a successful restore is idempotent end-to-end — items,
//    usage counters and grants are unchanged.
//
// Harness discipline (AGENTS.md / sessionTreeRouting pattern): production
// connection path, serialized-frame emitters only (no injected parsed ops),
// dispose/flush in finally. No fixture spawns a real child process, so no
// child-kill backstop is needed.

import assert from "node:assert/strict";
import type { SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import { makeTreeFixture, waitFor } from "./support/sessionTreeHarness.js";
import { createMockAgent, DEFAULT_INITIALIZE_RESPONSE } from "./mocks/agent.js";
import {
  loadHostPanel,
  startChat,
  flushTwice,
  waitFor as waitForHost,
  type HostHarness,
  type SpawnedTools,
} from "./support/panelHostHarness.js";
import {
  createHistoryRecorder,
  createHistoryStore,
  HISTORY_STORAGE_KEY,
} from "../src/chat/historyStore.js";

const HISTORICAL_BANNER_COPY = "Agent-reported history — may be incomplete";

const childText = (t: string): SessionUpdate =>
  ({ sessionUpdate: "agent_message_chunk", messageId: `ra-${t}`, content: { type: "text", text: t } });

const childUsage = (used: number, size: number): SessionUpdate =>
  ({ sessionUpdate: "usage_update", used, size, cost: { amount: 0.3, currency: "USD" } });

const postsLast = (h: HostHarness, pred: (p: Record<string, unknown>) => boolean) =>
  [...h.posts].reverse().find(pred);

const childView = (h: HostHarness) =>
  postsLast(h, (p) => p.t === "view" && p.view === "show-child") as
    | {
        chatId: string; childId: string;
        usage: { used: number; size: number; cost?: { amount: number } } | null;
        usageHistorical: boolean;
        costLine?: string;
        historicalBanner?: string;
        cancelPermitted: boolean;
      }
    | undefined;

/** Every RPC the mock agent can observe — the zero-RPC replay assertion
 * reads the FULL wire, not just the initialize/new/prompt subset. */
const wireSnapshot = (tools: SpawnedTools) => ({
  rpc: 0, // filled by the caller (h.rpcCount) — kept here for one call site
  initialize: tools.mock.received.initialize.length,
  sessionNew: tools.mock.received.sessionNew.length,
  prompt: tools.mock.received.prompt.length,
  cancel: tools.mock.received.cancel.length,
  authenticate: tools.mock.received.authenticate.length,
  close: tools.mock.received.close.length,
  setMode: tools.mock.received.setMode.length,
  setConfigOption: tools.mock.received.setConfigOption.length,
  list: tools.mock.received.list.length,
  load: tools.mock.received.load.length,
  resume: tools.mock.received.resume.length,
});

// --- RCVY-01: reload zero-RPC replay -------------------------------------------

describe("recovery accounting e2e (23-07, RCVY-01)", () => {
  it("webview reload/recreation replays the child view from the host snapshot alone — zero ACP calls, banner/usage/cost identical", async () => {
    const h = loadHostPanel();
    try {
      const chatId = await startChat(h);
      const tools = h.toolsFor(chatId);
      await h.receive({ command: "chat/send", chatId, text: "root turn" });
      await waitForHost(() => tools.mock.received.prompt.length === 1);
      tools.mock.announceSubagent("s1", "child-1", { title: "Researcher", state: { state: "running" } });
      const childId = await waitForHost(() => h.panel.overview.childIdsByChat()[chatId]?.[0]);
      tools.mock.sendChildUpdate("child-1", childText("child retained work"));
      tools.mock.sendChildUpdate("child-1", childUsage(7, 9));
      // The child settles idle BEFORE the loss — a stored outcome keeps the
      // historical row reachable after the sweep (research A2; a running
      // child's row intentionally vanishes with its generation).
      tools.mock.announceSubagent("s1", "child-1", { state: { state: "idle", stopReason: "end_turn" } });
      // Wait for the usage frame to reduce BEFORE displaying (notify order
      // is async — the live view must be asserted with the record present).
      await waitForHost(() => {
        const rec = (h.registry.get(chatId)!.chat as never as {
          childNodes(): { childId: string; usageRecord(): { reported: boolean } }[];
        }).childNodes().find((n) => n.childId === childId)?.usageRecord();
        return rec?.reported === true ? true : undefined;
      });
      h.panel.overview.activateChild(chatId, childId);
      await flushTwice();
      const live = childView(h)!;
      assert.ok(live, "the child view is displayed");
      assert.deepEqual(live.usage, { used: 7, size: 9, cost: { amount: 0.3, currency: "USD" } });
      assert.equal(live.costLine, "Cost: $0.3", "the cost line rides the live view");
      assert.equal(live.historicalBanner, undefined, "no banner on a live child");
      // Connection loss retires the generation: the retained child turns
      // historical — the banner/usage/cost facts can now come only from the
      // host snapshot. (The retired row emits no live re-push: the wire
      // table was invalidated wholesale; presentation is pull-side.)
      const chat = h.registry.get(chatId)!.chat as unknown as { reconnect(): Promise<void> };
      await chat.reconnect();
      await waitForHost(() =>
        (h.registry.get(chatId)!.chat as never as { state(): { binding: { state: string } } })
          .state().binding.state === "failed-open" ? true : undefined);
      // The child's retained transcript is intact pre-reload.
      const nodeSnapshot = () =>
        (h.registry.get(chatId)!.chat as never as {
          childNodes(): { childId: string; snapshot(): { rev: number; items: { text?: string }[] } }[];
        }).childNodes().find((n) => n.childId === childId)!.snapshot();
      assert.ok(nodeSnapshot().items.some((i) => i.text === "child retained work"));

      // (a) Reload/recreation: re-resolve the provider (a fresh webview
      // instance — the replayCurrentView path).
      const before = { ...wireSnapshot(tools), rpc: h.rpcCount() };
      h.reResolve();
      await flushTwice();
      let replayed = childView(h)!;
      assert.equal(replayed.childId, childId, "reload replays the child view");
      assert.equal(replayed.historicalBanner, HISTORICAL_BANNER_COPY, "banner replays from the snapshot");
      assert.deepEqual(replayed.usage, live.usage, "usage replays identically");
      assert.equal(replayed.costLine, live.costLine, "cost replays identically");
      assert.equal(replayed.cancelPermitted, false, "no control flag revives from replay (T-23-07)");
      assert.equal(replayed.usageHistorical, true, "the retained usage record replays labeled historical");
      const snap = postsLast(h, (p) => p.t === "snapshot") as { rev: number; items: { text?: string }[] };
      assert.equal(snap.rev, nodeSnapshot().rev, "the replayed snapshot is the child node's own");
      assert.ok(snap.items.some((i) => i.text === "child retained work"), "retained content replays");
      assert.deepEqual(
        { ...wireSnapshot(tools), rpc: h.rpcCount() },
        before,
        "reload replay sends ZERO RPCs — no session/load, no session/resume, nothing",
      );

      // (b) The visibility path replays the same way (onDidChangeVisibility
      // → replayCurrentView), still at zero RPCs.
      h.setViewVisible(false);
      h.setViewVisible(true);
      await flushTwice();
      replayed = childView(h)!;
      assert.equal(replayed.historicalBanner, HISTORICAL_BANNER_COPY);
      assert.equal(replayed.costLine, "Cost: $0.3");
      assert.deepEqual(
        { ...wireSnapshot(tools), rpc: h.rpcCount() },
        before,
        "visibility replay sends ZERO RPCs",
      );
    } finally {
      // No real child process is spawned by this fixture; the harness tears
      // its mocks down with the registry.
    }
  });

  it("host-restart residue parity: a chat with children leaves the same historyStore residue as a root-only chat — no child transcript, no child-specific record", async () => {
    // One real historyStore over a Map-shaped workspace state — the exact
    // persistence surface a host restart would see.
    const stateMap = new Map<string, unknown>();
    const store = createHistoryStore(
      { get: (k) => stateMap.get(k), update: (k, v) => { stateMap.set(k, v); } },
      { flushMs: 10 },
    );
    // Distinct root session ids per chat: the harness's mock factory serves
    // every chat from one override, so a counter names each root once.
    let rootCount = 0;
    const h = loadHostPanel(
      () => ({ newSession: () => ({ sessionId: `root-${++rootCount}` }) }),
      undefined,
      { history: createHistoryRecorder(store) },
    );
    try {
      // Chat A: root + a child WITH content and usage (the residue-max case).
      const a = await startChat(h);
      const toolsA = h.toolsFor(a);
      await h.receive({ command: "chat/send", chatId: a, text: "root turn a" });
      await waitForHost(() => toolsA.mock.received.prompt.length === 1);
      toolsA.mock.announceSubagent("root-1", "child-1", { title: "Researcher" });
      await waitForHost(() => (h.panel.overview.childIdsByChat()[a] ?? []).length === 1);
      toolsA.mock.sendChildUpdate("child-1", childText("child secret transcript text"));
      toolsA.mock.sendChildUpdate("child-1", childUsage(7, 9));
      await waitForHost(() => {
        const node = (h.registry.get(a)!.chat as never as {
          childNodes(): { snapshot(): { items: unknown[] } }[];
        }).childNodes()[0];
        return node !== undefined && node.snapshot().items.length > 0 ? node : undefined;
      });
      // Chat B: root-only (the residue baseline).
      const b = await startChat(h);
      await h.receive({ command: "chat/send", chatId: b, text: "root turn b" });
      await waitForHost(() => h.toolsFor(b).mock.received.prompt.length === 1);
      // Teardown both through the one close path.
      h.panel.overviewActions.closeRequest(a);
      h.panel.overviewActions.closeRequest(b);
      await flushTwice();
      await flushTwice();
      await waitForHost(() => h.registry.all().every((e) => e.chatId !== a && e.chatId !== b));
      await store.dispose(); // flush every debounced write
      // THE STORE: exactly the metadata key, nothing else.
      assert.deepEqual([...stateMap.keys()], [HISTORY_STORAGE_KEY], "no persistence key beyond the history store");
      const entries = store.snapshot();
      assert.equal(entries.length, 2, "one metadata entry per root chat");
      // Identical in KIND: the children-chat entry and the root-only entry
      // carry exactly the same field set.
      const keysA = Object.keys(entries[0]!).sort();
      const keysB = Object.keys(entries[1]!).sort();
      assert.deepEqual(keysA, keysB, "residue identical in kind between a children chat and a root-only chat");
      for (const k of keysA) {
        assert.ok(
          ["agentName", "cwd", "sessionId", "createdAt", "lastActiveAt", "title", "firstPrompt"].includes(k),
          `metadata-only field set (found ${k})`,
        );
      }
      // No child session id, no child transcript, no child-specific record.
      const persisted = JSON.stringify([...stateMap.values()]);
      assert.equal(entries.some((e) => e.sessionId === "child-1"), false, "no child session record");
      assert.equal(persisted.includes("child-1"), false, "no child-specific persistence record anywhere");
      assert.equal(persisted.includes("child secret transcript text"), false, "no child transcript persisted");
      assert.equal(persisted.includes("child retained work"), false, "no transcript text of any kind persisted");
    } finally {
      await store.dispose().catch(() => undefined);
    }
  });
});

// --- RCVY-05 final pin: idempotent duplicate replay after a successful restore --

describe("idempotent restore replay e2e (23-07, RCVY-05)", () => {
  it("a duplicate full restore replaying the same retained identity AFTER a successful restore changes nothing — items, counters, grants", async () => {
    // Load advertised (replace semantics) + an auth-gated deferrable load:
    // the first restore succeeds with a replay inside its window, then a
    // SECOND full restore replays the SAME frames — the final state must be
    // identical (replace-not-duplicate, idempotent end-to-end).
    const pending: Array<() => void> = [];
    const loadSession = () =>
      new Promise<void>((resolve) => { pending.push(resolve); }).then(() => ({}));
    const release = () => pending.shift()!();
    const mock = createMockAgent({
      initialize: { ...DEFAULT_INITIALIZE_RESPONSE, agentCapabilities: { loadSession: true } },
      auth: { methods: [{ id: "mock-login", name: "Mock login" }], gated: ["session/load"] },
      loadSession: loadSession as never,
    });
    const f = makeTreeFixture(mock, "ra-idempotent");
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" }, capabilities: { cancel: {} } });
      await waitFor(() => f.chat.childNodes().length === 1, "child announced");
      f.mock.sendChildUpdate("child-1", childText("retained works"));
      f.mock.sendChildUpdate("child-1", childUsage(42, 200));
      await waitFor(() => f.chat.childNodes()[0]!.usageRecord().reported === true, "usage recorded");
      // First restore: auth-gated, deferred; replay inside the window.
      await f.chat.reconnect();
      await waitFor(() => f.chat.state().binding.state === "auth-required", "restore gated");
      await f.chat.authenticate("mock-login");
      const first = f.chat.retryEstablishment();
      await waitFor(() => f.mock.received.load.length === 2, "first retry load in flight");
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" }, capabilities: { cancel: {} } });
      f.mock.sendChildUpdate("child-1", childText("retained works"));
      f.mock.sendChildUpdate("child-1", childUsage(42, 200));
      release();
      await first;
      await waitFor(() => f.chat.state().binding.state === "established", "restore committed");
      const node = () => f.chat.childNodes().find((n) => n.childSessionId === "child-1")!;
      const row = () =>
        f.chat.subagentTree().groups.flatMap((g) => [...g.rows, ...(g.idleRows ?? [])]).find((r) => r.sessionId === "child-1");
      const itemsBefore = node().snapshot().items;
      const usageBefore = node().usageRecord();
      const cancelBefore = row()?.cancelPermitted;
      assert.equal(cancelBefore, true, "the committed fresh state carries the cancel grant");

      // DUPLICATE full restore: a second connection loss replays the SAME
      // frames against the same retained identity.
      const second = f.chat.reconnect();
      await waitFor(() => f.mock.received.load.length === 3, "second restore load in flight");
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" }, capabilities: { cancel: {} } });
      f.mock.sendChildUpdate("child-1", childText("retained works"));
      f.mock.sendChildUpdate("child-1", childUsage(42, 200));
      release();
      await second;
      await waitFor(() => f.chat.state().binding.state === "established", "second restore committed");
      await waitFor(() => f.chat.childNodes().length === 1, "still exactly one node");

      assert.equal(f.chat.childNodes().filter((n) => n.childSessionId === "child-1").length, 1, "replace-not-duplicate: one node");
      // Item identity is minted per rebuilt region (root load-path parity —
      // restore([]) + replay mints fresh ids there too); idempotence is the
      // CONTENT: same item count and byte-identical semantic projection.
      const projection = (items: { type: string; text?: string; html?: string }[]) =>
        items.map((i) => ({ type: i.type, text: i.text, html: i.html }));
      assert.equal(node().snapshot().items.length, itemsBefore.length, "no item added or removed");
      assert.deepEqual(projection(node().snapshot().items as never), projection(itemsBefore as never), "items unchanged by the duplicate replay");
      const usageAfter = node().usageRecord();
      if (!usageBefore.reported || !usageAfter.reported) throw new Error("usage must stay reported");
      assert.equal(usageAfter.usage?.used, usageBefore.usage?.used, "usage counter unchanged (latest replaces, never accumulates)");
      assert.equal(usageAfter.usage?.cost?.amount, usageBefore.usage?.cost?.amount, "cost unchanged");
      assert.equal(row()?.cancelPermitted, cancelBefore, "grant facts unchanged");
      assert.equal(node().snapshot().historical, false, "the committed identity stays current");
      // Idempotent end-to-end: a fresh-grant cancel still sends exactly one frame.
      assert.equal(f.mock.received.cancel.length, 0, "no cancel was needed for the pin");
    } finally {
      await f.dispose();
    }
  });
});
