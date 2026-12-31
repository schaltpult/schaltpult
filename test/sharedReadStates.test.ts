// The shared project read state behind the cross-project feed: the same read
// rules as the per-connection model, one flag per chat or subagent, and a
// change event only when a flag flips — never for every streamed append.

import assert from "node:assert/strict";
import { activeChildRows, projectCardOf, type ProjectGroup } from "../src/agentOverview/projectFeed.js";
import type { CardSummary } from "../src/agentOverview/contract.js";
import type { ProjectFactEvent } from "../src/application/projectFacts.js";
import type { SubagentTreeRow } from "../src/agentOverview/treeProjection.js";
import { createProjectFeedSource } from "../src/server/projectFeed.js";
import { createRootsPresentation } from "../src/server/rootsPresentation.js";
import { createSharedReadStates } from "../src/server/sharedReadStates.js";
import { createFakeProject, createFakeProjects } from "./support/fakeRootChannel.js";
import { createManualClock, manualWakeAfter } from "./support/manualClock.js";
import { createRecordingLog } from "./support/recordingLog.js";

const rootAppend = (chatId: string, rev: number, itemId: string): ProjectFactEvent => ({
  type: "aggregate",
  chatId,
  seam: "emit",
  args: [{ rev, op: { kind: "append", item: { id: itemId } } }] as never,
});

const childAppend = (chatId: string, childId: string, rev: number, itemId: string): ProjectFactEvent => ({
  type: "aggregate",
  chatId,
  seam: "onChildOp",
  args: [{ rootChatId: chatId, childId, rev, op: { kind: "append", item: { id: itemId } } }] as never,
});

function treeRow(childId: string, workStateTag = "running"): SubagentTreeRow {
  return {
    childId, sessionId: `raw-${childId}`, title: childId, errorTag: false, workStateTag, depth: 1,
    ancestorTitles: [], ancestorIds: [], unread: false, needsInput: false, cancelPermitted: true,
  };
}

describe("shared read state", () => {
  it("announces only a flag flip, not every append or ack", () => {
    const shared = createSharedReadStates();
    let changes = 0;
    shared.onChange(() => { changes += 1; });

    shared.noteEvent(rootAppend("chat-1", 1, "i1"));
    assert.equal(shared.unread("chat-1"), true);
    assert.equal(changes, 1);
    for (let rev = 2; rev <= 20; rev += 1) shared.noteEvent(rootAppend("chat-1", rev, `i${rev}`));
    assert.equal(changes, 1, "further appends keep the same flag");

    shared.ack("chat-1", 1);
    assert.equal(shared.unread("chat-1"), true);
    assert.equal(changes, 1, "an ack that leaves newer items unseen changes no flag");
    shared.ack("chat-1", 20);
    assert.equal(shared.unread("chat-1"), false);
    assert.equal(changes, 2);
    shared.ack("chat-1", 20);
    assert.equal(changes, 2);
    shared.dispose();
  });

  it("clears only up to the acked revision and keeps a mark until opened or read with all", () => {
    const shared = createSharedReadStates();
    shared.noteEvent(rootAppend("chat-1", 5, "i5"));
    shared.noteEvent(rootAppend("chat-1", 7, "i7"));
    shared.ack("chat-1", 6);
    assert.equal(shared.unread("chat-1"), true, "the newer append stays unseen");
    shared.ack("chat-1", 7);
    assert.equal(shared.unread("chat-1"), false);

    shared.markUnread("chat-1");
    assert.equal(shared.unread("chat-1"), true);
    shared.ack("chat-1", 9);
    assert.equal(shared.unread("chat-1"), true, "acks do not clear a mark");
    shared.opened("chat-1");
    assert.equal(shared.unread("chat-1"), false);

    shared.noteEvent(rootAppend("chat-2", 1, "a1"));
    shared.noteEvent(childAppend("chat-1", "child-1", 2, "c2"));
    shared.markUnread("chat-3");
    let changes = 0;
    shared.onChange(() => { changes += 1; });
    shared.readAll();
    assert.equal(changes, 1, "read all reports one flag change");
    for (const chatId of ["chat-1", "chat-2", "chat-3"]) assert.equal(shared.unread(chatId), false);
    assert.equal(shared.childUnread("chat-1", "child-1"), false);
    shared.dispose();
  });

  it("tracks child unread per chat and child and forgets chats that left the membership", () => {
    const shared = createSharedReadStates();
    shared.noteEvent(rootAppend("chat-1", 1, "i1"));
    shared.noteEvent(childAppend("chat-1", "child-a", 2, "a2"));
    shared.noteEvent(childAppend("chat-1", "child-b", 2, "b2"));
    shared.noteEvent({ type: "registered", chatId: "chat-1", agentName: "a", cwd: "/w" });
    shared.ackChild("chat-1", "child-a", 2);
    assert.equal(shared.childUnread("chat-1", "child-a"), false);
    assert.equal(shared.childUnread("chat-1", "child-b"), true);
    assert.equal(shared.unread("chat-1"), true, "only the root's own append marks the root");

    shared.noteEvent({ type: "membership", chatIds: ["chat-2"] });
    assert.equal(shared.unread("chat-1"), false);
    assert.equal(shared.childUnread("chat-1", "child-b"), false);
    assert.equal(shared.unread("chat-2"), false);
    shared.dispose();
  });

  it("mirrors the per-tab read operations of a roots presentation", () => {
    const project = createFakeProject("p1", [{ chatId: "chat-1" }]);
    const shared = createSharedReadStates();
    const presentation = createRootsPresentation({ runtime: project.runtime, sharedReadStates: shared });
    shared.noteEvent(rootAppend("chat-1", 5, "i5"));
    assert.equal(shared.unread("chat-1"), true);
    presentation.ack("chat-1", 5);
    assert.equal(shared.unread("chat-1"), false);

    presentation.markUnread("chat-1");
    assert.equal(shared.unread("chat-1"), true);
    presentation.opened("chat-1");
    assert.equal(shared.unread("chat-1"), false);

    shared.noteEvent(rootAppend("chat-1", 6, "i6"));
    shared.noteEvent(childAppend("chat-1", "child-1", 3, "c3"));
    presentation.markAllRead();
    assert.equal(shared.unread("chat-1"), false);
    assert.equal(shared.childUnread("chat-1", "child-1"), false);

    shared.noteEvent(childAppend("chat-1", "child-1", 4, "c4"));
    presentation.ackChild("chat-1", "child-1", 4);
    assert.equal(shared.childUnread("chat-1", "child-1"), false);
    shared.dispose();
  });
});

