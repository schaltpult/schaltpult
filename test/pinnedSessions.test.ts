// Pinned sessions survive the list cut and can be unpinned.
import assert from "node:assert/strict";
import { createHistoryStore } from "../src/chat/historyStore.js";
import { memoryState } from "./support/memoryState.js";

const SESSION = { agentName: "echo", cwd: "/p", sessionId: "s1" };

describe("pinned sessions", () => {
  it("stay when the list is cut, survive activity, and can be unpinned", () => {
    let time = 0;
    const store = createHistoryStore(memoryState(), { now: () => ++time, flushMs: 60_000 });
    store.upsert(SESSION);
    store.pin("echo", "/p", "s1", true);
    for (let i = 0; i < 80; i++) store.upsert({ agentName: "echo", cwd: "/p", sessionId: `other-${i}` });
    store.upsert({ ...SESSION, title: "New title" });
    assert.equal(store.entryFor("echo", "/p", "s1")?.pinned, true);
    store.pin("echo", "/p", "s1", false);
    assert.equal(store.entryFor("echo", "/p", "s1")?.pinned, undefined);
    store.latch();
  });
});
