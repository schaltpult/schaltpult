// The Running agents pane over several projects, as both clients draw it.

import assert from "node:assert/strict";
import { join } from "node:path";
import { openViewSettings } from "../src/tui/viewSettings.js";
import { buildAgentGroups, otherCounts, parseOtherSubagents, type AgentGroupsInput } from "../src/agentOverview/agentGroups.js";
import type { CardPrimaryState, CardSummary } from "../src/agentOverview/contract.js";
import type { ProjectCard, ProjectGroup } from "../src/agentOverview/projectFeed.js";
import { searchOtherProjects } from "../src/agentOverview/search.js";
import { withTempDir } from "./support/tempDir.js";

const card = (chatId: string, primary: CardPrimaryState = "ready", over: Partial<ProjectCard> = {}): ProjectCard => ({ chatId, title: chatId, agentDisplayName: "Echo", primary, ...over });
const group = (projectId: string, name: string, directory: string, ...cards: ProjectCard[]): ProjectGroup => ({ projectId, name, directory, cards });
const own = (primary: CardPrimaryState): CardSummary => ({ chatId: "chat-1", primary } as CardSummary);
const build = (input: Partial<AgentGroupsInput>) => buildAgentGroups({ feed: undefined, current: true, collapsed: new Set(), subagents: "waiting", ...input });
const open = { projectId: "p-m", name: "middle", directory: "/w/middle", cards: [own("working")] };

describe("agent groups", () => {
  it("shows the open project alone without a header, even when it was collapsed", () => {
    for (const feed of [undefined, [], [group("p-m", "middle", "/w/middle", card("chat-1"))]]) {
      const model = build({ open, feed, collapsed: new Set(["p-m"]) });
      assert.equal(model.showHeaders, false);
      assert.deepEqual(model.groups.map(one => [one.projectId, one.open, one.collapsed]), [["p-m", true, false]]);
    }
  });

  it("sorts by name, marks the open project and takes its chats from its own overview", () => {
    const model = build({ open, feed: [group("p-z", "Zulu", "/w/z", card("chat-1")), group("p-m", "middle", "/w/middle", card("old")), group("p-a", "alpha", "/w/a", card("chat-1"))] });
    assert.deepEqual(model.groups.map(one => [one.name, one.open]), [["alpha", false], ["middle", true], ["Zulu", false]]);
    assert.deepEqual(model.groups.flatMap(one => one.open ? one.cards : []), open.cards);
  });

  it("shows all groups while no project is open", () => {
    const model = build({ feed: [group("p-a", "alpha", "/w/a", card("chat-1"))] });
    assert.equal(model.showHeaders, true);
    assert.equal(model.groups.length, 1);
  });

  it("tells projects of the same name apart by their path", () => {
    const model = build({ feed: [group("1", "app", "/work/app", card("a")), group("2", "App", "/home/app", card("b")), group("3", "other", "/x/other", card("c"))] });
    assert.deepEqual(model.groups.map(one => one.directoryHint), ["home/app", "work/app", undefined]);
  });

  it("names the most urgent state", () => {
    const state = (...cards: ProjectCard[]) => build({ feed: [group("1", "a", "/a", ...cards)] }).groups[0]!.summary;
    assert.equal(state(card("a"), card("b", "working"), card("c", "crashed"), card("d", "sign-in-required")).state, "sign-in-required");
    assert.equal(state(card("a"), card("b", "working"), card("c", "crashed")).state, "crashed");
    assert.equal(state(card("a"), card("b", "working")).state, "working");
    const waits = { childId: "c", title: "c", needsInput: true, depth: 1 };
    assert.deepEqual(state(card("a", "crashed", { activeChildren: [waits] })), { chats: 1, waiting: 1, state: "needs-input" });
  });

  it("counts subagents or lists them, as the user chose", () => {
    const activeChildren = [{ childId: "a", title: "a", needsInput: false, depth: 1 }, { childId: "b", title: "b", needsInput: true, depth: 2 }];
    const feed = [group("1", "x", "/x", card("chat-1", "working", { activeChildren }))];
    const rows = (subagents: "waiting" | "all") => build({ feed, subagents }).groups.flatMap(one => one.open ? [] : one.rows);
    assert.deepEqual(rows("waiting").map(row => [row.children.map(child => `${child.childId}${child.depth}`), row.hiddenChildren]), [[["b1"], 1]]);
    assert.deepEqual(rows("all").map(row => [row.children.map(child => `${child.childId}${child.depth}`), row.hiddenChildren]), [[["a1", "b2"], 0]]);
    assert.deepEqual([parseOtherSubagents("all"), parseOtherSubagents("later"), parseOtherSubagents(null)], ["all", "waiting", "waiting"]);
    assert.deepEqual(otherCounts(build({ feed })), { open: 1, working: 1, needsInput: 1, errors: 0, subagents: 2 });
  });

  it("keeps the choice about subagents in the terminal client's settings file", async () => {
    await withTempDir("acp-groups-view-", async (dir) => {
      const path = join(dir, "view.json");
      const store = await openViewSettings(path);
      store.set({ otherSubagents: "all" });
      await store.saved();
      assert.equal((await openViewSettings(path)).current().otherSubagents, "all");
    });
  });

  it("counts who waits elsewhere apart from the open project", () => {
    const model = build({ open: { ...open, cards: [own("needs-input")] }, feed: [group("p-a", "alpha", "/w/a", card("chat-1", "needs-input"), card("chat-2"))] });
    assert.deepEqual([model.waiting, model.waitingElsewhere], [2, 1]);
  });

  it("finds chats by title, agent or project, and subagents by title", () => {
    const child = { childId: "c", title: "Test runner", needsInput: false, depth: 1 };
    const feed = [group("1", "website", "/w", card("Release notes", "ready", { activeChildren: [child] }), card("Docs", "needs-input"))];
    const find = (query: string) => searchOtherProjects(feed, query).map(hit => hit.child?.title ?? hit.card.title);
    assert.deepEqual(find("WEBSITE"), ["Docs", "Release notes"]);
    assert.deepEqual(find("runner"), ["Test runner"]);
    assert.deepEqual(find(" "), []);
  });
});
