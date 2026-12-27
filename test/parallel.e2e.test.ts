// Parallel-chats tracer (SESS-01/02/03): two REAL child mock agents run
// simultaneously through the registry — independent spawn/initialize, lazy
// session/new, chatId-routed streaming, zero-RPC snapshot-replay switching,
// and close-isolation. Cross-delivery by expected session id is proven by the
// children carrying distinct session ids: global or focus-based routing would
// surface the other chat's text in a timeline.

import assert from "node:assert";
import { deliverV1 } from "./support/v1Updates.js";
import type { ChildProcess } from "node:child_process";
import { client, methods } from "@agentclientprotocol/sdk/unstable";
import { createChatRegistry, createChatOpRouter } from "../src/chat/chatRegistry.js";
import type {
  ChatAggregate,
  ChatAggregateDeps,
  ChatConnection,
  ChatHooks,
  OutEnvelope,
} from "../src/chat/chatTypes.js";
import { isAuthRequired } from "../src/util/errors.js";
import { spawnAgent } from "../src/connection/spawn.js";
import type { SpawnedAgent } from "../src/connection/spawnTypes.js";
import { connectTransport } from "../src/connection/transport.js";
import { TEST_CLIENT_VERSION, testV1Connection } from "./support/testInitialize.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { noopLog } from "../src/util/log.js";


const CHILD_MOCK = "dist-test/test/child-mock.js";

function spawnChild(tag: string, env: Record<string, string> = {}): SpawnedAgent {
  return spawnAgent(
    { command: process.execPath, args: [CHILD_MOCK] },
    process.cwd(),
    {
      baseEnv: {
        ...process.env,
        MOCK_SCRIPT: "acp",
        MOCK_SESSION_ID: `sess-${tag}`,
        MOCK_TAG: tag,
        ...env,
      },
    },
  );
}

type Chat = {
  chatId: string;
  envelopes: OutEnvelope[];
  frames: string[];
  /** One entry per spawn (reconnect spawns again). */
  spawned: SpawnedAgent[];
  aggregate: ChatAggregate;
};

function makeChat(
  registry: ReturnType<typeof createChatRegistry>,
  tag: string,
  env: Record<string, string> = {},
): Chat {
  const envelopes: OutEnvelope[] = [];
  const frames: string[] = [];
  const spawned: SpawnedAgent[] = [];
  const deps: ChatAggregateDeps = {
    spawnAgent: () => {
      const s = spawnChild(tag, env);
      spawned.push(s);
      return s;
    },
    createConnection: (child: ChildProcess, hooks: ChatHooks): ChatConnection => {
      const stream = connectTransport(child, (_dir, frame) => frames.push(frame));
      const app = client({ name: "parallel-tracer" })
        .onNotification(methods.client.session.update, (ctx) => deliverV1(hooks, ctx.params));
      const conn = app.connect(stream);
      return testV1Connection(conn);
    },
    initialize: (peer: AcpPeer) => peer.initialize(),
    isAuthIntent: isAuthRequired,
    isAuthRequired,
    log: noopLog,
    emit: (e) => envelopes.push(e),
    onStateChange: () => {},
  };
  const { chatId, chat } = registry.register({
    chatId: `chat-${tag}`, agentName: `mock-${tag}`, cwd: process.cwd(),
    agentDefinition: { command: process.execPath, args: [CHILD_MOCK] }, deps,
  });
  return { chatId, envelopes, frames, spawned, aggregate: chat };
}

