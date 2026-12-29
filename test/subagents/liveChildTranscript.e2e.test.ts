import { testV1Peer } from "../support/testInitialize.js";
// 31-01 (POST-01): the child live-update tracer — one streamed chunk must
// become exactly one host op, and that op must append one row to the existing
// child \[data-role='timeline'\] without re-shelling it.
//
// 31-02 (POST-01): the child strip is split off the timeline path — a live
// child change posts a diffed `child-facts` message, timeline-only frames post
// nothing, and only explicit bulk transitions (activation, restore rollback,
// staging commit, unavailable enter/exit) re-post view + snapshot.

import assert from "node:assert/strict";
import { client, methods, type LoadSessionResponse, type SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import { loadHostPanel, startChat, flushTwice, chatOf, waitForBinding, type HostHarness, waitUntil, waitForValue } from "../support/panelHostHarness.js";
import { renderer } from "../support/fakeDom.js";
import { createMockAgent } from "../mocks/agent.js";
import { registerAgentRequestHandlers } from "../../src/connection/connection.js";
import type { AgentRequestPort } from "../../src/connection/agentRequestTypes.js";
import { registerSessionUpdateListener } from "../../src/protocol/sessionUpdateListener.js";
import { deferred } from "../support/deferred.js";
import { usageUpdate as childUsage } from "../support/sessionUpdates.js";
import { LOAD_CAPS, RESUME_CAPS } from "../support/restoreFixtures.js";
import { HISTORICAL_BANNER_COPY } from "../../src/host/childFactsView.js";
import { childCostLine } from "../../src/presentation/backgroundText.js";
import { CHILD_CHANGE_DEBOUNCE_MS } from "../../src/subagents/childChangeNotifier.js";
import { createManualClock, manualWakeAfter } from "../support/manualClock.js";
import { settleTicks } from "../support/ticks.js";

const chunk = (t: string): SessionUpdate =>
  ({ sessionUpdate: "agent_message_chunk", messageId: "cm-1", content: { type: "text", text: t } });

type Post = Record<string, unknown>;

const isChildView = (p: Post): boolean => p.t === "view" && p.view === "show-child";
const isChildSnapshot = (p: Post): boolean => p.t === "snapshot" && p.childId !== undefined;
const isChildFacts = (p: Post): boolean => p.t === "child-facts";
const count = (posts: Post[], pred: (p: Post) => boolean): number => posts.filter(pred).length;

/** A host harness with its child-change debounce driven by a manual clock:
 * frames settle through ticks, then the debounce advances deterministically. */
function loadTimedPanel(
  agentOverrides?: Parameters<typeof loadHostPanel>[0],
  opts?: Parameters<typeof loadHostPanel>[2],
): { h: HostHarness; clock: ReturnType<typeof createManualClock>; settleChildChange: () => Promise<void> } {
  const clock = createManualClock();
  const prior = opts?.aggregateDeps;
  const h = loadHostPanel(agentOverrides, undefined, {
    ...opts,
    aggregateDeps: (index) => ({
      wakeAfter: manualWakeAfter(clock),
      ...(prior?.(index) ?? {}),
    }),
  });
  const settleChildChange = async (): Promise<void> => {
    await settleTicks(8);
    clock.advance(CHILD_CHANGE_DEBOUNCE_MS);
    await flushTwice();
  };
  return { h, clock, settleChildChange };
}

/** Settle the child to a stored idle outcome — only an idle child's row is
 * retained (and thus presentable) across a generation retirement. */
const settleChildIdle = async (
  tools: ReturnType<HostHarness["toolsFor"]>,
  settleChildChange: () => Promise<void>,
): Promise<void> => {
  tools.mock.announceSubagent("s1", "child-1", { state: { state: "idle", stopReason: "end_turn" } });
  await settleChildChange();
};

/** Start a chat with one announced (not yet displayed) running child. */
const startChatWithChild = async (h: HostHarness) => {
  const chatId = await startChat(h);
  const tools = h.toolsFor(chatId);
  await h.receive({ command: "chat/send", chatId, text: "root turn" });
  await waitUntil(() => tools.mock.received.prompt.length === 1);
  tools.mock.announceSubagent("s1", "child-1", {
    title: "Researcher",
    state: { state: "running" },
    capabilities: { cancel: {} },
  });
  const childId = await waitForValue(() => h.panel.overview.childIdsByChat()[chatId]?.[0]);
  return { chatId, tools, childId };
};

/** Start a chat with one announced + displayed child. */
const openDisplayedChild = async (h: HostHarness) => {
  const started = await startChatWithChild(h);
  h.panel.overview.activateChild(started.chatId, started.childId);
  await flushTwice();
  return started;
};

/** Wait until the child's own timeline holds at least one row on the host. */
const waitForChildRows = (h: HostHarness, chatId: string, childId: string) =>
  waitUntil(() =>
    chatOf(h, chatId).childNodes().find((n) => n.childId === childId)!.snapshot().items.length > 0);

/** Deferred restoration RPC — the staging window stays open until release. */
const deferredRestore = (succeed: boolean): { release: () => void; loadSession: () => Promise<LoadSessionResponse> } => {
  const gate = deferred<void>();
  return {
    release: () => gate.resolve(),
    loadSession: () =>
      gate.promise.then((): LoadSessionResponse => {
        if (succeed) return {};
        const error = new Error("load rejected") as Error & { code?: number };
        error.code = -32000;
        throw error;
      }),
  };
};

describe("subagent live child transcript (31-01, POST-01)", () => {
  it("one child chunk becomes exactly one child op and one rendered row, never a re-shell", async () => {
    const { h, settleChildChange } = loadTimedPanel();
    try {
      const { chatId, tools, childId } = await startChatWithChild(h);

      // Activate the child and drain the activation posts.
      const activationStart = h.posts.length;
      h.panel.overview.activateChild(chatId, childId);
      await flushTwice();
      const activationPosts = h.posts.slice(activationStart).map((p) => ({ ...p }));
      const activationSnapshot = activationPosts.find((p) => p.t === "snapshot");
      assert.ok(activationSnapshot, "activation posts one child snapshot");
      assert.equal(activationSnapshot!.childId, childId, "the activation snapshot names the child");

      // One chunk in, exactly one child op out.
      const opsBefore = h.posts.filter((p) => p.t === "op").length;
      tools.mock.sendChildUpdate("child-1", chunk("live child text"));
      await waitUntil(() => h.posts.filter((p) => p.t === "op").length === opsBefore + 1);
      await flushTwice();
      const childOps = h.posts.filter((p) => p.t === "op" && p.childId === childId);
      assert.equal(childOps.length, 1, "one chunk produces exactly one child op");
      const op = childOps[0]!;
      assert.equal(op.chatId, chatId, "the op names the owning root");
      const childRev = chatOf(h, chatId).childNodes().find((n) => n.childId === childId)!.snapshot().rev;
      assert.equal(op.rev, childRev, "the op carries the child reducer's own rev");

      // Replay the activation posts + the op through the shared renderer.
      const r = renderer(false);
      for (const p of activationPosts) r.receive(p);
      const timelineBefore = r.root.querySelector("[data-role=\"timeline\"]");
      assert.ok(timelineBefore, "the child shell built a timeline");
      // Count real rows only — the child shell starts with its empty-state row.
      const realRows = (): number => r.rows().filter((row) => (row.dataset.id ?? "") !== "").length;
      const rowsBefore = realRows();
      r.receive(op);
      assert.equal(r.root.querySelector("[data-role=\"timeline\"]"), timelineBefore, "the [data-role='timeline'] element identity is unchanged");
      assert.ok(
        r.rows().some((row) => `${row.textContent ?? ""}${row.innerHTML ?? ""}`.includes("live child text")),
        "the child chunk became a rendered row",
      );
      assert.equal(realRows(), rowsBefore + 1, "exactly one row was appended");

      // Three-way scope guard: a root op and a sibling child's op are inert
      // while this child is displayed.
      r.receive({
        t: "op", chatId, rev: 9999,
        op: { kind: "append", item: { type: "agent", id: "root-op", text: "root text" } },
      });
      r.receive({
        t: "op", chatId, childId: "c99", rev: 9999,
        op: { kind: "append", item: { type: "agent", id: "sibling-op", text: "sibling text" } },
      });
      assert.equal(realRows(), rowsBefore + 1, "root and sibling ops append nothing in this child view");
    } finally {
      h.dispose();
    }
  });
});

describe("child facts differencing (31-02, POST-01)", () => {
  it("activation seeds the baseline: an unchanged timeline-only frame posts no child-facts", async () => {
    const { h, settleChildChange } = loadTimedPanel();
    try {
      const { tools, childId } = await openDisplayedChild(h);
      const baseline = h.posts.length;
      tools.mock.sendChildUpdate("child-1", chunk("timeline only"));
      // The chunk itself is processed as a child op — the proof the frame
      // reached the aggregate before the debounced change fired.
      await waitUntil(() => h.posts.some((p) => p.t === "op" && p.childId === childId));
      await settleChildChange();
      const after = h.posts.slice(baseline);
      assert.equal(count(after, isChildFacts), 0, "a timeline-only frame posts no child-facts");
      assert.equal(count(after, isChildView), 0, "a timeline-only frame re-presents no child view");
      assert.equal(count(after, isChildSnapshot), 0, "a timeline-only frame re-posts no child snapshot");
    } finally {
      h.dispose();
    }
  });

  it("a genuine usage change posts exactly one child-facts with the contract field set; the repeat is silent", async () => {
    const { h, settleChildChange } = loadTimedPanel();
    try {
      const { chatId, tools, childId } = await openDisplayedChild(h);
      const baseline = h.posts.length;
      tools.mock.sendChildUpdate("child-1", childUsage(7, { amount: 0.3, currency: "USD" }));
      await settleChildChange();
      const facts = await waitForValue(() =>
        h.posts.slice(baseline).find(isChildFacts) as Post | undefined);
      await settleChildChange();
      const after = h.posts.slice(baseline);
      assert.equal(count(after, isChildFacts), 1, "exactly one child-facts post for one value change");
      assert.equal(facts.t, "child-facts");
      assert.equal(facts.chatId, chatId, "the facts message names the owning root");
      assert.equal(facts.childId, childId, "the facts message names the displayed child");
      assert.deepEqual(facts.usage, { used: 7, size: 200, cost: { amount: 0.3, currency: "USD" } });
      assert.equal(facts.costLine, childCostLine({ used: 7, size: 200, cost: { amount: 0.3, currency: "USD" } }), "the host-precomputed cost line rides the patch");
      assert.equal(count(after, isChildView), 0, "a facts-only change never re-presents the view");
      assert.equal(count(after, isChildSnapshot), 0, "a facts-only change never re-posts the snapshot");
      // The explicit field set — no index signature, no `unavailable`.
      assert.deepEqual(
        Object.keys(facts).sort(),
        [
          "breadcrumb", "cancelPending", "cancelPermitted", "chatId", "childId", "costLine",
          "designation", "dirs", "historical", "pinnedNotice", "t", "usage",
          "usageHistorical",
        ],
        "the posted facts carry exactly the contract fields",
      );
      assert.equal("unavailable" in facts, false, "unavailable is structural, never a fact");

      // The identical record again: nothing new is posted.
      const repeat = h.posts.length;
      tools.mock.sendChildUpdate("child-1", childUsage(7, { amount: 0.3, currency: "USD" }));
      await settleChildChange();
      assert.equal(count(h.posts.slice(repeat), isChildFacts), 0, "an identical facts record posts nothing");
    } finally {
      h.dispose();
    }
  });

  it("a sibling child's change while another child is displayed posts nothing", async () => {
    const { h, settleChildChange } = loadTimedPanel();
    try {
      const { chatId, tools } = await openDisplayedChild(h);
      tools.mock.announceSubagent("s1", "child-2", {
        title: "Sibling",
        state: { state: "running" },
      });
      const childIds = await waitForValue(() => {
        const ids = h.panel.overview.childIdsByChat()[chatId];
        return ids !== undefined && ids.length === 2 ? ids : undefined;
      });
      const displayed = childIds[0]!;
      h.panel.overview.activateChild(chatId, displayed);
      await flushTwice();
      const baseline = h.posts.length;
      tools.mock.sendChildUpdate("child-2", chunk("sibling text"));
      // Prove the sibling frame reduced on the host, then wait out the debounce.
      await waitUntil(() =>
        chatOf(h, chatId).childNodes().some((n) => n.childId !== displayed && n.snapshot().items.length > 0));
      await settleChildChange();
      const after = h.posts.slice(baseline);
      assert.equal(count(after, isChildFacts), 0, "a sibling change posts no facts for the displayed child");
      assert.equal(count(after, isChildView), 0, "a sibling change re-presents no view");
      assert.equal(count(after, isChildSnapshot), 0, "a sibling change re-posts no snapshot");
    } finally {
      h.dispose();
    }
  });

  it("cancel intent posts exactly one child-facts with cancelPending true and no re-shell", async () => {
    const { h, settleChildChange } = loadTimedPanel();
    try {
      const { chatId, childId } = await openDisplayedChild(h);
      await settleChildChange();
      const baseline = h.posts.length;
      await h.receive({ command: "child/cancel-work", chatId, childId });
      await settleChildChange();
      const facts = await waitForValue(() =>
        h.posts.slice(baseline).find((p) => isChildFacts(p) && p.cancelPending === true) as Post | undefined);
      await settleChildChange();
      const after = h.posts.slice(baseline);
      assert.equal(count(after, isChildFacts), 1, "the cancel intent is exactly one strip patch");
      assert.equal(facts.cancelPermitted, true, "the host permits cancellation for this child");
      assert.equal(facts.cancelPending, true, "the patch reflects the armed pending flag");
      assert.equal(count(after, isChildView), 0, "a cancel intent never re-presents the view");
      assert.equal(count(after, isChildSnapshot), 0, "a cancel intent never re-posts the snapshot");
    } finally {
      h.dispose();
    }
  });

  it("an async cancel-send rejection clears cancelPending through a second child-facts and no re-shell", async () => {
    let mockGetter: (() => ReturnType<typeof createMockAgent>) | undefined;
    const { h, settleChildChange } = loadTimedPanel(
      (getMock) => { mockGetter = getMock; return {}; },
      {
        aggregateDeps: () => ({
          createConnection: (_child: unknown, hooks: { onUpdate(p: unknown): void } & AgentRequestPort) => {
            const app = registerAgentRequestHandlers(
              registerSessionUpdateListener(client({ name: "reject-cancel" }), hooks),
              hooks,
            );
            const conn = app.connect(mockGetter!().app);
            const agent = Object.create(conn.agent) as typeof conn.agent & {
              notify(m: string, p: unknown): Promise<void>;
            };
            agent.notify = (method: string, params: unknown) => {
              // A transport write failure lands asynchronously, after the
              // armed flag has already been displayed.
              if (method === methods.agent.session.cancel) {
                return new Promise<void>((_resolve, reject) => {
                  setTimeout(() => reject(new Error("transport closed")), 30);
                });
              }
              return (conn.agent.notify as (m: string, p: unknown) => Promise<void>)(method, params);
            };
            const wrapped = Object.create(conn) as typeof conn;
            Object.defineProperty(wrapped, "agent", { value: agent });
            return { peer: testV1Peer(wrapped), close: () => conn.close() };
          },
        }),
      },
    );
    try {
      const { chatId, childId } = await openDisplayedChild(h);
      await settleChildChange();
      const baseline = h.posts.length;
      const factsPosts = (): Post[] => h.posts.slice(baseline).filter(isChildFacts);
      const node = chatOf(h, chatId).childNodes().find((n) => n.childId === childId)!;
      await h.receive({ command: "child/cancel-work", chatId, childId });
      await settleChildChange();
      await waitUntil(() => factsPosts().some((p) => p.cancelPending === true));
      await waitForValue(() => node.cancelPending() === false ? true : undefined, "the host flag cleared");
      await settleChildChange();
      const cleared = await waitForValue(() =>
        factsPosts().find((p) => p.cancelPending === false) as Post | undefined);
      const after = h.posts.slice(baseline);
      assert.equal(cleared.cancelPending, false, "the failure clear reaches the strip as a fact");
      assert.equal(count(after, isChildFacts), 2, "armed then cleared: exactly one facts post each");
      assert.equal(count(after, isChildView), 0, "the failure clear never re-presents the view");
      assert.equal(count(after, isChildSnapshot), 0, "the failure clear never re-posts the snapshot");
      assert.equal(node.cancelPending(), false, "the host flag is cleared");
    } finally {
      h.dispose();
    }
  });

  it("the retirement sweep posts the historical banner as child-facts, never as a re-shell", async () => {
    const { h, settleChildChange } = loadTimedPanel();
    try {
      const { chatId, tools, childId } = await openDisplayedChild(h);
      tools.mock.sendChildUpdate("child-1", chunk("retained child work"));
      await waitForChildRows(h, chatId, childId);
      await settleChildIdle(tools, settleChildChange);
      const baseline = h.posts.length;
      // Connection loss retires the generation — the sweep flips the node
      // historical and schedules a NON-bulk child change.
      await chatOf(h, chatId).reconnect();
      await settleChildChange();
      const facts = await waitForValue(() =>
        h.posts.slice(baseline).find((p) => isChildFacts(p) && p.historical === true) as Post | undefined);
      await settleChildChange();
      const after = h.posts.slice(baseline);
      assert.equal(facts.historicalBanner, HISTORICAL_BANNER_COPY);
      assert.equal(count(after, isChildFacts), 1, "exactly one facts patch carries the historical flip");
      assert.equal(count(after, isChildView), 0, "the historical flip is never a re-shell");
      assert.equal(count(after, isChildSnapshot), 0, "the historical flip never re-posts the snapshot");
    } finally {
      h.dispose();
    }
  });
});

describe("child bulk re-present transitions (31-02, POST-01)", () => {
  it("restore rollback re-presents view + snapshot exactly once and posts no child-facts", async () => {
    const restore = deferredRestore(false);
    const { h, settleChildChange } = loadTimedPanel(() => ({ initialize: LOAD_CAPS, ...restore }));
    try {
      const { chatId, tools, childId } = await openDisplayedChild(h);
      tools.mock.sendChildUpdate("child-1", chunk("retained child work"));
      await waitForChildRows(h, chatId, childId);
      await settleChildIdle(tools, settleChildChange);
      // Drain the retirement sweep's facts patch first, then measure the
      // rollback slice alone.
      const reconnecting = chatOf(h, chatId).reconnect();
      await settleChildChange();
      await waitForValue(() =>
        h.posts.find((p) => isChildFacts(p) && p.historical === true) as Post | undefined);
      await settleChildChange();
      await waitUntil(() => tools.mock.received.load.length >= 1);
      const baseline = h.posts.length;
      restore.release();
      await reconnecting;
      await waitForBinding(h, chatId, "failed-open");
      await settleChildChange();
      const after = h.posts.slice(baseline);
      assert.equal(count(after, isChildView), 1, "the rollback re-presents the child view exactly once");
      assert.equal(count(after, isChildSnapshot), 1, "the rollback re-posts exactly one child snapshot");
      assert.equal(count(after, isChildFacts), 0, "a rollback is structural — it posts no facts patch");
    } finally {
      h.dispose();
    }
  });

  it("staging commit re-presents view + snapshot exactly once and posts no child-facts", async () => {
    const restore = deferredRestore(true);
    const { h, settleChildChange } = loadTimedPanel(() => ({ initialize: RESUME_CAPS, resumeSession: () => restore.loadSession() }));
    try {
      const { chatId, tools, childId } = await openDisplayedChild(h);
      tools.mock.sendChildUpdate("child-1", chunk("retained child work"));
      await waitForChildRows(h, chatId, childId);
      await settleChildIdle(tools, settleChildChange);
      const reconnecting = chatOf(h, chatId).reconnect();
      await settleChildChange();
      await waitForValue(() =>
        h.posts.find((p) => isChildFacts(p) && p.historical === true) as Post | undefined);
      await settleChildChange();
      await waitUntil(() => tools.mock.received.resume.length >= 1);
      // The replay re-announces the child inside the staging window.
      tools.mock.announceSubagent("s1", "child-1", { title: "Researcher", state: { state: "running" } });
      await settleChildChange();
      const baseline = h.posts.length;
      restore.release();
      await reconnecting;
      await waitForBinding(h, chatId, "established");
      await settleChildChange();
      const after = h.posts.slice(baseline);
      assert.equal(count(after, isChildView), 1, "the staging commit re-presents the child view exactly once");
      assert.equal(count(after, isChildSnapshot), 1, "the staging commit re-posts exactly one child snapshot");
      assert.equal(count(after, isChildFacts), 0, "the staging commit is structural — no facts patch");
    } finally {
      h.dispose();
    }
  });

  it("a load replay region reset re-presents exactly once and replayed frames never stack onto stale rows", async () => {
    const restore = deferredRestore(true);
    const { h, settleChildChange } = loadTimedPanel(() => ({ initialize: LOAD_CAPS, ...restore }));
    try {
      const { chatId, tools, childId } = await openDisplayedChild(h);
      const activationStart = h.posts.findIndex((p) => isChildView(p) && p.childId === childId);
      assert.ok(activationStart >= 0, "the child view was presented");
      // Retained pre-load content is on screen when the replay starts.
      tools.mock.sendChildUpdate("child-1", chunk("retained child work"));
      await waitForChildRows(h, chatId, childId);
      await settleChildChange();
      await settleChildIdle(tools, settleChildChange);
      const reconnecting = chatOf(h, chatId).reconnect();
      await settleChildChange();
      await waitForValue(() =>
        h.posts.find((p) => isChildFacts(p) && p.historical === true) as Post | undefined);
      await settleChildChange();
      await waitUntil(() => tools.mock.received.load.length >= 1);

      // The replay re-announces the retained child: the host clears its region.
      const resetStart = h.posts.length;
      tools.mock.announceSubagent("s1", "child-1", { title: "Researcher", state: { state: "running" } });
      await settleChildChange();
      const resetPosts = h.posts.slice(resetStart);
      assert.equal(count(resetPosts, isChildView), 1, "the region reset re-presents the child view exactly once");
      assert.equal(count(resetPosts, isChildSnapshot), 1, "the region reset re-posts exactly one child snapshot");
      const resetSnapshot = resetPosts.find(isChildSnapshot)!;
      assert.deepEqual(resetSnapshot.items, [], "the reset snapshot is the cleared child region");
      assert.equal(resetPosts.find(isChildView)!.unavailable, true, "the cleared historical region re-presents as unavailable");

      // Renderer trace: activation + pre-load row, the reset pair, then a
      // replayed frame. The reset replaces the region; the replay is inert and
      // never stacks onto the retained rows.
      const r = renderer(false);
      for (const p of h.posts.slice(activationStart, resetStart)) r.receive(p);
      const staleTimeline = r.root.querySelector("[data-role=\"timeline\"]");
      assert.ok(staleTimeline, "the retained pre-load timeline is on screen");
      assert.equal(r.rows().filter((row) => (row.dataset.id ?? "") !== "").length, 1, "the retained pre-load row is on screen");
      for (const p of resetPosts) r.receive(p);
      assert.equal(r.root.querySelector("[data-role=\"timeline\"]"), undefined, "the reset replaced the stale timeline region");
      assert.ok(r.root.querySelector("[data-role=child-unavailable]"), "the reset shows the cleared-region empty state");
      r.receive({
        t: "op",
        chatId,
        childId,
        rev: (resetSnapshot.rev as number) + 1,
        op: { kind: "append", item: { type: "agent", id: "replayed-1", text: "replayed child work" } },
      });
      assert.equal(r.root.querySelector("[data-role=\"timeline\"]"), undefined, "the replayed frame never revives the stale timeline");

      restore.release();
      await reconnecting;
    } finally {
      h.dispose();
    }
  });

  it("unavailable enter and leave each re-present view + snapshot exactly once", async () => {
    const restore = deferredRestore(true);
    const { h, settleChildChange } = loadTimedPanel(() => ({ initialize: LOAD_CAPS, ...restore }));
    try {
      // Display a child with NO retained content — the retired state is
      // `unavailable`, a structural transition.
      const { chatId, tools, childId } = await openDisplayedChild(h);
      await settleChildIdle(tools, settleChildChange);
      const baseline = h.posts.length;
      const reconnecting = chatOf(h, chatId).reconnect();
      // Enter: the retirement sweep makes the empty child unavailable, which
      // re-presents view + snapshot instead of patching the strip.
      await settleChildChange();
      await waitForValue(() =>
        h.posts.slice(baseline).find((p) => isChildSnapshot(p) && p.childId === childId) as Post | undefined);
      await waitUntil(() => tools.mock.received.load.length >= 1);
      // The replay re-announces the child so the staged record commits.
      tools.mock.announceSubagent("s1", "child-1", { title: "Researcher", state: { state: "running" } });
      await settleChildChange();
      const leaveBaseline = h.posts.length;
      restore.release();
      await reconnecting;
      await waitForBinding(h, chatId, "established");
      await settleChildChange();
      const enterSlice = h.posts.slice(baseline, leaveBaseline);
      const leaveSlice = h.posts.slice(leaveBaseline);
      assert.equal(count(enterSlice, isChildView), 1, "entering unavailable re-presents the view once");
      assert.equal(count(enterSlice, isChildSnapshot), 1, "entering unavailable re-posts one snapshot");
      assert.equal(count(leaveSlice, isChildView), 1, "leaving unavailable re-presents the view once");
      assert.equal(count(leaveSlice, isChildSnapshot), 1, "leaving unavailable re-posts one snapshot");
      assert.equal(count(enterSlice, isChildFacts), 0, "the structural transition is never a patch");
      assert.equal(count(leaveSlice, isChildFacts), 0, "the structural transition is never a patch");
    } finally {
      h.dispose();
    }
  });
});

describe("child burst host trace (31-02, POST-01)", () => {
  const chunkN = (i: number): SessionUpdate =>
    ({ sessionUpdate: "agent_message_chunk", messageId: `cm-${i}`, content: { type: "text", text: `frame ${i}` } });

  it("activation is one view + one snapshot + one interactions; a 20-frame burst adds no view or snapshot", async () => {
    const { h, settleChildChange } = loadTimedPanel();
    try {
      const { chatId, tools, childId } = await startChatWithChild(h);

      const activationStart = h.posts.length;
      h.panel.overview.activateChild(chatId, childId);
      await flushTwice();
      const activation = h.posts.slice(activationStart);
      assert.equal(count(activation, isChildView), 1, "activation posts exactly one child view");
      const snapshots = activation.filter(isChildSnapshot);
      assert.equal(snapshots.length, 1, "activation posts exactly one child snapshot");
      assert.equal(snapshots[0]!.childId, childId, "the activation snapshot names the child");
      assert.equal(
        count(activation, (p) => p.t === "interactions"),
        1,
        "the child's own card set rides the activation tail exactly once",
      );

      const burstStart = h.posts.length;
      const childOpCount = (): number => count(h.posts, (p) => p.t === "op" && p.childId === childId);
      const opsBefore = childOpCount();
      for (let i = 0; i < 20; i++) tools.mock.sendChildUpdate("child-1", chunkN(i));
      await waitUntil(() => childOpCount() === opsBefore + 20);
      await settleChildChange();
      const burst = h.posts.slice(burstStart);
      assert.equal(childOpCount(), opsBefore + 20, "20 frames produce 20 child ops");
      assert.equal(count(burst, isChildView), 0, "a live burst re-presents no child view");
      assert.equal(count(burst, isChildSnapshot), 0, "a live burst re-posts no child snapshot");
    } finally {
      h.dispose();
    }
  });
});
