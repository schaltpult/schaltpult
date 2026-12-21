// 56-03 (D-06, G-PARITY): the shipped native hosts and the browser host build
// child rows and child strip facts through ONE module each. This suite proves
// equality against those modules on the real panel/coordinator harness and
// pins the single-source rule at the source level, so a later edit cannot fork
// the two hosts silently.

import assert from "node:assert/strict";
import { projectChildRows } from "../src/agentOverview/childRows.js";
import { flattenSubagentRows } from "../src/agentOverview/treeProjection.js";
import type { ChildRowSummary } from "../src/agentOverview/contract.js";
import {
  flushTwice,
  loadHostPanel,
  startChat,
  waitFor,
  type HostHarness,
} from "./support/panelHostHarness.js";

/** The card's child rows as the coordinator published them. */
function postedChildRows(h: HostHarness, chatId: string): readonly ChildRowSummary[] {
  const card = h.panel.overview.snapshot().cards.find((c) => c.chatId === chatId);
  assert.ok(card, "the chat has an overview card");
  return card.children ?? [];
}

function rowByTitle(h: HostHarness, chatId: string, title: string): ChildRowSummary {
  const row = postedChildRows(h, chatId).find((r) => r.title === title);
  assert.ok(row, `a child row titled ${title} is announced`);
  return row;
}

/** Announce a nested tree with an idle group and wait for it to settle. */
async function treeFixture(h: HostHarness): Promise<string> {
  const chatId = await startChat(h);
  const tools = h.toolsFor(chatId);
  await h.receive({ command: "chat/send", chatId, text: "root turn" });
  await waitFor(() => (tools.mock.received.prompt.length === 1 ? true : undefined));
  tools.mock.announceSubagent("s1", "child-1", {
    title: "Researcher",
    state: { state: "running" },
    capabilities: { cancel: {} },
  });
  tools.mock.announceSubagent("child-1", "child-1a", {
    title: "Reader",
    state: { state: "running" },
  });
  tools.mock.announceSubagent("s1", "child-idle-1", {
    title: "Idle One",
    state: { state: "idle", stopReason: "end_turn" },
  });
  tools.mock.announceSubagent("s1", "child-idle-2", {
    title: "Idle Two",
    state: { state: "idle", stopReason: "end_turn" },
  });
  await waitFor(() => {
    const rows = postedChildRows(h, chatId);
    return rows.length === 5 &&
      rows.some((r) => r.idleGroup !== undefined) &&
      rows.some((r) => r.title === "Reader")
      ? rows
      : undefined;
  });
  return chatId;
}

describe("child host parity: native overview row projection (56-03)", () => {
  it("posts exactly projectChildRows for a nested, collapsed, idle-grouped tree with a selected child", async () => {
    const h = loadHostPanel();
    try {
      const chatId = await treeFixture(h);
      const researcher = rowByTitle(h, chatId, "Researcher");
      const reader = rowByTitle(h, chatId, "Reader");
      const group = rowByTitle(h, chatId, "Inactive subagents (2)");

      // Native user actions: collapse the branch, reveal the idle group and
      // select the nested child under the collapsed branch.
      assert.equal(h.panel.overview.toggleExpand(chatId, researcher.childId), true);
      assert.equal(h.panel.overview.toggleIdleGroup(chatId, group.childId), true);
      assert.notEqual(h.panel.overview.activateChild(chatId, reader.childId), false);
      await flushTwice();

      const view = h.registry.get(chatId)!.chat.subagentTree();
      const expected = projectChildRows({
        view,
        collapsed: new Set([researcher.childId]),
        isIdleGroupExpanded: (key) => key === "root",
        selectedChildId: reader.childId,
      });

      assert.deepEqual(postedChildRows(h, chatId), expected);
      const nested = postedChildRows(h, chatId).find((r) => r.childId === reader.childId)!;
      assert.equal(nested.hidden, false, "the selected descendant's path is never hidden");
    } finally {
      h.dispose();
    }
  });
});

// --- Task 2: the native panel's child strip facts -------------------------