async function waitFor(predicate: () => boolean, label: string): Promise<void> {
  for (let i = 0; i < 100 && !predicate(); i++) {
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.ok(predicate(), label);
}

describe("parallel chats e2e (two real child mock agents)", () => {
  it("runs two simultaneous chats: independent streams, session-id routing, snapshot-replay switching, close isolation", async function () {
    this.timeout(20000);
    const registry = createChatRegistry();
    const a = makeChat(registry, "alpha");
    const b = makeChat(registry, "beta");
    try {
      // SESS-01: both spawn + initialize concurrently
      await Promise.all([a.aggregate.start(), b.aggregate.start()]);
      assert.strictEqual(a.aggregate.state().lifecycle.phase, "ready");
      assert.strictEqual(b.aggregate.state().lifecycle.phase, "ready");
      assert.notStrictEqual(a.chatId, b.chatId);

      // SESS-02: registration/start alone issued no session/new
      assert.ok(!a.frames.some((f) => f.includes("session/new")), "lazy session/new before first prompt");
      assert.ok(!b.frames.some((f) => f.includes("session/new")), "lazy session/new before first prompt");

      // Simultaneous first prompts: both lazily create sessions and stream
      await Promise.all([a.aggregate.prompt("hello alpha"), b.aggregate.prompt("hello beta")]);
      await waitFor(
        () => a.envelopes.some((e) => JSON.stringify(e.op).includes("alpha says hello")) &&
              b.envelopes.some((e) => JSON.stringify(e.op).includes("beta says hello")),
        "both chats streamed their own agent's text",
      );
      assert.ok(a.frames.some((f) => f.includes("session/new")), "session/new on first prompt (A)");
      assert.ok(b.frames.some((f) => f.includes("session/new")), "session/new on first prompt (B)");

      // Routing is by chatId + expected session id: each timeline carries ONLY
      // its own agent's text — nothing crossed despite identical protocols.
      const aTimeline = JSON.stringify(a.aggregate.snapshot().items);
      const bTimeline = JSON.stringify(b.aggregate.snapshot().items);
      assert.ok(aTimeline.includes("alpha says hello") && !aTimeline.includes("beta says hello"),
        "chat A timeline holds only alpha's stream");
      assert.ok(bTimeline.includes("beta says hello") && !bTimeline.includes("alpha says hello"),
        "chat B timeline holds only beta's stream");
      assert.ok(a.envelopes.every((e) => e.chatId === a.chatId));
      assert.ok(b.envelopes.every((e) => e.chatId === b.chatId));

      // SESS-03 / D-02: switching replays the target's full snapshot with zero RPC
      const aFrameCount = a.frames.length;
      let focused: string | undefined;
      const router = createChatOpRouter(() => focused);
      focused = registry.focus(b.chatId)!.chatId;
      const snapB = b.aggregate.snapshot();
      router.snapshotted(b.chatId, snapB.rev);
      assert.ok(snapB.items.length > 0, "focused chat's snapshot carries its full timeline");
      assert.strictEqual(snapB.rev, b.envelopes.length, "snapshot rev matches emitted ops");
      // already-rendered ops are discarded; unfocused ops withheld
      for (const env of a.envelopes) assert.strictEqual(router.deliver(env), false);
      for (const env of b.envelopes) assert.strictEqual(router.deliver(env), false);
      // switch back to A: nothing dropped, nothing crossed
      focused = registry.focus(a.chatId)!.chatId;
      const snapA = a.aggregate.snapshot();
      router.snapshotted(a.chatId, snapA.rev);
      assert.strictEqual(JSON.stringify(snapA.items), aTimeline, "A's snapshot is byte-identical across switches");
      assert.strictEqual(a.frames.length, aFrameCount, "switching issued zero ACP RPCs");

      // Close A while B lives: B's stream and turn state are undisturbed
      await registry.close(a.chatId);
      assert.strictEqual(a.aggregate.state().lifecycle.phase, "closed");
      assert.deepStrictEqual(registry.all().map((e) => e.chatId), [b.chatId]);
      await b.aggregate.prompt("still streaming");
      await waitFor(
        () => b.envelopes.filter((e) => JSON.stringify(e.op).includes("beta says hello")).length >= 2,
        "B keeps streaming after A's close",
      );
      assert.strictEqual(b.aggregate.state().turn.phase, "idle");
      await b.aggregate.dispose();
    } finally {
      await a.aggregate.dispose();
      await b.aggregate.dispose();
      for (const s of a.spawned) await s.kill();
      for (const s of b.spawned) await s.kill();
    }
  });
});

/** Indices of `tag says hello #i` chunks in stringified timeline order. */
function chunkOrder(items: unknown, tag: string): number[] {
  // Text fields only — agent items also carry a rendered `html` copy.
  const out: number[] = [];
  const re = new RegExp(`${tag} says hello #(\\d+)`, "g");
  const visit = (v: unknown): void => {
    if (Array.isArray(v)) {
      for (const e of v) visit(e);
      return;
    }
    if (v !== null && typeof v === "object" && typeof (v as { text?: unknown }).text === "string") {
      for (const m of (v as { text: string }).text.matchAll(re)) out.push(Number(m[1]));
    }
  };
  visit(items);
  return out;
}

describe("criterion-5 recovery matrix (real child mock agents)", () => {
  it("auth-required pins only its chat; agent-type recovers in place; terminal failure closes only that chat; the other never pauses", async function () {
    this.timeout(30000);
    const registry = createChatRegistry();
    const streamer = makeChat(registry, "beta", { MOCK_STREAM_CHUNKS: "10" });
    const agentAuth = makeChat(registry, "alpha", { MOCK_AUTH: "agent:agent-login" });
    const termAuth = makeChat(registry, "gamma", { MOCK_AUTH: "terminal:terminal-login" });
    try {
      await Promise.all([streamer.aggregate.start(), agentAuth.aggregate.start(), termAuth.aggregate.start()]);
      assert.deepStrictEqual(
        agentAuth.aggregate.authMethods().map((m) => m.id),
        ["agent-login"],
      );

      // The streamer's turn completes while both auth chats hit their gates.
      const streamTurn = streamer.aggregate.prompt("stream one");
      await assert.rejects(() => agentAuth.aggregate.prompt("needs login"), (e: unknown) => isAuthRequired(e));
      await assert.rejects(() => termAuth.aggregate.prompt("needs login"), (e: unknown) => isAuthRequired(e));
      await streamTurn;
      assert.strictEqual(streamer.aggregate.state().turn.phase, "idle", "streamer's turn never paused");
      assert.strictEqual(agentAuth.aggregate.state().lifecycle.phase, "auth-required");
      assert.strictEqual(termAuth.aggregate.state().lifecycle.phase, "auth-required");

      // Agent-type recovery (CON-06): authenticate on the SAME connection,
      // lifecycle back to ready, a fresh prompt succeeds mid-stream elsewhere.
      agentAuth.aggregate.applyAuthEvent({ type: "authInitiated" });
      assert.strictEqual(agentAuth.aggregate.state().lifecycle.phase, "authenticating");
      await agentAuth.aggregate.authenticate("agent-login");
      agentAuth.aggregate.applyAuthEvent({ type: "authSucceeded", freshConnection: false });
      assert.strictEqual(agentAuth.aggregate.state().lifecycle.phase, "ready");
      await agentAuth.aggregate.prompt("after agent login");
      assert.ok(
        JSON.stringify(agentAuth.aggregate.snapshot().items).includes("alpha says hello #0"),
        "recovered chat streams again",
      );

      // Terminal-type failure (D-08): that chat closes; nothing else does.
      termAuth.aggregate.applyAuthEvent({ type: "authInitiated" });
      termAuth.aggregate.applyAuthEvent({ type: "authFailed" });
      await registry.close(termAuth.chatId);
      assert.strictEqual(termAuth.aggregate.state().lifecycle.phase, "closed");
      assert.deepStrictEqual(
        registry.all().map((e) => e.chatId).sort(),
        [agentAuth.chatId, streamer.chatId].sort(),
      );

      // The survivor keeps streaming after both auth events.
      await streamer.aggregate.prompt("stream two");
      const order = chunkOrder(streamer.aggregate.snapshot().items, "beta");
      assert.deepStrictEqual(order, [...Array(10).keys(), ...Array(10).keys()], "streamer's chunks are complete and ordered");
      assert.ok(!JSON.stringify(streamer.aggregate.snapshot().items).includes("alpha says hello"));
      await registry.close(agentAuth.chatId);
    } finally {
      await Promise.allSettled([
        streamer.aggregate.dispose(),
        agentAuth.aggregate.dispose(),
        termAuth.aggregate.dispose(),
      ]);
      await Promise.allSettled([...streamer.spawned, ...agentAuth.spawned, ...termAuth.spawned].map((s) => s.kill()));
    }
  });

  it("crash on one chat: crash state + Reconnect works while the other streams; switching stays zero-cross-contamination", async function () {
    this.timeout(30000);
    const registry = createChatRegistry();
    // MOCK_RESUME (06.2-05/B03): reconnect must restore sess-alpha through
    // session/resume rather than silently starting a different session.
    const a = makeChat(registry, "alpha", { MOCK_STREAM_CHUNKS: "5", MOCK_RESUME: "1" });
    const b = makeChat(registry, "beta", { MOCK_STREAM_CHUNKS: "5" });
    try {
      await Promise.all([a.aggregate.start(), b.aggregate.start()]);
      await a.aggregate.prompt("hello alpha");
      await b.aggregate.prompt("hello beta");

      // Kill A's process out from under the host: crash state + crash row.
      a.spawned[0].child.kill("SIGKILL");
      await waitFor(
        () => a.aggregate.state().lifecycle.phase === "crashed",
        "killed chat reaches crashed lifecycle",
      );
      assert.ok(
        JSON.stringify(a.aggregate.snapshot().items).includes('"type":"crash"'),
        "crash row lands in A's timeline",
      );

      // B is undisturbed and keeps streaming.
      await b.aggregate.prompt("still streaming");
      assert.deepStrictEqual(chunkOrder(b.aggregate.snapshot().items, "beta"), [...Array(5).keys(), ...Array(5).keys()]);

      // Reconnect A (manualReconnect → respawn + initialize exactly once).
      await a.aggregate.reconnect();
      assert.strictEqual(a.aggregate.state().lifecycle.phase, "ready");
      const preReconnectTimeline = a.aggregate.snapshot().items;
      await a.aggregate.prompt("after reconnect");
      const reconnected = a.aggregate.snapshot().items;
      assert.ok(reconnected.length > preReconnectTimeline.length, "post-reconnect turn streams into A");
      assert.ok(!JSON.stringify(reconnected).includes("beta says hello"), "no cross-delivery into A");
      assert.ok(!JSON.stringify(b.aggregate.snapshot().items).includes("alpha says hello"), "no cross-delivery into B");

      // Switching during/after the recovery replays complete snapshots with
      // zero contamination (D-02): each focused snapshot is only its own chat.
      let focused: string | undefined;
      const router = createChatOpRouter(() => focused);
      focused = registry.focus(a.chatId)!.chatId;
      router.snapshotted(a.chatId, a.aggregate.snapshot().rev);
      const snapA = JSON.stringify(a.aggregate.snapshot().items);
      const snapB = JSON.stringify(b.aggregate.snapshot().items);
      assert.ok(snapA.includes("crash") && !snapA.includes("beta"), "A's snapshot carries its crash, not B's stream");
      assert.ok(snapB.includes("beta says hello #4") && !snapB.includes("alpha"), "B's snapshot is complete and only B's");
      await registry.close(a.chatId);
    } finally {
      await Promise.allSettled([a.aggregate.dispose(), b.aggregate.dispose()]);
      await Promise.allSettled([...a.spawned, ...b.spawned].map((s) => s.kill()));
    }
  });
});
