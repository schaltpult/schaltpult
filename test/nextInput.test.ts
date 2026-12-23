// "Next needing input" over several projects, and what the strip lists of them.

import assert from "node:assert/strict";
import { buildAgentGroups } from "../src/agentOverview/agentGroups.js";
import type { CardPrimaryState, CardSummary } from "../src/agentOverview/contract.js";
import { projectOtherPending } from "../src/agentOverview/pendingStrip.js";
import type { ProjectGroup } from "../src/agentOverview/projectFeed.js";
import { createInputRound, waitingEntries, type WaitingEntry } from "../src/client/nextInput.js";
import { createMemoryStore } from "../src/tui/nodePorts.js";
import { statusCards, programStatus } from "../src/tui/programStatus.js";

const PROJECTS = ["a", "b", "c"];
const waits = { childId: "kid", title: "Kid", needsInput: true, depth: 1 };

/** Three projects; `states` by "project/chat". The open one has its own cards. */
function modelOf(open: string, states: Record<string, CardPrimaryState>, kids: readonly string[] = []) {
  const cards = (projectId: string) => Object.entries(states).filter(([key]) => key.startsWith(`${projectId}/`)).map(([key, primary]) => ({
    chatId: key.slice(2), title: key, agentDisplayName: "Echo", primary,
    ...(kids.includes(key) ? { activeChildren: [waits], children: [waits] } : {}),
  }));
  const feed: ProjectGroup[] = PROJECTS.map(projectId => ({ projectId, name: projectId, directory: `/${projectId}`, cards: cards(projectId) })).filter(group => group.cards.length > 0);
  return buildAgentGroups({
    open: { projectId: open, name: open, directory: `/${open}`, cards: cards(open) as unknown as CardSummary[] },
    feed, current: true, collapsed: new Set(), subagents: "waiting",
  });
}
const name = (entry: WaitingEntry | undefined): string | undefined => entry && [entry.projectId, entry.chatId, entry.childId].filter(Boolean).join("/");

describe("next needing input over projects", () => {
  const all = { "a/1": "needs-input", "a/2": "ready", "b/1": "needs-input", "b/2": "sign-in-required", "c/1": "ready" } as const;
  const kids = ["c/1"];

  it("visits every waiting chat and subagent once before it repeats, across switches", () => {
    const storage = createMemoryStore();
    let displayed: WaitingEntry = { projectId: "b", chatId: "1" };
    const seen: (string | undefined)[] = [];
    for (let step = 0; step < 8; step++) {
      // A new round object each time: the page was loaded again.
      const next = createInputRound(storage).next(waitingEntries(modelOf(displayed.projectId, all, kids)), displayed);
      seen.push(name(next));
      displayed = next!;
    }
    const everything = ["a/1", "b/1", "b/2", "c/1/kid"];
    assert.deepEqual([...seen.slice(0, 3), "b/1"].sort(), everything);
    assert.equal(new Set(seen.slice(3, 6)).size, 3);
    assert.ok(seen.every((entry, index) => entry !== seen[index - 1]), seen.join(" "));
    assert.deepEqual([...new Set(seen)].sort(), everything);
  });

  it("offers a chat again that was answered and waits anew", () => {
    const round = createInputRound(createMemoryStore());
    const at = (states: Record<string, CardPrimaryState>, displayed?: WaitingEntry) => name(round.next(waitingEntries(modelOf("a", states)), displayed));
    assert.equal(at({ "b/1": "needs-input", "b/2": "needs-input", "b/3": "needs-input" }), "b/1");
    assert.equal(at({ "b/2": "needs-input", "b/3": "needs-input" }), "b/2");
    assert.equal(at({ "b/1": "needs-input", "b/2": "needs-input" }, { projectId: "b", chatId: "2" }), "b/1");
  });

  it("finds nothing when only the displayed chat waits, and survives a broken store", () => {
    const entry = { projectId: "a", chatId: "1" };
    const storage = createMemoryStore();
    storage.setItem("schaltpult.inputRound", "{nonsense");
    assert.equal(createInputRound(storage).next([entry], entry), undefined);
    assert.equal(createInputRound(storage).next([], undefined), undefined);
  });

  it("lists the requests of other projects with their project", () => {
    const rows = projectOtherPending([{ projectId: "b", name: "Beta", directory: "/b", cards: [
      { chatId: "1", title: "One", agentDisplayName: "Echo", primary: "needs-input", pendingRequests: ["permission", "elicitation-form"], activeChildren: [waits, { ...waits, childId: "busy", needsInput: false }] },
      { chatId: "2", title: "Two", agentDisplayName: "Echo", primary: "ready" },
    ] }]);
    assert.deepEqual(rows.map(row => [row.project?.name, row.title, row.childId, row.kind, row.summary]), [
      ["Beta", "One", undefined, "mixed", "2 requests"], ["Beta", "Kid", "kid", "subagent", "Subagent request"],
    ]);
  });

  it("tells the terminal the most urgent state of any project", () => {
    assert.equal(programStatus(statusCards(modelOf("a", { "a/1": "ready", "b/1": "working" }))).state, "working");
    assert.equal(programStatus(statusCards(modelOf("a", { "a/1": "working", "c/1": "ready" }, ["c/1"]))).state, "blocked");
    assert.equal(programStatus(statusCards(modelOf("a", { "a/1": "ready", "b/1": "ready" }))).state, "idle");
  });
});
