// D-05 (Phase 2): the chat registry — chatId → aggregate map with focus,
// close isolation, and change events. Real ChatAggregates over stub deps
// (no processes); real two-process cross-delivery lives in parallel.e2e.test.ts.

import { cancelCapturedTurn } from "./support/capturedCancel.js";
import assert from "node:assert";
import { type SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import type { ChildProcess } from "node:child_process";
import {
  createChatRegistry,
  createChatOpRouter,
  type ChatRegistryChange,
} from "../src/chat/chatRegistry.js";
import type { ChatAggregate, ChatAggregateDeps, ChatConnection, ChatHooks } from "../src/chat/chatTypes.js";
import type { SpawnedAgent } from "../src/connection/spawnTypes.js";
import type { OutEnvelope } from "../src/chat/chatTypes.js";
import { isAuthRequired } from "../src/util/errors.js";
import { createMockAgent } from "./mocks/agent.js";
import { connectMockAgent, mockSpawnedAgent } from "./support/agentFixtures.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { noopLog } from "../src/util/log.js";

const stubDeps: ChatAggregateDeps = {
  spawnAgent: (() => {
    throw new Error("spawn not expected in registry tests");
  }) as never,
  createConnection: () => {
    throw new Error("connection not expected in registry tests");
  },
  initialize: () => Promise.resolve({ protocolVersion: 1 } as never),
  isAuthIntent: () => false,
  isAuthRequired: () => false,
  log: noopLog,
  emit: () => {},
  onStateChange: () => {},
};

function settle() {
  return new Promise((r) => setImmediate(r));
}

const chunk = (text: string): SessionUpdate =>
  ({ sessionUpdate: "agent_message_chunk", messageId: "m1", content: { type: "text", text } }) as SessionUpdate;

/** In-memory aggregate fixture: real ChatAggregate + real SDK pair, no process. */
function chatFixture(chatId: string, sessionId: string) {
  const envelopes: OutEnvelope[] = [];
  const mock = createMockAgent({
    newSession: () => ({ sessionId }) as never,
    prompt: async () => {
      mock.emitSessionUpdate(sessionId, chunk(`from ${chatId} `));
      mock.emitSessionUpdate(sessionId, chunk("stream"));
      await settle();
      return { stopReason: "end_turn" } as never;
    },
  });
  let deliver: ((params: unknown) => void) | undefined;
  const deps: ChatAggregateDeps = {
    spawnAgent: () => mockSpawnedAgent(),
    createConnection: (child: ChildProcess, hooks: ChatHooks): ChatConnection => {
      deliver = hooks.onUpdate;
      return connectMockAgent(mock, "registry-test", "raw")(child, hooks);
    },
    initialize: (peer: AcpPeer) => peer.initialize(),
    isAuthIntent: isAuthRequired,
    isAuthRequired,
    log: noopLog,
    emit: (e: OutEnvelope) => envelopes.push(e),
    onStateChange: () => {},
  };
  return {
    deps, mock, envelopes,
    deliver: (params: unknown) => deliver!(params),
  };
}

type ChatFixture = ReturnType<typeof chatFixture> & { chat: ChatAggregate };

/** Registers a fixture-backed chat in the registry; the registry-constructed
 * aggregate IS the fixture's chat (same deps). */
function registerChat(
  registry: ReturnType<typeof createChatRegistry>,
  chatId: string,
  sessionId: string,
): ChatFixture {
  const f = chatFixture(chatId, sessionId);
  const { chat } = registry.register({
    chatId, agentName: "mock", cwd: "/ws",
    agentDefinition: { command: "mock", args: [] }, deps: f.deps,
  });
  return { ...f, chat };
}

describe("ChatRegistry (D-05)", () => {
  it("register issues distinct client chatIds and constructs aggregates without starting them (SESS-02)", () => {
    const registry = createChatRegistry();
    const a = registry.register({ agentName: "mock", cwd: "/ws", agentDefinition: { command: "mock", args: [] }, deps: stubDeps });
    const b = registry.register({ agentName: "mock", cwd: "/ws", agentDefinition: { command: "mock", args: [] }, deps: stubDeps });
    assert.notStrictEqual(a.chatId, b.chatId);
    assert.ok(registry.get(a.chatId));
    assert.ok(registry.get(b.chatId));
    assert.strictEqual(registry.all().length, 2);
    // provisional: no session id exists until the first prompt creates one
    assert.strictEqual(a.chat.state().sessionId, undefined);
    assert.strictEqual(a.chat.state().lifecycle.phase, "initial");
  });

  it("register honors a caller-supplied chatId and records agentName/cwd for open-chats rows", () => {
    const registry = createChatRegistry();
    const { chatId } = registry.register({
      chatId: "chat-custom-1", agentName: "mock", cwd: "/ws",
      agentDefinition: { command: "mock", args: [] }, deps: stubDeps,
    });
    assert.strictEqual(chatId, "chat-custom-1");
    const entry = registry.get("chat-custom-1")!;
    assert.strictEqual(entry.agentName, "mock");
    assert.strictEqual(entry.cwd, "/ws");
    assert.strictEqual(entry.chatId, chatId);
  });

  it("focus marks and returns the entry; focused() tracks it; unknown ids yield undefined", () => {
    const registry = createChatRegistry();
    const a = registry.register({ chatId: "a", agentName: "mock", cwd: "/ws", agentDefinition: { command: "mock", args: [] }, deps: stubDeps });
    const b = registry.register({ chatId: "b", agentName: "mock", cwd: "/ws", agentDefinition: { command: "mock", args: [] }, deps: stubDeps });
    assert.strictEqual(registry.focused(), undefined);
    assert.strictEqual(registry.focus("a")!.chatId, "a");
    assert.strictEqual(registry.focused()!.chatId, "a");
    assert.strictEqual(registry.focus("b")!.chat, b.chat);
    assert.strictEqual(registry.focused()!.chatId, "b");
    assert.strictEqual(registry.focus("nope"), undefined);
    assert.strictEqual(registry.get("nope"), undefined);
    assert.strictEqual(a.chat, registry.get("a")!.chat);
  });

  it("close(A) stops and removes only A; B is undisturbed and the registry no longer lists A", async () => {
    const registry = createChatRegistry();
    const a = registry.register({ chatId: "a", agentName: "mock", cwd: "/ws", agentDefinition: { command: "mock", args: [] }, deps: stubDeps });
    const b = registry.register({ chatId: "b", agentName: "mock", cwd: "/ws", agentDefinition: { command: "mock", args: [] }, deps: stubDeps });
    registry.focus("a");
    await registry.close("a");
    await settle();
    assert.strictEqual(a.chat.state().lifecycle.phase, "closed", "A fully torn down exactly once");
    assert.strictEqual(registry.get("a"), undefined);
    assert.deepStrictEqual(registry.all().map((e) => e.chatId), ["b"]);
    assert.strictEqual(registry.focused(), undefined, "focus cleared with its chat");
    // B is untouched
    assert.strictEqual(b.chat.state().lifecycle.phase, "initial");
    // closing an unknown chat is a no-op
    await registry.close("a");
    assert.strictEqual(a.chat.state().lifecycle.phase, "closed");
  });

  it("closedRecently is false while open and for unknown ids, true right after close", async () => {
    const registry = createChatRegistry();
    registry.register({ chatId: "a", agentName: "mock", cwd: "/ws", agentDefinition: { command: "mock", args: [] }, deps: stubDeps });
    assert.strictEqual(registry.closedRecently("a"), false, "open chat");
    assert.strictEqual(registry.closedRecently("nope"), false, "unknown id");
    await registry.close("a");
    assert.strictEqual(registry.closedRecently("a"), true, "just closed");
  });

  it("onChatsChange fires on register, focus and close with the full entry list and focused id", async () => {
    const registry = createChatRegistry();
    const changes: ChatRegistryChange[] = [];
    const off = registry.onChatsChange((c) => changes.push(c));
    registry.register({ chatId: "a", agentName: "mock", cwd: "/ws", agentDefinition: { command: "mock", args: [] }, deps: stubDeps });
    registry.register({ chatId: "b", agentName: "mock", cwd: "/ws", agentDefinition: { command: "mock", args: [] }, deps: stubDeps });
    registry.focus("a");
    void registry.close("a");
    off();
    registry.register({ chatId: "c", agentName: "mock", cwd: "/ws", agentDefinition: { command: "mock", args: [] }, deps: stubDeps });
    assert.deepStrictEqual(
      changes.map((c) => ({ ids: c.entries.map((e) => e.chatId), focused: c.focusedId })),
      [
        { ids: ["a"], focused: undefined },
        { ids: ["a", "b"], focused: undefined },
        { ids: ["a", "b"], focused: "a" },
        { ids: ["b"], focused: undefined },
      ],
    );
  });

  describe("findBySession (HIST-01/CHAT-4, 06-01)", () => {
    it("returns the open chat for a matching (agentName, cwd, sessionId) and undefined otherwise", () => {
      const registry = createChatRegistry();
      const a = registry.register({ chatId: "a", agentName: "mock", cwd: "/ws", agentDefinition: { command: "mock", args: [] }, deps: stubDeps });
      // host-side session id as it exists after session/new
      Object.defineProperty(a.chat, "state", {
        value: () => ({ lifecycle: { phase: "ready" }, turn: { phase: "idle" }, sessionId: "sess-A" }),
      });
      assert.strictEqual(registry.findBySession("mock", "/ws", "sess-A")!.chatId, "a");
      assert.strictEqual(registry.findBySession("mock", "/ws", "sess-B"), undefined, "wrong session id");
      assert.strictEqual(registry.findBySession("other", "/ws", "sess-A"), undefined, "wrong agent");
      assert.strictEqual(registry.findBySession("mock", "/other", "sess-A"), undefined, "wrong cwd");
    });

    it("provisional chats without a session id never match", () => {
      const registry = createChatRegistry();
      registry.register({ chatId: "p", agentName: "mock", cwd: "/ws", agentDefinition: { command: "mock", args: [] }, deps: stubDeps });
      assert.strictEqual(registry.findBySession("mock", "/ws", "anything"), undefined);
    });
  });

  describe("reserveBySession (CHAT-4/SESS-03, 06-02)", () => {
    /** Registers a chat whose state() reports the given sessionId (host-side
     * post-session/new view); returns the registry entry. */
    function openChatWithSession(
      registry: ReturnType<typeof createChatRegistry>,
      chatId: string,
      sessionId: string,
    ) {
      const registered = registry.register({
        chatId, agentName: "mock", cwd: "/ws",
        agentDefinition: { command: "mock", args: [] }, deps: stubDeps,
      });
      Object.defineProperty(registered.chat, "state", {
        value: () => ({ lifecycle: { phase: "ready" }, turn: { phase: "idle" }, sessionId }),
      });
      return registry.get(chatId)!;
    }

    it("two concurrent opens of one session share one reservation: one register, one shared entry", async () => {
      const registry = createChatRegistry();
      let opens = 0;
      const begin = async () => {
        opens += 1;
        await settle();
        return openChatWithSession(registry, `chat-${opens}`, "sess-A");
      };
      const [a, b] = await Promise.all([
        registry.reserveBySession("mock", "/ws", "sess-A", begin),
        registry.reserveBySession("mock", "/ws", "sess-A", begin),
      ]);
      assert.strictEqual(opens, 1, "exactly one open ran");
      assert.strictEqual(a.chatId, b.chatId, "both openers received the same entry");
      assert.strictEqual(registry.all().length, 1);
    });

    it("a live open chat resolves the reservation immediately without spawning (even running or crashed)", async () => {
      const registry = createChatRegistry();
      const live = openChatWithSession(registry, "live", "sess-A");
      let opens = 0;
      const hit = await registry.reserveBySession("mock", "/ws", "sess-A", async () => {
        opens += 1;
        throw new Error("must not spawn");
      });
      assert.strictEqual(hit.chatId, "live");
      assert.strictEqual(opens, 0);
      // crashed chats still focus rather than reopen
      Object.defineProperty(live.chat, "state", {
        value: () => ({ lifecycle: { phase: "crashed" }, turn: { phase: "idle" }, sessionId: "sess-A" }),
      });
      const crashedHit = await registry.reserveBySession("mock", "/ws", "sess-A", async () => {
        throw new Error("must not spawn");
      });
      assert.strictEqual(crashedHit.chatId, "live");
    });

    it("the reservation is released when the open fails — a retry can reserve again", async () => {
      const registry = createChatRegistry();
      let attempts = 0;
      const begin = async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("spawn failed");
        return openChatWithSession(registry, "chat-2", "sess-A");
      };
      await assert.rejects(() => registry.reserveBySession("mock", "/ws", "sess-A", begin), /spawn failed/);
      const retried = await registry.reserveBySession("mock", "/ws", "sess-A", begin);
      assert.strictEqual(attempts, 2);
      assert.strictEqual(retried.chatId, "chat-2");
    });

    it("an agent-side session-id change re-keys the reservation: the old key misses, the new key hits", async () => {
      const registry = createChatRegistry();
      // reserved under sess-A, but the agent re-keyed the session to sess-R
      const begin = async () => openChatWithSession(registry, "chat-1", "sess-R");
      await registry.reserveBySession("mock", "/ws", "sess-A", begin);
      assert.strictEqual(registry.findBySession("mock", "/ws", "sess-A"), undefined, "old key misses after settle");
      assert.strictEqual(registry.findBySession("mock", "/ws", "sess-R")!.chatId, "chat-1", "new key hits");
      // no stale reservation traps a later open under the old key
      let reopened = false;
      const second = await registry.reserveBySession("mock", "/ws", "sess-A", async () => {
        reopened = true;
        return openChatWithSession(registry, "chat-2", "sess-A");
      });
      assert.ok(reopened, "the released old key allowed a fresh open");
      assert.strictEqual(second.chatId, "chat-2");
    });
  });

  describe("two-chat isolation (SESS-01, T-2-01)", () => {
    it("two chats stream independently; an update carrying chat A's session id is never applied to chat B", async () => {
      const registry = createChatRegistry();
      const a = registerChat(registry, "a", "sess-A");
      const b = registerChat(registry, "b", "sess-B");
      await a.chat.start();
      await b.chat.start();
      await a.chat.prompt("hello");
      await b.chat.prompt("world");
      assert.ok(a.envelopes.length > 0, "A streamed");
      assert.ok(b.envelopes.length > 0, "B streamed");
      assert.ok(a.envelopes.every((e) => e.chatId === "a"));
      assert.ok(b.envelopes.every((e) => e.chatId === "b"));
      assert.ok(a.envelopes.some((e) => JSON.stringify(e.op).includes("from a")));
      assert.ok(b.envelopes.some((e) => JSON.stringify(e.op).includes("from b")));
      // cross-delivery guard: A's session id delivered into B is discarded
      const bCount = b.envelopes.length;
      b.deliver({ sessionId: "sess-A", update: chunk("crossed") });
      await settle();
      assert.strictEqual(b.envelopes.length, bCount, "cross-delivered update discarded host-side");
      // and symmetrically
      const aCount = a.envelopes.length;
      a.deliver({ sessionId: "sess-B", update: chunk("crossed") });
      await settle();
      assert.strictEqual(a.envelopes.length, aCount);
      await a.chat.dispose();
      await b.chat.dispose();
    });

    it("registering creates no session/new until the first prompt (SESS-02)", async () => {
      const registry = createChatRegistry();
      const a = registerChat(registry, "a", "sess-A");
      await a.chat.start();
      assert.strictEqual(a.mock.received.sessionNew.length, 0, "no session/new at registration/start");
      await a.chat.prompt("hello");
      assert.strictEqual(a.mock.received.sessionNew.length, 1, "lazy session on first prompt");
      await a.chat.dispose();
    });

    it("close(A) while B streams: B's turn state and timeline are unchanged; the registry no longer lists A", async () => {
      const registry = createChatRegistry();
      const a = registerChat(registry, "a", "sess-A");
      const b = registerChat(registry, "b", "sess-B");
      await a.chat.start();
      await b.chat.start();
      await a.chat.prompt("done");
      await b.chat.prompt("done");
      const bSnapshot = b.chat.snapshot();
      const bTurn = b.chat.state().turn.phase;
      await registry.close("a");
      await settle();
      assert.strictEqual(a.chat.state().lifecycle.phase, "closed");
      assert.deepStrictEqual(registry.all().map((e) => e.chatId), ["b"]);
      assert.deepStrictEqual(b.chat.snapshot(), bSnapshot, "B's timeline untouched by A's close");
      assert.strictEqual(b.chat.state().turn.phase, bTurn);
      await b.chat.dispose();
    });
  });

  describe("switch = snapshot replay with zero RPC (SESS-03, D-02)", () => {
    it("focus(B) then focus(A): each switch replays that chat's full snapshot at its rev; rev <= snapshotRev ops are discarded exactly once", async () => {
      const registry = createChatRegistry();
      const a = registerChat(registry, "a", "sess-A");
      const b = registerChat(registry, "b", "sess-B");
      await a.chat.start();
      await b.chat.start();
      await a.chat.prompt("hello");
      await b.chat.prompt("world");

      let focused: string | undefined;
      const router = createChatOpRouter(() => focused);

      // switch to B
      focused = registry.focus("b")!.chatId;
      const snapB = b.chat.snapshot();
      router.snapshotted("b", snapB.rev);
      assert.ok(snapB.items.length > 0, "B's snapshot carries its full timeline");
      assert.strictEqual(snapB.rev, b.envelopes.length, "snapshot rev equals the emitted op count");
      // an already-rendered op arriving during/after the snapshot is discarded — exactly once, never duplicated
      for (const env of b.envelopes) {
        assert.strictEqual(router.deliver(env), false, `op rev ${env.rev} <= snapshotRev must be discarded`);
      }
      assert.strictEqual(router.deliver(b.envelopes[0]), false, "re-delivery attempt discarded again (no duplicate)");
      // unfocused A ops stay host-side only
      for (const env of a.envelopes) {
        assert.strictEqual(router.deliver(env), false, "unfocused chat op withheld from the webview");
      }
      // a NEW op for B is delivered live
      b.deliver({ sessionId: "sess-B", update: chunk("live after switch") });
      await settle();
      const live = b.envelopes.at(-1)!;
      assert.strictEqual(router.deliver(live), true, "op newer than the snapshot is delivered");

      // switch back to A: full replay of A's timeline, same rules
      focused = registry.focus("a")!.chatId;
      const snapA = a.chat.snapshot();
      router.snapshotted("a", snapA.rev);
      assert.strictEqual(snapA.rev, a.envelopes.length);
      assert.ok(snapA.items.some((i) => i.type === "agent" && String(i.text).includes("from a")));
      for (const env of a.envelopes) {
        assert.strictEqual(router.deliver(env), false);
      }
      await a.chat.dispose();
      await b.chat.dispose();
    });

    it("a chat with an empty timeline switches to an empty view, never a stale one", async () => {
      const registry = createChatRegistry();
      const a = registerChat(registry, "a", "sess-A");
      await a.chat.start();
      const snap = a.chat.snapshot();
      assert.strictEqual(snap.rev, 0);
      assert.deepStrictEqual(snap.items, [], "null/empty snapshot is an empty item list, never stale content");
      await a.chat.dispose();
    });

    // 31-01 (POST-01, D-02): the child leg of the same switch-race bound.
    describe("child rev gating (per chatId + childId)", () => {
      const childEnv = (chatId: string, childId: string, rev: number) => ({ chatId, childId, rev });

      it("deliverChild drops a rev at or below the recorded child snapshot rev", () => {
        let focused: string | undefined = "a";
        const router = createChatOpRouter(() => focused);
        router.snapshottedChild("a", "c1", 7);
        assert.strictEqual(router.deliverChild(childEnv("a", "c1", 7)), false, "equal rev was already rendered");
        assert.strictEqual(router.deliverChild(childEnv("a", "c1", 3)), false, "stale rev is dropped");
        assert.strictEqual(router.deliverChild(childEnv("a", "c1", 8)), true, "newer rev is delivered");
      });

      it("deliverChild delivers when no child snapshot rev was recorded yet, and never for an unfocused chat", () => {
        let focused: string | undefined = "a";
        const router = createChatOpRouter(() => focused);
        assert.strictEqual(router.deliverChild(childEnv("a", "c1", 1)), true, "no recorded rev = nothing rendered yet");
        router.snapshottedChild("a", "c1", 1);
        focused = "b";
        assert.strictEqual(router.deliverChild(childEnv("a", "c1", 2)), false, "unfocused chat's child op is withheld");
        focused = undefined;
        assert.strictEqual(router.deliverChild(childEnv("a", "c1", 2)), false, "no focused chat = withheld");
      });

      it("recording a snapshot for child A never changes child B's decision in the same chat", () => {
        let focused: string | undefined = "a";
        const router = createChatOpRouter(() => focused);
        router.snapshottedChild("a", "c1", 10);
        assert.strictEqual(router.deliverChild(childEnv("a", "c2", 2)), true, "sibling child keeps its own (absent) bound");
        router.snapshottedChild("a", "c2", 2);
        assert.strictEqual(router.deliverChild(childEnv("a", "c2", 2)), false, "sibling bound applies to its own key");
        assert.strictEqual(router.deliverChild(childEnv("a", "c1", 11)), true, "child A is unaffected by child B");
      });

      it("forget(chatId) clears the chat's own rev and every child rev under it, leaving other chats intact", () => {
        let focused: string | undefined = "a";
        const router = createChatOpRouter(() => focused);
        router.snapshotted("a", 5);
        router.snapshottedChild("a", "c1", 5);
        router.snapshottedChild("a", "c2", 5);
        router.snapshottedChild("b", "c1", 5);
        router.forget("a");
        assert.strictEqual(router.revOf("a"), 0, "the chat's own rev bound is cleared");
        assert.strictEqual(router.deliverChild(childEnv("a", "c1", 1)), true, "child c1 under the forgotten chat is cleared");
        assert.strictEqual(router.deliverChild(childEnv("a", "c2", 1)), true, "child c2 under the forgotten chat is cleared");
        focused = "b";
        assert.strictEqual(router.deliverChild(childEnv("b", "c1", 5)), false, "another chat's child bound survives");
        assert.strictEqual(router.deliverChild(childEnv("b", "c1", 6)), true);
      });

      it("root deliver/snapshotted/revOf behaviour is unchanged by the child extension", () => {
        let focused: string | undefined = "a";
        const router = createChatOpRouter(() => focused);
        router.snapshotted("a", 2);
        router.snapshottedChild("a", "c1", 9);
        assert.strictEqual(router.deliver({ chatId: "a", rev: 2, op: { kind: "remove", id: "x" } }), false);
        assert.strictEqual(router.deliver({ chatId: "a", rev: 3, op: { kind: "remove", id: "x" } }), true);
        assert.strictEqual(router.revOf("a"), 2, "the root rev space is untouched by child snapshot revs");
        assert.strictEqual(router.deliverChild(childEnv("a", "c1", 9)), false, "child bound is independent of the root's");
      });
    });
  });

  describe("close split + shutdownAll (D-03, CON-09)", () => {
    it("parallel closes of two chats each complete exactly once; registry empty, focus cleared", async () => {
      const registry = createChatRegistry();
      const a = registerChat(registry, "a", "sess-A");
      const b = registerChat(registry, "b", "sess-B");
      registry.focus("a");
      await Promise.all([registry.close("a"), registry.close("b"), registry.close("a")]);
      await settle();
      assert.strictEqual(a.chat.state().lifecycle.phase, "closed", "A torn down exactly once");
      assert.strictEqual(b.chat.state().lifecycle.phase, "closed", "B torn down exactly once");
      assert.deepStrictEqual(registry.all(), []);
      assert.strictEqual(registry.focused(), undefined);
    });

    it("cancelTurn leaves the chat open; close tears it down (fused stop is gone)", async () => {
      const registry = createChatRegistry();
      const a = registerChat(registry, "a", "sess-A");
      await a.chat.start();
      await a.chat.prompt("hello");
      await cancelCapturedTurn(a.chat);
      assert.notStrictEqual(a.chat.state().lifecycle.phase, "closed", "cancel keeps the chat open");
      await registry.close("a");
      await settle();
      assert.strictEqual(a.chat.state().lifecycle.phase, "closed");
      assert.strictEqual(registry.get("a"), undefined);
      // duplicate close is a no-op, never a second teardown
      await registry.close("a");
      assert.strictEqual(a.chat.state().lifecycle.phase, "closed");
    });

    it("shutdownAll closes every chat in parallel and empties the registry", async () => {
      const registry = createChatRegistry();
      const a = registerChat(registry, "a", "sess-A");
      const b = registerChat(registry, "b", "sess-B");
      await a.chat.start();
      await b.chat.start();
      await registry.shutdownAll(3000);
      assert.strictEqual(a.chat.state().lifecycle.phase, "closed");
      assert.strictEqual(b.chat.state().lifecycle.phase, "closed");
      assert.deepStrictEqual(registry.all(), []);
    });

    it("shutdownAll resolves within the budget even when one chat's close hangs (kill never settles)", async () => {
      const registry = createChatRegistry();
      const hung = chatFixture("hung", "sess-H");
      // The wrapper keeps the fixture's checked force capability; only the
      // ordinary kill is replaced with a promise that never settles.
      const spawn = hung.deps.spawnAgent as (
        agentDefinition: Parameters<ChatAggregateDeps["spawnAgent"]>[0],
        cwd: string,
      ) => SpawnedAgent & { forceKill(): void };
      hung.deps.spawnAgent = (agentDefinition, cwd) => {
        const s = spawn(agentDefinition, cwd);
        return { ...s, kill: () => new Promise<void>(() => {}) };
      };
      registry.register({
        chatId: "hung", agentName: "mock", cwd: "/ws",
        agentDefinition: { command: "mock", args: [] }, deps: hung.deps,
      });
      const ok = registerChat(registry, "ok", "sess-O");
      await registry.get("hung")!.chat.start();
      await ok.chat.start();
      const t0 = Date.now();
      await registry.shutdownAll(25);
      assert.ok(Date.now() - t0 < 2000, "budget caps the wait");
      assert.deepStrictEqual(registry.all(), [], "entries removed regardless");
      assert.strictEqual(ok.chat.state().lifecycle.phase, "closed");
    });
  });
});
