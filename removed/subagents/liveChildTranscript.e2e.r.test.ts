// Extracted from ./liveChildTranscript.e2e.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R

// 31-01 (POST-01): the child live-update tracer — one streamed chunk must
// become exactly one host op, and that op must append one row to the existing
// child \[data-role='timeline'\] without re-shelling it.
//
// 31-02 (POST-01): the child strip is split off the timeline path — a live
// child change posts a diffed `child-facts` message, timeline-only frames post
// nothing, and only explicit bulk transitions (activation, restore rollback,
// staging commit, unavailable enter/exit) re-post view + snapshot.

import assert from "node:assert/strict";
import { type SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import {
  loadHostPanel,
  startChat,
  waitFor as waitForHost,
  flushTwice,
  type HostHarness,
} from "../support/panelHostHarness.js";
import { DEFAULT_INITIALIZE_RESPONSE } from "../mocks/agent.js";

const chunk = (t: string): SessionUpdate =>
  ({ sessionUpdate: "agent_message_chunk", messageId: "cm-1", content: { type: "text", text: t } });

const childUsage = (
  used: number,
  cost?: { amount: number; currency: string },
): SessionUpdate =>
  ({ sessionUpdate: "usage_update", used, size: 200, ...(cost !== undefined ? { cost } : {}) }) as SessionUpdate;

type Post = Record<string, unknown>;

const isChildView = (p: Post): boolean => p.t === "view" && p.view === "show-child";
const isChildSnapshot = (p: Post): boolean => p.t === "snapshot" && p.childId !== undefined;
const isChildFacts = (p: Post): boolean => p.t === "child-facts";
const count = (posts: Post[], pred: (p: Post) => boolean): number => posts.filter(pred).length;

/** Exceed the 10 ms child-change debounce, then drain microtasks. */
const settleChildChange = async (): Promise<void> => {
  await new Promise((r) => setTimeout(r, 40));
  await flushTwice();
};

/** Start a chat with one announced + displayed child. */
const openDisplayedChild = async (h: HostHarness) => {
  const chatId = await startChat(h);
  const tools = h.toolsFor(chatId);
  await h.receive({ command: "chat/send", chatId, text: "root turn" });
  await waitForHost(() => tools.mock.received.prompt.length === 1);
  tools.mock.announceSubagent("s1", "child-1", {
    title: "Researcher",
    state: { state: "running" },
    capabilities: { cancel: {} },
  });
  const childId = await waitForHost(() => h.panel.overview.childIdsByChat()[chatId]?.[0]);
  h.panel.overview.activateChild(chatId, childId);
  await flushTwice();
  return { chatId, tools, childId };
};

const LOAD_CAPS = {
  ...DEFAULT_INITIALIZE_RESPONSE,
  agentCapabilities: { loadSession: true },
};
const RESUME_CAPS = {
  ...DEFAULT_INITIALIZE_RESPONSE,
  agentCapabilities: { sessionCapabilities: { resume: {} } },
};

describe("child facts differencing (31-02, POST-01)", () => {

  it("cancel, usage and timeline changes each patch without ever posting a view or snapshot", async () => {
    const h = loadHostPanel();
    try {
      const { chatId, tools, childId } = await openDisplayedChild(h);
      const baseline = h.posts.length;
      // Cancel flips cancelPending — a strip fact.
      await h.receive({ command: "child/cancel-work", chatId, childId });
      const cancelFacts = await waitForHost(() =>
        h.posts.slice(baseline).find((p) => isChildFacts(p) && p.cancelPending === true) as Post | undefined,
      );
      assert.equal(cancelFacts.cancelPending, true);
      // Usage is another strip fact.
      const usageStart = h.posts.length;
      tools.mock.sendChildUpdate("child-1", childUsage(5));
      await waitForHost(() =>
        h.posts.slice(usageStart).find((p) => isChildFacts(p) && p.usage !== null) as Post | undefined,
      );
      // A plain chunk only changes the timeline.
      const chunkStart = h.posts.length;
      tools.mock.sendChildUpdate("child-1", chunk("plain chunk"));
      await waitForHost(() => h.posts.slice(chunkStart).some((p) => p.t === "op" && p.childId === childId));
      await settleChildChange();
      assert.equal(count(h.posts.slice(baseline), isChildView), 0, "no strip change re-presents the view");
      assert.equal(count(h.posts.slice(baseline), isChildSnapshot), 0, "no strip change re-posts the snapshot");
    } finally {
      h.dispose();
    }
  });
});
