// Extracted from ./liveChildTranscript.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 31-02 (POST-01): the child strip renderer suite — activation builds the
// strip and footer through one shared mapping, a `child-facts` patch mutates
// strip/footer nodes in place, and the timeline is never touched.
//
// Shared fake-DOM harness only (AGENTS.md): the compiled webview bundle runs
// against test/support/fakeDom.ts. Wave-0 base for 31-03, which adds the
// timeline-identity, scoping and forbidden-chrome rows — keep `bootChild` as
// the one bootstrap helper.

import assert from "node:assert/strict";
import { renderer } from "../support/fakeDom.js";

type Facts = Record<string, unknown>;

const baseView = (over: Facts = {}): Facts => ({
  t: "view",
  view: "show-child",
  chatId: "root-1",
  childId: "c1",
  cwd: "/ws",
  designation: "Subagent · Researcher",
  breadcrumb: [{ label: "Root", chatId: "root-1" }],
  pinnedNotice: "This subagent's work is assigned by Root.",
  cancelPermitted: true,
  cancelPending: false,
  historical: false,
  usage: { used: 7, size: 9, cost: { amount: 0.3, currency: "USD" } },
  usageHistorical: false,
  costLine: "Cost: $0.3",
  dirs: { cwd: "/ws", additionalDirectories: ["/extra"] },
  draft: null,
  ...over,
});

const baseFacts = (over: Facts = {}): Facts => {
  const view = baseView(over);
  const { t: _t, view: _v, chatId, childId, cwd: _cwd, draft: _draft, ...facts } = view;
  return { t: "child-facts", chatId, childId, ...facts };
};

/** Activation: the show-child view plus its snapshot, through the shared
 * renderer harness. Returns the renderer for message dispatch. */
const bootChild = (over: Facts = {}) => {
  const r = renderer(false);
  r.receive(baseView(over));
  r.receive({
    t: "snapshot",
    chatId: "root-1",
    childId: "c1",
    rev: 1,
    items: [{ type: "agent", id: "i1", text: "hello" }],
  });
  return r;
};

const byId = (r: ReturnType<typeof renderer>, id: string) => r.document.getElementById(id);

describe("child strip renderer (31-02, POST-01)", () => {

  it("a child-facts patch never touches [data-role='timeline'] or its row nodes", () => {
    const r = bootChild();
    const timeline = byId(r, "timeline");
    const rows = [...r.rows()];
    assert.ok(timeline);
    assert.ok(rows.length > 0, "the activation snapshot rendered a row");
    r.receive(baseFacts({
      designation: "Subagent · Other",
      pinnedNotice: "Assigned elsewhere.",
      usage: { used: 1, size: 2 },
      costLine: "Cost: unknown",
      dirs: {},
    }));
    r.receive(baseFacts({ cancelPermitted: false }));
    assert.equal(byId(r, "timeline"), timeline, "[data-role='timeline'] element identity is untouched");
    assert.deepEqual(r.rows(), rows, "row nodes are untouched");
  });

  it("a facts message updates strip text and title in place while [data-role='timeline'] and every row node stay identical", () => {
    const r = bootChild();
    const timeline = byId(r, "timeline");
    const rows = [...r.rows()];
    assert.ok(timeline && rows.length > 0);

    r.receive(baseFacts({
      designation: "Subagent · Builder",
      pinnedNotice: "Assigned by Main.",
      usage: { used: 8, size: 9, cost: { amount: 0.4, currency: "USD" } },
      costLine: "Cost: $0.4",
      dirs: { cwd: "/other", additionalDirectories: ["/a", "/b"] },
    }));

    assert.equal(byId(r, "child-designation")!.textContent, "Subagent · Builder");
    assert.equal(byId(r, "child-designation")!.title, "Subagent · Builder");
    assert.equal(byId(r, "child-notice")!.textContent, "Assigned by Main.");
    assert.equal(byId(r, "child-notice")!.title, "Assigned by Main.");
    assert.match(byId(r, "child-usage")!.textContent ?? "", /^Context: 8\/9/);
    assert.match(byId(r, "child-usage")!.title, /^Context: 8\/9/);
    assert.equal(byId(r, "child-cost")!.textContent, "Cost: $0.4");
    assert.equal(byId(r, "child-dirs")!.textContent, "/other (+2 directories)");
    assert.equal(byId(r, "timeline"), timeline, "a facts patch never replaces [data-role='timeline']");
    assert.deepEqual(r.rows(), rows, "a facts patch never touches a row node");
  });
});
