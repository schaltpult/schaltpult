// 56-02 (SUB-04): the pure restricted-child fact builder — designation,
// breadcrumb, pinned notice, usage/cost, dirs, historical banner, staging and
// the unavailable empty state.
import assert from "node:assert/strict";
import { HISTORICAL_BANNER_COPY, buildChildFacts } from "../src/host/childFactsView.js";
import type { SubagentTreeRow } from "../src/agentOverview/treeProjection.js";

const reader: SubagentTreeRow = {
  childId: "k-reader",
  sessionId: "s-reader",
  title: "Reader",
  workStateTag: "running",
  errorTag: false,
  depth: 2,
  ancestorTitles: ["Researcher"],
  ancestorIds: ["k-researcher"],
  unread: false,
  needsInput: false,
  cancelPermitted: true,
  stateLabel: "Running",
};

function node(overrides: Record<string, unknown> = {}): Parameters<typeof buildChildFacts>[0]["node"] {
  return {
    usageRecord: () => ({ reported: false }),
    effectiveDirs: () => ({}),
    snapshot: () => ({ historical: false, items: [{ type: "message" }] }),
    cancelPending: () => false,
    ...overrides,
  } as Parameters<typeof buildChildFacts>[0]["node"];
}

function build(overrides: Partial<Parameters<typeof buildChildFacts>[0]> = {}) {
  return buildChildFacts({
    rootChatId: "chat-1",
    rootTitle: "Root conversation",
    row: reader,
    node: node(),
    bindingState: "established",
    ...overrides,
  });
}

describe("child facts: identity and breadcrumb", () => {
  it("builds designation, a three-crumb breadcrumb ending on the child and the parent notice", () => {
    const { facts } = build();
    assert.equal(facts.designation, "Subagent · Reader");
    assert.deepEqual(facts.breadcrumb.map(c => c.label), ["Root conversation", "Researcher", "Reader"]);
    assert.deepEqual(facts.breadcrumb.map(c => c.childId), [undefined, "k-researcher", "k-reader"]);
    assert.ok(facts.breadcrumb.every(c => c.chatId === "chat-1"));
    assert.equal(facts.pinnedNotice, "This subagent's work is assigned by Researcher.");
  });

  it("names the root when the child is a direct child", () => {
    const { facts } = build({ row: { ...reader, depth: 1, ancestorTitles: [], ancestorIds: [] } });
    assert.deepEqual(facts.breadcrumb.map(c => c.label), ["Root conversation", "Reader"]);
    assert.equal(facts.pinnedNotice, "This subagent's work is assigned by Root conversation.");
  });
});

describe("child facts: usage, dirs and cost", () => {
  it("keeps an unreported usage unknown and omits the cost line", () => {
    const { facts } = build();
    assert.equal(facts.usage, null);
    assert.equal(facts.usageHistorical, false);
    assert.equal("costLine" in facts, false);
  });

  it("posts a cost line only for a reported record", () => {
    const usage = { size: 10, used: 5, cost: { amount: 0.5, currency: "USD" } };
    const { facts } = build({ node: node({ usageRecord: () => ({ reported: true, usage, historical: false }) }) });
    assert.deepEqual(facts.usage, usage);
    assert.equal(typeof facts.costLine, "string");
    assert.match(facts.costLine!, /0\.5/);
  });

  it("omits absent directory members", () => {
    const { facts } = build({ node: node({ effectiveDirs: () => ({ cwd: "/work" }) }) });
    assert.deepEqual(facts.dirs, { cwd: "/work" });
  });
});

describe("child facts: historical and staging states", () => {
  it("adds the exact historical banner and its unavailable empty state only for empty history", () => {
    const withItems = build({ node: node({ snapshot: () => ({ historical: true, items: [{ type: "message" }] }) }) });
    assert.equal(withItems.facts.historical, true);
    assert.equal(withItems.facts.historicalBanner, HISTORICAL_BANNER_COPY);
    assert.equal(withItems.unavailable, false);
    const empty = build({ node: node({ snapshot: () => ({ historical: true, items: [] }) }) });
    assert.equal(empty.unavailable, true);
  });

  it("stages only for restoration-required or opening-existing bindings", () => {
    assert.equal(build().facts.staging, undefined);
    assert.equal(build({ bindingState: "restoration-required" }).facts.staging, true);
    assert.equal(build({ bindingState: "opening-existing" }).facts.staging, true);
  });

  it("carries the node's pending-cancel flag verbatim", () => {
    assert.equal(build({ node: node({ cancelPending: () => true }) }).facts.cancelPending, true);
  });
});
