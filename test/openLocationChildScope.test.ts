// 21-04 (INSP-02) regression — the debug session open-location-not-stored:
// the child-view tool row emits tool/open-location with bounded ids the
// validator accepts against the displayed CHILD's snapshot items, but the
// dispatch used to extract the location from the ROOT snapshot only
// (child tool_call items never enter the root reducer), so every child-row
// "Open file" click failed with "Couldn't open (unknown): location is not
// stored". Extraction must read the same displayed scope validation gated.

import assert from "node:assert/strict";
import { disposeHost, loadHostPanel, startChat, flushTwice, waitForValue } from "./support/panelHostHarness.js";

type ScopeHarness = {
  h: Awaited<ReturnType<typeof loadHostPanel>>;
  opens: string[];
  chatId: string;
};

describe("tool/open-location child-view scope (debug: open-location-not-stored)", function () {
  this.timeout(20000);

  /** A fresh host + chat + open-location recorder per test; disposes on setup failure. */
  async function startScopeHarness(): Promise<ScopeHarness> {
    const opens: string[] = [];
    const h = await loadHostPanel(
      () => ({ prompt: async () => ({ stopReason: "end_turn" }) }),
      undefined,
      { openLocation: async (path: string) => { opens.push(path); }, manualTeardown: true },
    );
    try {
      const chatId = await startChat(h);
      return { h, opens, chatId };
    } catch (error) {
      await disposeHost(h);
      throw error;
    }
  }

  it("a child-view tool-row open resolves the location from the displayed child's snapshot", async () => {
    const { h, opens, chatId } = await startScopeHarness();
    try {
    await h.receive({ command: "chat/send", chatId, text: "go" });
    const tools = h.toolsFor(chatId);
    tools.mock.announceSubagent("s1", "child-s1", { title: "Researcher" });
    const childId = await waitForValue(() => h.panel.overview.childIdsByChat()[chatId]?.[0]);
    tools.deliver({
      sessionId: "child-s1",
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "call_kid_1",
        title: "edit",
        kind: "edit",
        locations: [
          { path: "/ws/a.txt", line: 3 },
          { path: "/ws/b.txt", line: 7 },
        ],
      },
    });
    await flushTwice();
    // Enter the child view through the same coordinator seam the overview
    // card routes through (the validator's show-child scope).
    h.panel.overview.activateChild(chatId, childId);
    await flushTwice();
    assert.ok(
      [...h.posts].reverse().some((p) => p.t === "view" && (p as { view?: string }).view === "show-child"),
      "child view must be presented",
    );

    // Exactly the bounded-ids intent a child tool row emits (toolRow.ts).
    const before = h.posts.length;
    await h.receive({
      command: "tool/open-location",
      chatId,
      toolCallId: "call_kid_1",
      locationIndex: 1,
    });
    await flushTwice();
    const failure = h.posts.slice(before).find((p) => p.t === "open-location-result");
    assert.equal(failure, undefined, "child-view open must not fail with 'location is not stored'");
    assert.deepEqual(opens, ["/ws/b.txt"], "the child item's second location opened");
    } finally {
      await disposeHost(h);
    }
  });

  it("the root view keeps opening root-snapshot locations, and a child-only toolCallId is not found there", async () => {
    const { h, opens, chatId } = await startScopeHarness();
    try {
    // Bring the root agent session up so its tool_call updates have a target.
    await h.receive({ command: "chat/send", chatId, text: "go" });
    await flushTwice();
    // Navigate back to the root view (childless child/select).
    await h.receive({ command: "child/select", chatId });
    await flushTwice();
    const tools = h.toolsFor(chatId);
    tools.deliver({
      sessionId: "s1",
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "call_root_1",
        title: "edit",
        kind: "edit",
        locations: [{ path: "/ws/root.txt", line: 1 }],
      },
    });
    await flushTwice();
    await h.receive({
      command: "tool/open-location",
      chatId,
      toolCallId: "call_root_1",
      locationIndex: 0,
    });
    await flushTwice();
    assert.ok(opens.includes("/ws/root.txt"), "root path opened the file");

    // Out-of-scope guard: from the ROOT view, the child item is unreachable —
    // the validator (same root projection) rejects before any open attempt.
    const opensBefore = opens.length;
    await h.receive({
      command: "tool/open-location",
      chatId,
      toolCallId: "call_kid_1",
      locationIndex: 0,
    });
    await flushTwice();
    assert.equal(opens.length, opensBefore, "root view never opens a child item");
    } finally {
      await disposeHost(h);
    }
  });
});