describe("project feed with unread", () => {
  it("publishes on a flag flip and on a read, not for each streamed chunk", () => {
    const one = createFakeProject("one", [{ chatId: "chat-1", sessionTitle: "First" }]);
    const log = createRecordingLog();
    const clock = createManualClock();
    const source = createProjectFeedSource({
      projects: createFakeProjects(one),
      displayNameFor: () => "Demo",
      log: log.log,
      now: () => clock.now,
      schedule: manualWakeAfter(clock),
    });
    const seen: (readonly ProjectGroup[])[] = [];
    source.subscribe(groups => { seen.push(groups); });
    const card = () => seen.at(-1)![0]!.cards[0]!;
    assert.equal(card().unread, undefined);

    one.emitAppend("chat-1", 1, "i1");
    clock.advance(400);
    assert.equal(card().unread, true);
    const afterFirst = seen.length;
    for (let rev = 2; rev <= 10; rev += 1) one.emitAppend("chat-1", rev, `i${rev}`);
    clock.advance(400);
    assert.equal(seen.length, afterFirst, "further chunks change no flag and publish nothing");

    one.runtime.sharedReadStates().ack("chat-1", 10);
    clock.advance(400);
    assert.equal(card().unread, undefined);
    assert.equal(seen.length, afterFirst + 1);

    one.runtime.sharedReadStates().markUnread("chat-1");
    clock.advance(400);
    assert.equal(card().unread, true);
    one.runtime.sharedReadStates().readAll();
    clock.advance(400);
    assert.equal(card().unread, undefined);

    source.dispose();
  });

  it("carries the flag for active subagents and keeps drafts and scheduled counts out", () => {
    const shared = createSharedReadStates();
    shared.noteEvent(rootAppend("chat-1", 1, "i1"));
    shared.noteEvent(childAppend("chat-1", "child-1", 2, "c2"));
    const children = activeChildRows([treeRow("child-1")], childId => shared.childUnread("chat-1", childId));
    assert.equal(children[0]!.unread, true);
    const card = {
      chatId: "chat-1", title: "First", agentDisplayName: "Demo", primary: "working", unread: true,
      permittedActions: [], draft: true, queued: 0, scheduled: 2,
    } as unknown as Omit<CardSummary, "unread" | "draft"> & { unread?: boolean };
    const out = projectCardOf(card, children) as unknown as Record<string, unknown>;
    assert.equal(out.unread, true);
    assert.equal((out.activeChildren as Array<Record<string, unknown>>)[0]!.unread, true);
    const wire = JSON.stringify(out);
    assert.equal(wire.includes("draft"), false);
    assert.equal(wire.includes("scheduled"), false);
    shared.dispose();
  });
});
