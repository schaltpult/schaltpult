// The feed of the other projects' chats: what a card may show, one source for
// all subscribers, and what a client does with the frames.

import assert from "node:assert/strict";
import { activeChildRows, compareGroups, projectCardOf, type ProjectGroup } from "../src/agentOverview/projectFeed.js";
import type { CardSummary } from "../src/agentOverview/contract.js";
import type { SubagentTreeRow } from "../src/agentOverview/treeProjection.js";
import { createProjectFeed } from "../src/client/projectFeed.js";
import type { ClientSocket } from "../src/client/ports.js";
import { createProjectFeedSource } from "../src/server/projectFeed.js";
import { createFakeProject, createFakeProjects } from "./support/fakeRootChannel.js";
import { createRecordingLog } from "./support/recordingLog.js";
import { createManualClock, manualWakeAfter } from "./support/manualClock.js";

function child(childId: string, workStateTag: string, over: Partial<SubagentTreeRow> = {}): SubagentTreeRow {
  return {
    childId, sessionId: `raw-${childId}`, title: childId, errorTag: false, workStateTag, depth: 1,
    ancestorTitles: [], ancestorIds: [], unread: true, needsInput: workStateTag === "needs-input", cancelPermitted: true, ...over,
  };
}

describe("project feed cards", () => {
  it("lists only subagents that run or wait, and counts only listed ancestors", () => {
    const rows = activeChildRows([
      child("a", "idle"),
      child("b", "running", { ancestorIds: ["a"], depth: 2, stateLabel: "Running" }),
      child("c", "needs-input", { ancestorIds: ["a", "b"], depth: 3 }),
      child("d", "running", { historical: true }),
      child("e", "unknown"),
    ]);
    assert.deepEqual(rows, [
      { childId: "b", title: "b", stateLabel: "Running", needsInput: false, depth: 1 },
      { childId: "c", title: "c", needsInput: true, depth: 2 },
    ]);
  });

  it("orders projects by name without regard to case, then by directory", () => {
    const groups = [["beta", "/1"], ["Alpha", "/2"], ["alpha", "/1"]].map(([name, directory]) => ({ name: name!, directory: directory! }));
    assert.deepEqual(groups.sort(compareGroups).map(group => group.name + group.directory), ["alpha/1", "Alpha/2", "beta/1"]);
  });

  it("keeps the scheduled count out of the cross-project feed", () => {
    const card = {
      chatId: "c", title: "T", agentDisplayName: "A", primary: "ready", permittedActions: [], queued: 0, scheduled: 3,
    } as unknown as Omit<CardSummary, "unread" | "draft">;
    const out = projectCardOf(card, []) as unknown as Record<string, unknown>;
    assert.equal("scheduled" in out, false);
  });
});

