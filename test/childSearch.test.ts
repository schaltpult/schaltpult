// 56-05 (SUB-14, AC-05/AC-06): the child-aware Find projection. Root hits keep
// the shipped title/agent/directory matching, attention ranking and order;
// child hits follow and match a row's title, description or any ancestor title.
// Idle-group rows are never hits; a collapsed or grouped row still matches,
// because search runs over the delivered snapshot and never re-opens anything.
import assert from "node:assert/strict";
import type { CardSummary, ChildRowSummary } from "../src/agentOverview/contract.js";
import { matchSummary, searchOverview } from "../src/agentOverview/search.js";

function card(overrides: Partial<CardSummary> & { chatId: string } = { chatId: "root-1" }): CardSummary {
  return {
    title: "Conversation",
    agentDisplayName: "smoke",
    agentKey: "smoke",
    directoryLabel: "project",
    directoryFull: "/work/project",
    primary: "ready",
    unread: false,
    draft: false,
    permittedActions: [],
    ...overrides,
  };
}

function childRow(overrides: Partial<ChildRowSummary> & { childId: string; title: string }): ChildRowSummary {
  return {
    workStateTag: "running",
    errorTag: false,
    unread: false,
    needsInput: false,
    cancelPermitted: false,
    depth: 1,
    ancestorTitles: [],
    ancestorIds: [],
    hidden: false,
    ...overrides,
  };
}

describe("search: searchOverview root hits", () => {
  it("returns no hits for an empty or whitespace query", () => {
    const cards = [card({ chatId: "root-1", children: [childRow({ childId: "k1", title: "Reader" })] })];
    assert.deepEqual(searchOverview(cards, ""), []);
    assert.deepEqual(searchOverview(cards, "   "), []);
  });

  it("returns no hits when nothing matches", () => {
    const cards = [card({ chatId: "root-1", children: [childRow({ childId: "k1", title: "Reader" })] })];
    assert.deepEqual(searchOverview(cards, "zzz"), []);
  });
});

describe("search: searchOverview child hits", () => {
  const nested = childRow({
    childId: "k-reader",
    title: "Reader",
    depth: 2,
    ancestorTitles: ["Researcher"],
    ancestorIds: ["k-researcher"],
    description: "reads the corpus",
  });
  const collapsed = childRow({
    childId: "k-editor",
    title: "Editor",
    depth: 3,
    ancestorTitles: ["Researcher", "Reader"],
    ancestorIds: ["k-researcher", "k-reader"],
    hidden: true,
  });
  const grouped = childRow({
    childId: "k-scribe",
    title: "Scribe",
    hidden: true,
    idleGroupId: "ig:k-researcher",
  });
  const groupRow = childRow({
    childId: "ig:k-researcher",
    title: "Inactive subagents (2)",
    workStateTag: "idle",
    idleGroupId: "ig:k-researcher",
    idleGroup: { groupId: "ig:k-researcher", label: "Inactive subagents (2)", count: 2 },
  });
  const cards = [card({ chatId: "root-1", title: "Deploy notes", children: [nested, collapsed, groupRow, grouped] })];

  function childHits(query: string): { childId: string; chatId: string; ancestryLabel: string }[] {
    return searchOverview(cards, query)
      .filter(hit => hit.kind === "child")
      .map(hit => ({ childId: hit.row.childId, chatId: hit.card.chatId, ancestryLabel: hit.ancestryLabel }));
  }

  it("matches a child title, description or ancestor title case-insensitively", () => {
    // Title (hidden rows still match), description, and ancestor titles —
    // Editor matches through Reader, its ancestor.
    assert.deepEqual(childHits("editor").map(hit => hit.childId), ["k-editor"]);
    assert.deepEqual(childHits("CORPUS").map(hit => hit.childId), ["k-reader"]);
    assert.deepEqual(childHits("researcher").map(hit => hit.childId), ["k-reader", "k-editor"]);
  });

  it("carries the owning card, the row and the host ancestor path", () => {
    const [hit] = childHits("editor");
    assert.deepEqual(hit, { childId: "k-editor", chatId: "root-1", ancestryLabel: "Researcher › Reader › Editor" });
  });

  it("matches a collapsed or grouped child and never an idle-group row", () => {
    // Editor is hidden behind a collapse, Scribe inside a collapsed group.
    assert.deepEqual(childHits("editor").map(hit => hit.childId), ["k-editor"]);
    assert.deepEqual(childHits("scribe").map(hit => hit.childId), ["k-scribe"]);
    // The group label is host copy, not a child: it is never a hit.
    assert.deepEqual(childHits("inactive").length, 0);
    assert.deepEqual(childHits("subagents").length, 0);
  });

  it("lists child hits after every root hit", () => {
    const mixed = [card({ chatId: "root-2", title: "Reader rotation", children: [nested] })];
    assert.deepEqual(searchOverview(mixed, "reader").map(hit => hit.kind), ["root", "child"]);
  });

  it("counts child hits in the same match total", () => {
    const mixed = [card({ chatId: "root-2", title: "Reader rotation", children: [nested] })];
    assert.equal(matchSummary(searchOverview(mixed, "reader").length), "2 conversations match");
  });
});