import type { SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import { buildChildFacts, HISTORICAL_BANNER_COPY } from "../src/host/childFactsView.js";
import { DEFAULT_INITIALIZE_RESPONSE } from "./mocks/agent.js";

type Post = Record<string, unknown>;
type ChildView = Post & {
  t: "view";
  view: "show-child";
  chatId: string;
  childId: string;
  breadcrumb: { label: string; chatId: string; childId?: string }[];
};

const isChildView = (p: Post, chatId: string, childId: string): boolean =>
  p.t === "view" && p.view === "show-child" && p.chatId === chatId && p.childId === childId;

function lastChildView(h: HostHarness, chatId: string, childId: string): ChildView {
  const view = [...h.posts].reverse().find((p) => isChildView(p, chatId, childId));
  assert.ok(view, "the child view was posted");
  return view as ChildView;
}

/** Leave the child view and present it again so the activation path (not the
 * live patch path) posts a fresh show-child frame with current host facts. */
async function presentChildAgain(
  h: HostHarness,
  chatId: string,
  childId: string,
): Promise<ChildView> {
  h.panel.activateChat(chatId, "panel");
  await flushTwice();
  assert.notEqual(h.panel.overview.activateChild(chatId, childId), false);
  await flushTwice();
  return lastChildView(h, chatId, childId);
}

/** Key-for-key equality: the posted strip fields ARE buildChildFacts output
 * for the same node, row and binding state. */
function assertFactsMatch(
  h: HostHarness,
  chatId: string,
  childId: string,
  posted: ChildView,
): Record<string, unknown> {
  const entry = h.registry.get(chatId)!;
  const view = entry.chat.subagentTree();
  const row = flattenSubagentRows(view).find((r) => r.childId === childId);
  const node = entry.chat.childNodes().find((n) => n.childId === childId);
  assert.ok(row && node, "the child row and node are live");
  const {
    t: _t,
    view: _view,
    chatId: _chatId,
    childId: _childId,
    cwd: _cwd,
    draft: _draft,
    unavailable,
    ...facts
  } = posted;
  const built = buildChildFacts({
    rootChatId: chatId,
    rootTitle: posted.breadcrumb[0]!.label,
    row: row!,
    node: node!,
    bindingState: entry.chat.state().binding.state,
  });
  assert.deepEqual(facts, built.facts);
  assert.equal(unavailable === true, built.unavailable);
  return facts;
}

const childUsage = (
  used: number,
  cost?: { amount: number; currency: string },
): SessionUpdate =>
  ({ sessionUpdate: "usage_update", used, size: 200, ...(cost !== undefined ? { cost } : {}) }) as SessionUpdate;

const LOAD_CAPS = {
  ...DEFAULT_INITIALIZE_RESPONSE,
  agentCapabilities: { loadSession: true },
};

/** Deferred session/load — holds the restoration window open until release. */
function deferredLoad(): { release(): void; loadSession(): Promise<never> } {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  return {
    release,
    loadSession: () =>
      gate.then(() => ({}) as never),
  };
}

/** Settle the 10 ms child-change debounce, then drain microtasks. */
const settleChildChange = async (): Promise<void> => {
  await new Promise((r) => setTimeout(r, 40));
  await flushTwice();
};

/** A running child with a live timeline (and, optionally, no content). */
async function liveChild(
  h: HostHarness,
  withContent: boolean,
): Promise<{ chatId: string; childId: string; tools: ReturnType<HostHarness["toolsFor"]> }> {
  const chatId = await startChat(h);
  const tools = h.toolsFor(chatId);
  await h.receive({ command: "chat/send", chatId, text: "root turn" });
  await waitFor(() => (tools.mock.received.prompt.length === 1 ? true : undefined));
  tools.mock.announceSubagent("s1", "child-1", {
    title: "Researcher",
    state: { state: "running" },
    capabilities: { cancel: {} },
  });
  const childId = await waitFor(() => h.panel.overview.childIdsByChat()[chatId]?.[0]);
  if (withContent) {
    tools.mock.sendChildUpdate("child-1", {
      sessionUpdate: "agent_message_chunk",
      messageId: "cm-1",
      content: { type: "text", text: "retained child work" },
    });
    await waitFor(() =>
      (h.registry.get(chatId)!.chat.childNodes().find((n) => n.childId === childId)!.snapshot().items.length > 0
        ? true
        : undefined),
    );
  }
  return { chatId, childId, tools };
}

/** Retire the child's generation with the given restore call outstanding. */
async function reconnectChat(
  h: HostHarness,
  chatId: string,
  tools: ReturnType<HostHarness["toolsFor"]>,
  restore: ReturnType<typeof deferredLoad>,
): Promise<{ reconnecting: Promise<void> }> {
  tools.mock.announceSubagent("s1", "child-1", {
    state: { state: "idle", stopReason: "end_turn" },
  });
  await settleChildChange();
  const reconnecting = (h.registry.get(chatId)!.chat as unknown as { reconnect(): Promise<void> }).reconnect();
  await waitFor(() =>
    (h.registry.get(chatId)!.chat.state().binding.state === "restoration-required"
      ? true
      : undefined),
  );
  return { reconnecting };
}

describe("child host parity: native panel strip facts (56-03)", () => {
  it("posts exactly buildChildFacts for a live child across every usage and cost state", async () => {
    const h = loadHostPanel();
    try {
      const { chatId, childId, tools } = await liveChild(h, false);
      let posted = await presentChildAgain(h, chatId, childId);
      let facts = assertFactsMatch(h, chatId, childId, posted);
      assert.equal(facts.usage, null, "never-reported usage stays explicit null");
      assert.equal("costLine" in facts, false, "never-reported posts no cost line");

      tools.mock.sendChildUpdate("child-1", childUsage(7, { amount: 0.3, currency: "USD" }));
      await waitFor(() =>
        (h.registry.get(chatId)!.chat.childNodes().find((n) => n.childId === childId)!.usageRecord().reported
          ? true
          : undefined),
      );
      posted = await presentChildAgain(h, chatId, childId);
      facts = assertFactsMatch(h, chatId, childId, posted);
      assert.deepEqual(facts.usage, { used: 7, size: 200, cost: { amount: 0.3, currency: "USD" } });
      assert.equal(facts.costLine, "Cost: $0.3");

      tools.mock.sendChildUpdate("child-1", childUsage(9));
      await waitFor(() =>
        (h.registry.get(chatId)!.chat.childNodes().find((n) => n.childId === childId)!.usageRecord().reported
          ? true
          : undefined),
      );
      posted = await presentChildAgain(h, chatId, childId);
      facts = assertFactsMatch(h, chatId, childId, posted);
      assert.equal(facts.costLine, "Cost: unknown", "reported without cost is the host-built unknown label");
    } finally {
      h.dispose();
    }
  });

  it("posts exactly buildChildFacts for a retained historical child with the exact banner copy", async () => {
    const restore = deferredLoad();
    const h = loadHostPanel(() => ({ initialize: LOAD_CAPS, loadSession: restore.loadSession }));
    try {
      const { chatId, childId, tools } = await liveChild(h, true);
      const { reconnecting } = await reconnectChat(h, chatId, tools, restore);
      restore.release();
      await reconnecting;
      await waitFor(() =>
        (h.registry.get(chatId)!.chat.state().binding.state === "established" ? true : undefined),
      );

      const posted = await presentChildAgain(h, chatId, childId);
      const facts = assertFactsMatch(h, chatId, childId, posted);
      assert.equal(facts.historical, true);
      assert.equal(facts.historicalBanner, HISTORICAL_BANNER_COPY);
      assert.equal(facts.historicalBanner, "Agent-reported history — may be incomplete");
      assert.equal(facts.staging, undefined, "a settled restoration is not staging");
      assert.equal(posted.unavailable, undefined, "retained items keep the timeline");
    } finally {
      h.dispose();
    }
  });

  it("posts exactly buildChildFacts, unavailable and the banner, for a historical child with no retained content", async () => {
    const restore = deferredLoad();
    const h = loadHostPanel(() => ({ initialize: LOAD_CAPS, loadSession: restore.loadSession }));
    try {
      const { chatId, childId, tools } = await liveChild(h, false);
      const { reconnecting } = await reconnectChat(h, chatId, tools, restore);
      restore.release();
      await reconnecting;
      await waitFor(() =>
        (h.registry.get(chatId)!.chat.state().binding.state === "established" ? true : undefined),
      );

      const posted = await presentChildAgain(h, chatId, childId);
      const facts = assertFactsMatch(h, chatId, childId, posted);
      assert.equal(facts.historical, true);
      assert.equal(facts.historicalBanner, "Agent-reported history — may be incomplete");
      assert.equal(posted.unavailable, true, "no retained items means the unavailable empty state");
    } finally {
      h.dispose();
    }
  });

  it("posts exactly buildChildFacts (staging) for a child shown while its root is restoring", async () => {
    const restore = deferredLoad();
    const h = loadHostPanel(() => ({ initialize: LOAD_CAPS, loadSession: restore.loadSession }));
    try {
      const { chatId, childId, tools } = await liveChild(h, true);
      const { reconnecting } = await reconnectChat(h, chatId, tools, restore);

      const posted = await presentChildAgain(h, chatId, childId);
      const facts = assertFactsMatch(h, chatId, childId, posted);
      assert.equal(facts.staging, true, "the in-flight restore is the staging fact");
      assert.equal(posted.breadcrumb[posted.breadcrumb.length - 1]!.childId, childId);

      restore.release();
      await reconnecting;
    } finally {
      h.dispose();
    }
  });
});