describe("project feed source", () => {
  function setup() {
    const one = createFakeProject("one", [{ chatId: "chat-1", sessionTitle: "First", sessionId: "raw-session", pending: true }]);
    const two = createFakeProject("two", [{ chatId: "chat-1", sessionTitle: "Second" }]);
    const empty = createFakeProject("empty", []);
    const log = createRecordingLog();
    const clock = createManualClock();
    const source = createProjectFeedSource({
      projects: createFakeProjects(two, empty, one),
      displayNameFor: () => "Demo",
      log: log.log,
      now: () => clock.now,
      schedule: manualWakeAfter(clock),
    });
    return { one, two, log, source, clock };
  }

  it("keeps equal chat ids of two projects apart and tells nothing private", () => {
    const t = setup();
    const seen: (readonly ProjectGroup[])[] = [];
    t.source.subscribe(groups => { seen.push(groups); });
    assert.deepEqual(seen[0]!.map(group => [group.projectId, group.cards.map(card => `${card.chatId} ${card.title} ${card.primary}`)]), [
      ["one", ["chat-1 First needs-input"]],
      ["two", ["chat-1 Second ready"]],
    ]);
    assert.deepEqual(seen[0]![0]!.cards[0]!.pendingRequests, ["permission"]);
    const wire = JSON.stringify(seen);
    for (const secret of ["raw-session", "unread", "draft", "permittedActions", "req-chat-1"]) assert.equal(wire.includes(secret), false, secret);
    t.source.dispose();
  });

  it("sends a burst as few frames, the last state always, and an equal state never", () => {
    const t = setup();
    const seen: string[] = [];
    t.source.subscribe(groups => { seen.push(groups[0]!.cards[0]!.title); });
    for (let i = 1; i <= 20; i++) {
      t.one.runtime.titles().setTitle("chat-1", `Title ${i}`);
      t.clock.advance(5);
    }
    t.clock.advance(400);
    assert.equal(seen.at(-1), "Title 20");
    assert.equal(seen.length, 3, "initial state, the first change, then one coalesced window");
    const before = seen.length;
    t.one.emitStateChange("chat-1");
    t.clock.advance(400);
    assert.equal(seen.length, before);
    t.source.dispose();
  });

  it("does nothing after the last subscriber left", () => {
    const t = setup();
    let frames = 0;
    const leave = [t.source.subscribe(() => { frames += 1; }), t.source.subscribe(() => { frames += 1; })];
    assert.equal(frames, 2);
    t.one.runtime.titles().setTitle("chat-1", "changed");
    for (const off of leave) off();
    assert.equal(t.clock.pending(), 0, "the last unsubscribe cancels the pending timer");
    t.clock.advance(50);
    assert.equal(frames, 2);
  });

  it("leaves out a project whose facts fail, says so once, and goes on for the others", () => {
    const t = setup();
    const broken = t.two.runtime as { titles: unknown };
    const titles = broken.titles;
    const seen: string[][] = [];
    t.source.subscribe(groups => { seen.push(groups.map(group => group.projectId)); });
    broken.titles = () => { throw new Error("boom"); };
    t.one.runtime.titles().setTitle("chat-1", "a");
    t.clock.advance(300);
    t.one.runtime.titles().setTitle("chat-1", "b");
    t.clock.advance(300);
    broken.titles = titles;
    t.one.runtime.titles().setTitle("chat-1", "c");
    t.clock.advance(300);
    assert.deepEqual(seen, [["one", "two"], ["one"], ["one"], ["one", "two"]]);
    assert.equal(t.log.lines().filter(line => line.includes("boom")).length, 1);
    t.source.dispose();
  });
});

describe("project feed in a client", () => {
  function setup() {
    const sent: string[] = [];
    let changes = 0;
    const feed = createProjectFeed(() => { changes += 1; });
    const socket = { send: (data: string) => { sent.push(data); } } as unknown as ClientSocket;
    const frame = (rev: number, ...names: string[]): void => feed.frames.get("projects/feed")!.handle({ t: "projects/feed", rev, groups: names.map(name => ({ projectId: name, name, directory: "/", cards: [] })) });
    return { sent, feed, socket, frame, changes: () => changes };
  }

  it("subscribes only where the server offers it", () => {
    const t = setup();
    t.feed.connected(t.socket, []);
    assert.deepEqual(t.sent, []);
    t.feed.connected(t.socket, ["project-feed"]);
    assert.deepEqual(t.sent, ['{"command":"projects/feed-subscribe"}']);
  });

  it("ignores an older frame, keeps the last state offline and starts counting anew", () => {
    const t = setup();
    t.feed.connected(t.socket, ["project-feed"]);
    t.frame(5, "a");
    t.frame(4, "b");
    assert.deepEqual(t.feed.state().groups?.map(group => group.name), ["a"]);
    t.feed.disconnected();
    assert.equal(t.feed.state().current, false);
    assert.deepEqual(t.feed.state().groups?.map(group => group.name), ["a"]);
    t.feed.connected(t.socket, ["project-feed"]);
    t.frame(1, "c");
    assert.deepEqual(t.feed.state().groups?.map(group => group.name), ["c"]);
    assert.equal(t.feed.state().current, true);
  });

  it("forgets the groups when an older server took over", () => {
    const t = setup();
    t.feed.connected(t.socket, ["project-feed"]);
    t.frame(1, "a");
    t.feed.disconnected();
    t.feed.connected(t.socket, []);
    assert.equal(t.feed.state().groups, undefined);
  });
});
