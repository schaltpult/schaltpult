import * as assert from "assert";
import { createConnectionAccess } from "../src/server/connectionAccess.js";
import { createConnectionState } from "../src/server/connectionState.js";
import { createStopResume, type StopResumeCtx } from "../src/server/stopResume.js";
import { createTabContextStore } from "../src/server/tabContext.js";
import { createFakeProject, createFakeProjects } from "./support/fakeRootChannel.js";
import { createRecordingLog } from "./support/recordingLog.js";

function fixture(chatIds: readonly string[] = ["chat-1"]) {
  const project = createFakeProject("p1", chatIds.map(chatId => ({ chatId })));
  const conn = createConnectionState();
  conn.context = createTabContextStore({ projectId: "p1" }).mint();
  conn.boundProjectId = "p1";
  const log = createRecordingLog().log;
  const access = createConnectionAccess({ conn, deps: { projects: createFakeProjects(project), messages: undefined }, tabId: "tab-1", log } as unknown as Parameters<typeof createConnectionAccess>[0]);
  const calls: string[] = [];
  const stop = createStopResume({
    ...access,
    conn, log, tabId: "tab-1", deps: {},
    send: (message: { t: string }) => { calls.push(message.t); },
    publishRoots: () => {},
    postStopped: (chatId: string) => { calls.push(`stopped:${chatId}`); },
    postFailedWork: () => {},
    postWelcome: () => { calls.push("welcome"); },
    actingSinkFor: () => undefined,
    statusSinkFor: () => undefined,
  } as unknown as StopResumeCtx);
  return { conn, access, stop, calls };
}

describe("what a connection shows", () => {
  it("derives the view, the chat and the subagent from one value", () => {
    const { conn, access } = fixture();
    assert.deepEqual([conn.view, conn.focusedChatId, conn.displayedChild], ["welcome", "", undefined]);
    access.show({ kind: "child", chatId: "chat-1", childId: "child-1" });
    assert.deepEqual([conn.view, conn.focusedChatId, conn.displayedChild?.childId], ["show-child", "chat-1", "child-1"]);
    assert.equal(conn.context?.surface.kind === "chat" && conn.context.surface.childId, "child-1");
    access.show({ kind: "stopped", chatId: "chat-1", title: "One" });
    assert.deepEqual([conn.view, conn.focusedChatId, conn.displayedChild], ["welcome", "", undefined]);
    assert.deepEqual(conn.context?.surface, { kind: "stopped", chatId: "chat-1", title: "One", seen: true });
  });

  it("shows no subagent under a consent card, and keeps the chat behind it through a start", () => {
    const { conn, access } = fixture();
    access.show({ kind: "child", chatId: "chat-1", childId: "child-1" });
    access.cover("consent");
    assert.deepEqual([conn.view, conn.focusedChatId, conn.displayedChild], ["consent", "chat-1", undefined]);
    access.cover("starting");
    assert.deepEqual([conn.view, conn.focusedChatId], ["transitioning", "chat-1"]);
  });

  it("leaves the shared tab context alone once the connection is displaced", () => {
    const { conn, access } = fixture();
    access.show({ kind: "chat", chatId: "chat-1" });
    conn.lease = "superseded";
    access.show({ kind: "launcher" });
    assert.equal(conn.context?.surface.kind, "chat");
  });

  it("leaves a chat that is gone although its stop is unconfirmed", () => {
    const { conn, access, stop, calls } = fixture([]);
    access.show({ kind: "chat", chatId: "chat-1" });
    stop.applyStopOutcome("chat-1", { kind: "unconfirmed", reason: "still running" });
    assert.equal(conn.shown.kind, "stopped");
    assert.deepEqual(calls, ["stop/unconfirmed", "stopped:chat-1", "welcome"]);
  });

  it("stays on a chat that is still there after an unconfirmed stop", () => {
    const { conn, access, stop, calls } = fixture();
    access.show({ kind: "chat", chatId: "chat-1" });
    stop.applyStopOutcome("chat-1", { kind: "unconfirmed", reason: "still running" });
    assert.equal(conn.shown.kind, "chat");
    assert.deepEqual(calls, ["stop/unconfirmed"]);
  });
});
