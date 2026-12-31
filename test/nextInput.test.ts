// "Next needing input" over several projects, and what the strip lists of them.

import assert from "node:assert/strict";
import { buildAgentGroups } from "../src/agentOverview/agentGroups.js";
import type { CardPrimaryState, CardSummary } from "../src/agentOverview/contract.js";
import { projectOtherPending } from "../src/agentOverview/pendingStrip.js";
import type { ProjectGroup } from "../src/agentOverview/projectFeed.js";
import { createInputRound, waitingEntries, type WaitingEntry } from "../src/client/nextInput.js";
import { createMemoryStore } from "../src/tui/nodePorts.js";
import type { WatchedChat } from "../src/presentation/chatEvents.js";
import { createFinishedTurns, statusCards, programStatus, type StatusView } from "../src/tui/programStatus.js";
import { card } from "./support/overviewFixtures.js";

const PROJECTS = ["a", "b", "c"];
const waits = { childId: "kid", title: "Kid", needsInput: true, asks: true as const, depth: 1 };

/** Three projects; `states` by "project/chat". The open one has its own cards. */
function modelOf(open: string, states: Record<string, CardPrimaryState>, kids: readonly string[] = []) {
  const cards = (projectId: string) => Object.entries(states).filter(([key]) => key.startsWith(`${projectId}/`)).map(([key, primary]) => {
    const { unread: _unread, draft: _draft, ...feedCard } = card({ chatId: key.slice(2), title: key, agentDisplayName: "Echo", primary });
    return {
      ...feedCard,
      ...(kids.includes(key) ? { activeChildren: [waits], children: [waits] } : {}),
    };
  });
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

  it("tells the terminal of finished turns until the user is back", () => {
    const turns = createFinishedTurns();
    const chats = (primary: string) => [{ projectId: "p", projectName: "P", card: { chatId: "1", title: "One", primary } }] as unknown as WatchedChat[];
    const finished = [{ projectId: "p", projectName: "P", chatId: "1", title: "One", kind: "finished" as const }];
    turns.note(finished, chats("ready"));
    assert.equal(programStatus([], turns.count()).state, "done");
    assert.equal(programStatus([{ asks: false, signIn: false, working: true }], turns.count()).state, "working");
    turns.note([], chats("working"));
    turns.note([], chats("ready"));
    assert.deepEqual(turns.count(), { finished: 0, failed: 0 }, "a turn that the user stopped after it is no news");
    turns.note(finished, chats("ready"));
    turns.seen();
    assert.equal(programStatus([], turns.count()).state, "idle");
    turns.note(finished.map(event => ({ ...event, kind: "failed" as const })), chats("crashed"));
    assert.equal(programStatus([], turns.count()).state, "error");
    turns.note([], chats("ready"));
    assert.equal(programStatus([], turns.count()).state, "idle", "it was started again");
  });

  it("does not tell the terminal of a wait that nothing asks for, or that the user looks at", () => {
    const state = (card: Record<string, unknown>, view?: StatusView) => {
      const cards = [{ chatId: "1", title: "One", agentDisplayName: "Echo", primary: "needs-input", ...card }] as unknown as CardSummary[];
      const model = buildAgentGroups({ open: { projectId: "a", name: "a", directory: "/a", cards }, feed: [], current: true, collapsed: new Set(), subagents: "waiting" });
      return programStatus(statusCards(model, view)).state;
    };
    const asks = { pendingRequests: ["permission"] };
    const seen = { chatId: "1", watched: true, answered: false };
    assert.equal(state(asks), "blocked");
    assert.equal(state({}), "working", "a turn that waits without a request");
    assert.equal(state(asks, seen), "idle");
    assert.equal(state(asks, { ...seen, watched: false }), "blocked");
    assert.equal(state(asks, { ...seen, watched: false, answered: true }), "working", "answered, not confirmed yet");
    assert.equal(state(asks, { ...seen, chatId: "2" }), "blocked");
    assert.equal(state({ primary: "sign-in-required" }, { ...seen, watched: false, answered: true }), "blocked");
    assert.equal(state({ primary: "sign-in-required" }, seen), "idle");
    const kid = { primary: "working", children: [waits] };
    assert.equal(state(kid), "blocked");
    assert.equal(state({ ...kid, children: [{ ...waits, asks: undefined }] }), "working", "a subagent that waits without a request");
    assert.equal(state({ ...kid, children: [{ ...waits, historical: true }] }), "working");
    assert.equal(state(kid, { ...seen, childId: "kid" }), "working");
    assert.equal(state(kid, { ...seen, childId: "other" }), "blocked");
  });
});
