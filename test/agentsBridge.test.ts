// 57-08 (HIST-07, T-57-29): the browser Agents bridge consumes exactly one
// intent — a copy with a full row identity — and reports its observed outcome
// back to the host. Every other intent is forwarded unchanged, and a missing,
// rejected or thrown clipboard never becomes a success claim.
import assert from "node:assert/strict";
import { createAgentsBridge } from "../src/webapp/agentsBridge.js";
import type { AgentsIntent } from "../src/agentsView/contract.js";
import type { CopyOutcome } from "../src/webapp/browserActions.js";

type Posted = Record<string, unknown>;

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function bridgeWith(write: (text: string) => Promise<CopyOutcome>) {
  const posts: Posted[] = [];
  const calls: string[] = [];
  const bridge = createAgentsBridge({
    post: message => { posts.push(message); },
    actions: { copyText: text => { calls.push(text); return write(text); } },
  });
  return { bridge, posts, calls };
}

const COPY: Extract<AgentsIntent, { command: "agents/copy-session-id" }> = {
  command: "agents/copy-session-id",
  sessionId: "session-1",
  agentName: "smoke",
  cwd: "/work/project",
};

describe("agentsBridge: clipboard result routing (57-08)", () => {
  it("posts one copy-result only after the clipboard promise settles", async () => {
    const gate = deferred<CopyOutcome>();
    const { bridge, posts } = bridgeWith(() => gate.promise);
    const settled = bridge.route(COPY);
    await Promise.resolve();
    assert.deepEqual(posts, [], "nothing is posted before the write settles");
    gate.resolve("copied");
    await settled;
    assert.deepEqual(posts, [{
      command: "agents/copy-result",
      agentName: "smoke",
      cwd: "/work/project",
      sessionId: "session-1",
      outcome: "copied",
    }]);
  });

  it("posts copy-failed when the clipboard helper throws, and never throws", async () => {
    const { bridge, posts } = bridgeWith(async () => { throw new Error("clipboard exploded"); });
    await assert.doesNotReject(bridge.route(COPY));
    assert.equal(posts.length, 1);
    assert.equal((posts[0] as { outcome?: unknown }).outcome, "copy-failed");
  });

  it("posts nothing for a copy intent without the full row identity", async () => {
    const { bridge, posts, calls } = bridgeWith(async () => "copied");
    await bridge.route({ command: "agents/copy-session-id", sessionId: "session-1" });
    await bridge.route({ command: "agents/copy-session-id", sessionId: "session-1", agentName: "smoke" });
    await bridge.route({ command: "agents/copy-session-id", sessionId: "session-1", cwd: "/work/project" });
    assert.deepEqual(calls, [], "the clipboard is not touched without an identity");
    assert.deepEqual(posts, []);
  });

  it("forwards every other intent unchanged", async () => {
    const { bridge, posts, calls } = bridgeWith(async () => "copied");
    const intent: AgentsIntent = { command: "agents/toggle-expand", agentName: "smoke" };
    await bridge.route(intent);
    assert.deepEqual(posts, [intent]);
    assert.deepEqual(calls, []);
  });

  it("two back-to-back copies post both results in order with their own outcomes", async () => {
    const outcomes: CopyOutcome[] = ["copied", "copy-failed"];
    let index = 0;
    const { bridge, posts } = bridgeWith(async () => outcomes[index++]!);
    await Promise.all([
      bridge.route({ ...COPY, sessionId: "session-1" }),
      bridge.route({ ...COPY, sessionId: "session-2" }),
    ]);
    assert.deepEqual(posts.map(post => post.sessionId), ["session-1", "session-2"]);
    assert.deepEqual(posts.map(post => post.outcome), ["copied", "copy-failed"]);
  });

  it("handles agents/add locally and never posts it to the host", async () => {
    const posts: Posted[] = [];
    let opened = 0;
    const bridge = createAgentsBridge({
      post: message => { posts.push(message); },
      actions: { copyText: async () => "copied" },
      openAgentManagement: () => { opened += 1; },
    });
    await bridge.route({ command: "agents/add" });
    assert.equal(opened, 1, "agent management opened");
    assert.deepEqual(posts, [], "agents/add never leaves the browser shell");
  });

  it("a clipboard result that settles after dispose posts nothing", async () => {
    const gate = deferred<CopyOutcome>();
    const { bridge, posts } = bridgeWith(() => gate.promise);
    const settled = bridge.route(COPY);
    bridge.dispose();
    gate.resolve("copied");
    await settled;
    assert.deepEqual(posts, []);
  });

  it("route never throws when the host post fails", async () => {
    const bridge = createAgentsBridge({
      post: () => { throw new Error("socket closed"); },
      actions: { copyText: async () => "copied" },
    });
    await assert.doesNotReject(bridge.route(COPY));
    await assert.doesNotReject(bridge.route({ command: "agents/toggle-expand", agentName: "smoke" }));
  });
});
