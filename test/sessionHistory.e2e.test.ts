// HIST-08/D-10 (plan 06-02): session/load and session/resume reopen paths
// against SDK mock agents — the two spec §5 races (replay-before-response,
// two-simultaneous-opens), partial-replay rollback, session-gone prune, and
// the resume notice. In-memory SDK pairs only: no real children are spawned,
// so nothing here can leak a process past the mocha exit (AGENTS.md mode).

import assert from "node:assert";
import { client, RequestError, type SessionUpdate, type InitializeResponse } from "@agentclientprotocol/sdk/unstable";
import type { ChildProcess } from "node:child_process";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChatAggregateDeps, OutEnvelope } from "../src/chat/chatTypes.js";
import { createChatRegistry } from "../src/chat/chatRegistry.js";
import { initializeConnection } from "../src/connection/connection.js";
import type { AuthMethodView, InitializeResult } from "../src/connection/initializeTypes.js";
import { isAuthRequired } from "../src/util/errors.js";
import { spawnAgent } from "../src/connection/spawn.js";
import type { SpawnedAgent } from "../src/connection/spawnTypes.js";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";
import { createCapabilityCache } from "../src/discovery/capabilityCache.js";
import { createDiscoveryListing, reduceListingEvent, type DiscoveryDeps, type DiscoveryEvent, type LiveListingState } from "../src/discovery/discoveryListing.js";
import { createHistoryStore } from "../src/chat/historyStore.js";
import type { WorkspaceStateLike } from "../src/discovery/consent.js";
import { createMockAgent, DEFAULT_INITIALIZE_RESPONSE, type MockAgentOverrides } from "./mocks/agent.js";
import type { DiscoveryTarget } from "../src/discovery/discoveryIdentity.js";
import { TEST_CLIENT_VERSION, testV1Peer } from "./support/testInitialize.js";
import { connectMockAgent, mockSpawnedAgent } from "./support/agentFixtures.js";
import { settle } from "./support/serverWaits.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { noopLog } from "../src/util/log.js";

const MOCK_AGENT_DEFINITION: AgentDefinition = { command: "mock", args: [] };
const mockTarget = (cwd = "/ws"): DiscoveryTarget => ({
  agentName: "mock", cwd, generation: 0, launchIdentity: "mock\u0000[]",
});

const SESSION_CAPS: InitializeResponse = {
  ...DEFAULT_INITIALIZE_RESPONSE,
  agentCapabilities: { loadSession: true, sessionCapabilities: { list: {}, resume: {} } },
};
const LIST_CAPS: InitializeResponse = {
  ...DEFAULT_INITIALIZE_RESPONSE,
  agentCapabilities: { sessionCapabilities: { list: {} } },
};
const LOAD_RESUME_CAPS: InitializeResponse = {
  ...DEFAULT_INITIALIZE_RESPONSE,
  agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } },
};

const chunk = (text: string, messageId = "m1"): SessionUpdate =>
  ({ sessionUpdate: "agent_message_chunk", messageId, content: { type: "text", text } }) as SessionUpdate;

const toolCall = (toolCallId: string): SessionUpdate =>
  ({
    sessionUpdate: "tool_call",
    toolCallId,
    title: "run",
    kind: "other",
    status: "in_progress",
    content: [{ type: "content", content: { type: "text", text: "" } }],
  } as unknown as SessionUpdate);

/** Real ChatAggregate + real in-memory SDK pair, session-capable by default. */
function loadFixture(overrides: MockAgentOverrides = {}, initialize = SESSION_CAPS) {
  const envelopes: OutEnvelope[] = [];
  const gone: string[] = [];
  const mock = createMockAgent({ initialize, ...overrides });
  const deps: ChatAggregateDeps = {
    spawnAgent: () => mockSpawnedAgent(),
    createConnection: connectMockAgent(mock, "session-history-test", "raw"),
    initialize: (peer: AcpPeer) => peer.initialize(),
    isAuthIntent: isAuthRequired,
    isAuthRequired,
    onSessionGone: (sessionId) => gone.push(sessionId),
    log: noopLog,
    emit: (e: OutEnvelope) => envelopes.push(e),
    onStateChange: () => {},
  };
  const chat = createChatAggregate({ agentDefinition: { command: "mock", args: [] }, cwd: "/ws", chatId: "c1", deps });
  return { chat, mock, deps, envelopes, gone };
}

describe("sessionHistory e2e (06-02, HIST-08/HIST-05)", () => {
  it("load-replay-before-response race: updates streamed before the loadSession response are applied, not buffered or dropped", async () => {
    const f = loadFixture({
      loadSession: async () => {
        f.mock.emitSessionUpdate("sess-1", chunk("replayed-text"));
        await settle(3);
        return {};
      },
    });
    const pending = f.chat.loadExisting("sess-1");
    await settle(4); // replay frames arrive while the load RPC is still open
    const duringLoad = f.chat.snapshot();
    assert.ok(
      duringLoad.items.some((i) => i.type === "agent" && i.text.includes("replayed-text")),
      "pre-bound owner.sessionId admitted replay before the response resolved",
    );
    await pending;
    const done = f.chat.snapshot();
    assert.ok(done.items.some((i) => i.type === "agent" && i.text.includes("replayed-text")));
    assert.strictEqual(f.chat.state().sessionId, "sess-1");
    assert.strictEqual(f.mock.received.load.length, 1);
    assert.deepStrictEqual(f.mock.received.load[0], { sessionId: "sess-1", cwd: "/ws", mcpServers: [] });
    await f.chat.dispose();
  });

  it("replayed history is not observed activity (E2)", async () => {
    const f = loadFixture({
      loadSession: async () => {
        f.mock.emitSessionUpdate("sess-1", chunk("history only"));
        await settle(3);
        return {};
      },
    });
    await f.chat.loadExisting("sess-1");
    assert.strictEqual(f.chat.state().lastActivityAt, undefined,
      "a load replay never becomes a restore/reload time");
    await f.chat.dispose();
  });

  it("a replayed session_info_update still carries the agent's own updatedAt (E2)", async () => {
    const f = loadFixture({
      loadSession: async () => {
        f.mock.emitSessionUpdate("sess-1", {
          sessionUpdate: "session_info_update",
          title: "Saved title",
          updatedAt: "2026-10-01T10:00:00Z",
        } as SessionUpdate);
        await settle(3);
        return {};
      },
    });
    await f.chat.loadExisting("sess-1");
    assert.strictEqual(f.chat.state().lastActivityAt, Date.parse("2026-10-01T10:00:00Z"),
      "the agent's metadata timestamp is activity, unlike the replay itself");
    await f.chat.dispose();
  });

  it("failed load retains newly identified observations and reports the failure", async () => {
    const f = loadFixture({
      loadSession: async () => {
        f.mock.emitSessionUpdate("sess-1", chunk("half-a-transcript"));
        await settle(2);
        throw new RequestError(-32001, "boom");
      },
    });
    await assert.rejects(() => f.chat.loadExisting("sess-1"), /boom/);
    const items = f.chat.snapshot().items;
    assert.strictEqual(items.length, 2);
    assert.ok(items.some((item) => item.type === "agent" && item.text === "half-a-transcript"));
    assert.strictEqual(items[1]!.type, "notice");
    assert.strictEqual(
      (items[1] as { text: string }).text,
      "Couldn't load this session: boom. Some observed updates may have been retained.",
    );
    assert.strictEqual((items[1] as { tone?: string }).tone, "error");
    await f.chat.dispose();
  });

  it("session-gone: the local history entry is pruned (onSessionGone) and the surfaced copy says so (HIST-05)", async () => {
    const f = loadFixture({
      loadSession: async () => {
        throw new RequestError(-32001, "no such session: gone");
      },
    });
    await assert.rejects(() => f.chat.loadExisting("sess-1"));
    assert.deepStrictEqual(f.gone, ["sess-1"], "history prune hook fired with the session id");
    const items = f.chat.snapshot().items;
    assert.strictEqual(items.length, 1);
    assert.strictEqual(
      (items[0] as { text: string }).text,
      "This session no longer exists on the agent side. It was removed from local history.",
    );
    await f.chat.dispose();
  });

  it("session-gone: a spec-conformant -32002 with the attempted data.sessionId prunes (FIX-12)", async () => {
    const f = loadFixture({
      loadSession: async () => {
        throw new RequestError(-32002, "Resource not found", { sessionId: "sess-1" });
      },
    });
    await assert.rejects(() => f.chat.loadExisting("sess-1"));
    assert.deepStrictEqual(f.gone, ["sess-1"], "history prune hook fired for the attempted session");
    const items = f.chat.snapshot().items;
    assert.strictEqual(items.length, 1);
    assert.strictEqual(
      (items[0] as { text: string }).text,
      "This session no longer exists on the agent side. It was removed from local history.",
    );
    await f.chat.dispose();
  });

  it("no-prune: parameter-shaped wording surfaces the generic notice and retains observed updates (FIX-12, T-27-07)", async () => {
    const f = loadFixture({
      loadSession: async () => {
        f.mock.emitSessionUpdate("sess-1", chunk("half-a-transcript"));
        await settle(2);
        throw new RequestError(-32001, "unknown session option schema");
      },
    });
    await assert.rejects(() => f.chat.loadExisting("sess-1"), /unknown session option schema/);
    assert.deepStrictEqual(f.gone, [], "parameter-shaped wording must never prune local history");
    const items = f.chat.snapshot().items;
    assert.ok(items.some((item) => item.type === "agent" && item.text === "half-a-transcript"));
    const notice = items.find((item) => item.type === "notice") as { text: string };
    assert.match(notice.text, /^Couldn't load this session: unknown session option schema\./);
    await f.chat.dispose();
  });

  it("no-prune: a -32002 naming a different session id is not this session's failure (FIX-12, T-27-06)", async () => {
    const f = loadFixture({
      loadSession: async () => {
        f.mock.emitSessionUpdate("sess-1", chunk("half-a-transcript"));
        await settle(2);
        throw new RequestError(-32002, "Resource not found", { sessionId: "sess-2" });
      },
    });
    await assert.rejects(() => f.chat.loadExisting("sess-1"), /Resource not found/);
    assert.deepStrictEqual(f.gone, [], "a mismatched structured id must not prune the attempted session");
    const items = f.chat.snapshot().items;
    assert.ok(items.some((item) => item.type === "agent" && item.text === "half-a-transcript"));
    const notice = items.find((item) => item.type === "notice") as { text: string };
    assert.match(notice.text, /^Couldn't load this session: Resource not found\./);
    await f.chat.dispose();
  });

  it("no-prune: session-gone prose on a non-RequestError does not prune (FIX-12)", async () => {
    const f = loadFixture({
      loadSession: async () => {
        throw new Error("no such session found");
      },
    });
    await assert.rejects(() => f.chat.loadExisting("sess-1"));
    assert.deepStrictEqual(f.gone, [], "only RequestError shapes are considered");
    await f.chat.dispose();
  });

  it("two simultaneous opens of one session spawn exactly one process: one loadSession, one shared entry", async () => {
    const registry = createChatRegistry();
    const f = loadFixture({ loadSession: () => ({}) });
    const begin = async () => {
      await f.chat.loadExisting("sess-1");
      registry.register({
        chatId: "chat-1", agentName: "mock", cwd: "/ws",
        agentDefinition: { command: "mock", args: [] }, deps: f.deps,
      });
      return registry.get("chat-1")!;
    };
    const [a, b] = await Promise.all([
      registry.reserveBySession("mock", "/ws", "sess-1", begin),
      registry.reserveBySession("mock", "/ws", "sess-1", begin),
    ]);
    assert.strictEqual(a.chatId, b.chatId);
    assert.strictEqual(f.mock.received.load.length, 1, "exactly one session/load hit the agent");
    await a.chat.dispose();
  });

  it("resume starts an empty timeline with the 'Earlier messages unavailable' notice and never expects replay", async () => {
    const f = loadFixture({ resumeSession: () => ({}) });
    await f.chat.resumeExisting("sess-1");
    const items = f.chat.snapshot().items;
    assert.strictEqual(items.length, 1, "resume timeline is the notice row only — replayed frames are not expected");
    const notice = items[0] as { type: string; text: string; tone?: string; subLine?: string };
    assert.strictEqual(notice.text, "⚠ Earlier messages unavailable");
    assert.strictEqual(notice.tone, "warning");
    assert.strictEqual(notice.subLine, "This session resumed without a transcript. The agent still has the context.");
    assert.strictEqual(f.chat.state().sessionId, "sess-1");
    assert.deepStrictEqual(f.mock.received.resume[0], { sessionId: "sess-1", cwd: "/ws", mcpServers: [] });
    await f.chat.dispose();
  });

  it("the load call site gates on THIS connection's capability record: unadvertised load fails visibly (CROSS-06)", async () => {
    const f = loadFixture({ loadSession: () => ({}) }, DEFAULT_INITIALIZE_RESPONSE);
    await assert.rejects(() => f.chat.loadExisting("sess-1"), /session\/load is not advertised/);
    assert.strictEqual(f.mock.received.load.length, 0, "no RPC left the host without the advertisement");
    assert.ok(
      f.chat.snapshot().items.some((i) => i.type === "notice" && i.text.includes("session/load is not advertised")),
      "the fallback is visible, never a silent no-op",
    );
  });

  it("Cancel Load runs the identical rollback with only a 'Load cancelled' notice — no error item", async () => {
    const f = loadFixture({
      // never resolves on its own — a cancellation-aware agent answers the
      // $/cancel_request triggered by the abort with -32800
      loadSession: (_params, signal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(new RequestError(-32800, "cancelled")));
        }),
    });
    const pending = f.chat.loadExisting("sess-1");
    await settle(3);
    f.mock.emitSessionUpdate("sess-1", chunk("partial"));
    await settle(2);
    f.chat.cancelLoad();
    await pending; // cancellation resolves (never rejects)
    const items = f.chat.snapshot().items;
    assert.strictEqual(items.length, 2);
    assert.strictEqual((items[1] as { text: string }).text, "Load cancelled");
    assert.notStrictEqual((items[1] as { tone?: string }).tone, "error");
    await f.chat.dispose();
  });

  it("a successful load closes open runs — replayed tool_call rows never stay running (no phantom rows)", async () => {
    const f = loadFixture({
      loadSession: async () => {
        f.mock.emitSessionUpdate("sess-1", toolCall("tool-1"));
        await settle(2);
        return {};
      },
    });
    await f.chat.loadExisting("sess-1");
    const tools = f.chat.snapshot().items.filter((i) => i.type === "tool") as { status: string }[];
    assert.strictEqual(tools.length, 1);
    assert.notStrictEqual(tools[0]!.status, "running", "replayed tool row settled on success");
    await f.chat.dispose();
  });
});

// --- 06-03 (D-00/D-07): discovery listing fixtures --------------------------

function memoryState2(): WorkspaceStateLike {
  const store = new Map<string, unknown>();
  return { get: (k) => store.get(k), update: (k, v) => void store.set(k, v) };
}

/** In-memory discovery fixture: SDK pair, no real child. Mirrors the
 * extension's initialize seam (initializeConnection → capabilityCache write). */
function discoveryFixture(overrides: MockAgentOverrides = {}, initialize: InitializeResponse = LIST_CAPS) {
  const mock = createMockAgent({ initialize, ...overrides });
  const cache = createCapabilityCache(memoryState2());
  const events: DiscoveryEvent[] = [];
  const closes: number[] = [];
  let spawnCount = 0;
  const deps: DiscoveryDeps = {
    isTrusted: () => true,
    hasConsent: () => true,
    spawnAgent: () => {
      spawnCount += 1;
      return {
        child: {} as ChildProcess,
        mechanism: "posix" as const,
        exited: new Promise<never>(() => {}),
        kill: async () => {},
        // Required force signature ahead of the public contract (28-05).
        forceKill() {},
        onStderrLine: () => {},
        onCrash: () => {},
      } satisfies SpawnedAgent & { forceKill(): void };
    },
    connect: (_child: ChildProcess) => {
      const app = client({ name: "discovery-test" });
      const conn = app.connect(mock.app);
      return { peer: testV1Peer(conn), close: () => { closes.push(1); conn.close(); } };
    },
    initialize: async (_agentName, peer) => {
      const init = await peer.initialize();
      cache.update("mock", init.capabilities); // the D-00 contradiction-rewrite seam
      return init;
    },
    isAuthIntent: isAuthRequired,
    log: noopLog,
    onEvent: (_target, event) => events.push(event),
  };
  const listing = createDiscoveryListing(deps);
  return { listing, mock, cache, events, deps, closes, spawnCount: () => spawnCount };
}

describe("discovery listing (06-03, D-00/D-07/D-10)", () => {
  it("D-00 zero-new-sessions cycle: spawn → initialize → paginate → close → re-list asserts ZERO new sessions on a compliant agent", async () => {
    const f = discoveryFixture({
      listSessions: (params) =>
        params.cursor === undefined
          ? { sessions: [{ sessionId: "s-a", cwd: "/ws", title: "A", updatedAt: "2026-10-01T10:00:00Z" }], nextCursor: "opaque-2" }
          : { sessions: [{ sessionId: "s-b", cwd: "/ws" }] },
    });
    const first = await f.listing.expand(mockTarget(), MOCK_AGENT_DEFINITION);
    assert.strictEqual(first.status, "ok");
    assert.strictEqual(first.rows.length, 1);
    assert.strictEqual(first.nextCursor, "opaque-2");
    const second = await f.listing.loadMore("mock", "/ws");
    assert.strictEqual(second.status, "ok");
    assert.strictEqual(second.nextCursor, null, "missing nextCursor = end (A3)");
    assert.ok(f.events.some((e) => e.type === "complete"), "clean pagination completion event");
    assert.ok(f.closes.length >= 1, "connection closed after pagination completes");
    // Re-list: a second full cycle against the same compliant mock.
    const again = await f.listing.expand(mockTarget(), MOCK_AGENT_DEFINITION);
    assert.strictEqual(again.status, "ok");
    assert.strictEqual(f.mock.received.sessionNew.length, 0, "ZERO session/new requests across both cycles");
    assert.strictEqual(f.mock.createdSessions.length, 0, "ZERO agent-side sessions created across both cycles");
    assert.deepStrictEqual(
      f.mock.received.list.map((p) => p.cursor),
      [undefined, "opaque-2", undefined],
      "cursors are opaque — passed back verbatim, never parsed",
    );
    await f.listing.dispose();
  });

  it("non-compliant session-creating-on-connect agent: the cache contradiction is rewritten and tier-2 degrades to the local store", async () => {
    const f = discoveryFixture({ sessionCreatingOnConnect: true }, LOAD_RESUME_CAPS);
    // Cache pre-seeded from an earlier initialize that DID advertise list.
    f.cache.update("mock", { sessionList: true, loadSession: true, sessionResume: false });
    const out = await f.listing.expand(mockTarget(), MOCK_AGENT_DEFINITION);
    assert.strictEqual(out.status, "error", "the agent that dropped the list advertisement cannot serve the listing");
    assert.strictEqual(f.mock.createdSessions.length, 1, "the non-compliant agent created a session on connect — the side effect the cache must absorb");
    const caps = f.cache.get("mock");
    assert.ok(caps);
    assert.strictEqual(caps.sessionList, false, "fresh initialize rewrote the contradicting cache entry (D-00)");
    assert.strictEqual(caps.loadSession, true);
    assert.ok(f.closes.length >= 1, "the discovery discovery connection was closed");
    await f.listing.dispose();
  });

  it("single-flight (D-07): two concurrent expands of one (agent, cwd) issue exactly one spawn", async () => {
    let releaseInitialize: (() => void) | undefined;
    const f = discoveryFixture({
      initializeFn: () => new Promise((resolve) => { releaseInitialize = () => resolve(LIST_CAPS); }),
    });
    const a = f.listing.expand(mockTarget(), MOCK_AGENT_DEFINITION);
    const b = f.listing.expand(mockTarget(), MOCK_AGENT_DEFINITION);
    await settle(1);
    releaseInitialize?.();
    const [oa, ob] = await Promise.all([a, b]);
    assert.strictEqual(f.spawnCount(), 1, "exactly one spawn for two expands");
    assert.strictEqual(oa.status, "ok");
    assert.strictEqual(ob.status, "ok");
    await f.listing.dispose();
  });

  it("consent and workspace-trust gates run BEFORE spawn (T-6-08/A4)", async () => {
    const f = discoveryFixture();
    const deps = f.deps;
    const unconsented = createDiscoveryListing({ ...deps, hasConsent: () => false });
    assert.deepStrictEqual(
      await unconsented.expand(mockTarget(), MOCK_AGENT_DEFINITION),
      { status: "consent-required" },
    );
    const untrusted = createDiscoveryListing({ ...deps, isTrusted: () => false });
    assert.deepStrictEqual(
      await untrusted.expand(mockTarget(), MOCK_AGENT_DEFINITION),
      { status: "untrusted" },
    );
    assert.strictEqual(f.spawnCount(), 0, "no spawn left the host without consent+trust");
    await unconsented.dispose();
    await untrusted.dispose();
    await f.listing.dispose();
  });

  it("auth-required on session/list keeps the connection for tree-scoped authenticate; a plain error closes it", async () => {
    const f = discoveryFixture({
      listSessions: () => {
        throw new RequestError(-32000, "Authentication required");
      },
    });
    const out = await f.listing.expand(mockTarget(), MOCK_AGENT_DEFINITION);
    assert.strictEqual(out.status, "error");
    assert.strictEqual((out as { authRequired: boolean }).authRequired, true);
    assert.strictEqual(f.closes.length, 0, "auth error keeps the discovery connection open (CON-6)");
    await f.listing.authenticate("mock", "/ws", "mock-auth");
    assert.strictEqual(f.mock.received.authenticate.length, 1, "authenticate ran on the branch's OWN connection — never a chat's");
    await f.listing.dispose();
    assert.ok(f.closes.length >= 1, "dispose closes the auth-parked connection");

    const g = discoveryFixture({
      listSessions: () => {
        throw new RequestError(-32001, "listing exploded");
      },
    });
    const err = await g.listing.expand(mockTarget(), MOCK_AGENT_DEFINITION);
    assert.strictEqual(err.status, "error");
    assert.strictEqual((err as { authRequired: boolean }).authRequired, false);
    assert.ok(g.closes.length >= 1, "a non-auth listing error tears the connection down");
    await g.listing.dispose();
  });

  it("defensive parsing drops malformed SessionInfo rows and invalid timestamps (T-6-07)", async () => {
    const f = discoveryFixture({
      listSessions: () => ({
        sessions: [
          { sessionId: "ok-1", cwd: "/ws", title: "Fine", updatedAt: "2026-10-01T10:00:00Z" },
          { cwd: "/ws" }, // no sessionId — dropped, never guessed
          { sessionId: "ok-2", cwd: "/ws", updatedAt: "not-a-date" },
          { sessionId: "", cwd: "/ws" },
          "garbage",
        ] as never,
      }),
    });
    const out = await f.listing.expand(mockTarget(), MOCK_AGENT_DEFINITION);
    assert.strictEqual(out.status, "ok");
    assert.strictEqual(out.rows.length, 2);
    assert.strictEqual(out.rows[0].lastActiveAt, Date.parse("2026-10-01T10:00:00Z"));
    assert.strictEqual(out.rows[1].lastActiveAt, undefined, "an unparseable timestamp renders suffix-only, not NaN");
    await f.listing.dispose();
  });

  // --- real-child fixtures: tracked termination + the AGENTS.md leak gate ---

  /** A discovery connection whose session/list never answers until aborted —
   * models a pagination stall (T-6-06) over a REAL child process. */
  function realStallFixture(): {
    listing: ReturnType<typeof createDiscoveryListing>;
    spawned: SpawnedAgent;
    events: DiscoveryEvent[];
    isClosed(): boolean;
  } {
    const events: DiscoveryEvent[] = [];
    const spawned = spawnAgent(
      { command: process.execPath, args: ["-e", "process.stdin.resume()"] },
      process.cwd(),
      { baseEnv: process.env },
    );
    try {
      let closed = false;
      const fakeConn = {
        agent: {
          request: (_method: unknown, _params: unknown, opts?: { signal?: AbortSignal }) =>
            new Promise((_resolve, reject) => {
              opts?.signal?.addEventListener("abort", () => reject(new RequestError(-32800, "cancelled")), { once: true });
            }),
        },
      };
      const listing = createDiscoveryListing({
        isTrusted: () => true,
        hasConsent: () => true,
        spawnAgent: () => spawned,
        connect: () => ({ peer: testV1Peer(fakeConn as never), close: () => { closed = true; } }),
        initialize: async () =>
          ({ capabilities: { sessionList: true }, authMethods: [] as AuthMethodView[] }) as InitializeResult,
        isAuthIntent: isAuthRequired,
        log: noopLog,
        onEvent: (_target, event) => events.push(event),
      });
      return { listing, spawned, events, isClosed: () => closed };
    } catch (err) {
      spawned.forceKill();
      throw err;
    }
  }

  it("branch-close cancels the in-flight listing and kills the real child (T-6-06/D-07)", async function () {
    this.timeout(10000);
    const f = realStallFixture();
    try {
      const pending = f.listing.expand(mockTarget(), MOCK_AGENT_DEFINITION);
      await settle(2);
      f.listing.closeBranch("mock", "/ws");
      assert.deepStrictEqual(await pending, { status: "cancelled" });
      assert.ok(f.events.some((e) => e.type === "cancelled"));
      await f.spawned.kill(); // resolves only when the tree is actually retired
      assert.ok(f.isClosed(), "the transport was closed alongside the kill");
    } finally {
      // AGENTS.md: never leak a live stdin-resume child past a failed fixture.
      await f.spawned.kill().catch(() => {});
    }
  });

  it("leak gate: a setup step throwing AFTER spawn kills the child — the suite exits (startReal pattern)", async function () {
    this.timeout(10000);
    const spawned = spawnAgent(
      { command: process.execPath, args: ["-e", "process.stdin.resume()"] },
      process.cwd(),
      { baseEnv: process.env },
    );
    const listing = createDiscoveryListing({
      isTrusted: () => true,
      hasConsent: () => true,
      spawnAgent: () => spawned,
      connect: () => {
        throw new Error("connect failed post-spawn");
      },
      initialize: async () => ({}) as InitializeResult,
      isAuthIntent: isAuthRequired,
      log: noopLog,
      onEvent: () => {},
    });
    try {
      const out = await listing.expand(mockTarget(), MOCK_AGENT_DEFINITION);
      assert.strictEqual(out.status, "error");
      // The discovery service owns tracked termination: the child must die
      // even though setup threw — exited resolving is the leak assertion.
      const info = await Promise.race([
        spawned.exited,
        new Promise((_r, rej) => setTimeout(() => rej(new Error("child leaked past teardown")), 5000)),
      ]);
      assert.ok(info);
    } finally {
      await spawned.kill().catch(() => {});
    }
  });

  it("dispose tears down every open branch", async () => {
    const f = discoveryFixture({
      listSessions: () => ({ sessions: [], nextCursor: "more" }),
    });
    await f.listing.expand(mockTarget(), MOCK_AGENT_DEFINITION);
    assert.strictEqual(f.closes.length, 0, "a pending cursor keeps the connection open");
    await f.listing.dispose();
    assert.ok(f.closes.length >= 1, "dispose closed the pagination-parked connection");
    assert.strictEqual(f.spawnCount(), 1);
  });

  it("reduceListingEvent + reconcile wiring: a clean multi-page sweep appends pages, ends without a cursor, and prunes only then (HIST-04/D-08)", async () => {
    const f = discoveryFixture({
      listSessions: (params) =>
        params.cursor === undefined
          ? { sessions: [{ sessionId: "r-1", cwd: "/ws" }], nextCursor: "page-2" }
          : { sessions: [{ sessionId: "r-2", cwd: "/ws" }] },
    });
    const store = createHistoryStore(memoryState2(), { flushMs: 5 });
    store.upsert({ agentName: "mock", cwd: "/ws", sessionId: "r-1" });
    store.upsert({ agentName: "mock", cwd: "/ws", sessionId: "stale-local" });
    // The extension's host-side reducer + reconcile-on-complete, verbatim.
    let state: LiveListingState = { status: "loading", rows: [], nextCursor: null, error: undefined, loadingMore: false };
    const apply = (event: DiscoveryEvent) => {
      state = reduceListingEvent(state, event);
      if (event.type === "complete") {
        store.reconcile({
          agentName: "mock", cwd: "/ws",
          sessions: state.rows.map((r) => ({ sessionId: r.sessionId })),
          complete: state.nextCursor === null,
          cwdFiltered: true,
          errorFree: state.status !== "error",
        });
      }
    };
    f.deps.onEvent = (_target, event) => apply(event);
    // Rebuild the listing against the patched onEvent — the fixture closure
    // captured the original, so drive a fresh service.
    const listing = createDiscoveryListing(f.deps);
    const out = await listing.expand(mockTarget(), MOCK_AGENT_DEFINITION);
    assert.strictEqual(out.status, "ok");
    assert.equal(state.rows.length, 1, "page 1 appended, cursor pending");
    const more = await listing.loadMore("mock", "/ws");
    assert.strictEqual(more.status, "ok");
    assert.equal(state.rows.length, 2, "pages appended in agent order");
    assert.equal(state.nextCursor, null);
    assert.equal(state.status, "rows");
    assert.deepEqual(
      store.entriesFor("mock", "/ws").map((e) => e.sessionId).sort(),
      ["r-1"],
      "'stale-local' pruned ONLY after the complete, error-free, cwd-filtered sweep (reconcile prunes; it never adds remote rows)",
    );
    await listing.dispose();
  });
});

// --- 06.2-05 (B03/D-01): staged load restoration + failure matrix --------

describe("staged restoration — session history matrix (06.2-05, B03/A01/T03)", () => {
  const LOAD_ONLY: InitializeResponse = {
    ...DEFAULT_INITIALIZE_RESPONSE,
    agentCapabilities: { loadSession: true },
  };

 /** Chat with a retained transcript (one streamed turn on s1) plus a
  * scriptable reconnect restoration. */
  function reconnectFixture(overrides: MockAgentOverrides = {}) {
    const f = loadFixture({
      initialize: LOAD_ONLY,
      prompt: async () => {
        f.mock.emitSessionUpdate("s1", chunk("retained-original", "m1"));
        await settle(1);
        return { stopReason: "end_turn" };
      },
      ...overrides,
    });
    return f;
  }

  const texts = (f: ReturnType<typeof loadFixture>) =>
    f.chat.snapshot().items.filter((i) => i.type === "agent").map((i) => (i as { text: string }).text);

  it("successful staged load REPLACES the retained transcript — replay equivalence, never duplication", async () => {
    const f = reconnectFixture({
      prompt: async () => {
        f.mock.emitSessionUpdate("s1", chunk("retained-original", "m1"));
        await settle(1);
        return { stopReason: "end_turn" };
      },
      loadSession: async () => {
        f.mock.emitSessionUpdate("s1", chunk("replayed-original", "m1"));
        f.mock.emitSessionUpdate("s1", chunk("replayed-extra", "m2"));
        await settle(2);
        return {};
      },
    });
    await f.chat.start();
    await f.chat.prompt("first turn");
    await f.chat.reconnect();
    assert.deepStrictEqual(f.mock.received.load.map((p) => p.sessionId), ["s1"]);
    const joined = texts(f).join("\n");
    assert.ok(!/retained-original/.test(joined), "the retained copy was replaced by the authoritative replay");
    assert.ok(joined.includes("replayed-original") && joined.includes("replayed-extra"));
    assert.strictEqual(joined.match(/replayed-original/g)!.length, 1, "no duplicated replay rows");
    await f.chat.prompt("after restore");
    assert.strictEqual(f.chat.state().sessionId, "s1");
    assert.strictEqual(f.mock.received.sessionNew.length, 1, "no unintended session/new");
    await f.chat.dispose();
  });

  it("failed staged load retains the pre-replay timeline AND title — a replayed meta frame cannot survive the rollback", async () => {
    const f = reconnectFixture({
      loadSession: async () => {
        f.mock.emitSessionUpdate("s1", chunk("half-replay", "m9"));
        f.mock.emitSessionUpdate("s1", {
          sessionUpdate: "session_info_update",
          title: "Replayed Title",
        } as never);
        await settle(2);
        throw new RequestError(-32001, "restore boom");
      },
    });
    await f.chat.start();
    await f.chat.prompt("first turn");
    f.mock.emitSessionUpdate("s1", {
      sessionUpdate: "session_info_update",
      title: "Retained Title",
    } as never);
    await settle(1);
    assert.strictEqual(f.chat.sessionTitle(), "Retained Title");
    await f.chat.reconnect();
    assert.ok(texts(f).join("\n").includes("retained-original"), "retained transcript survived the rollback");
    assert.ok(texts(f).join("\n").includes("half-replay"), "newly identified observation retained");
    assert.strictEqual(f.chat.sessionTitle(), "Retained Title", "replayed title did not survive the failed restoration");
    await assert.rejects(() => f.chat.prompt("after failure"), /restore|reconnect|new chat/i, "explicit recovery blocks the silent fall-through");
    assert.strictEqual(f.mock.received.sessionNew.length, 1);
    await f.chat.dispose();
  });

  it("Cancel Load during restoration: identical rollback, cancelled notice, restore intent retained", async () => {
    const f = reconnectFixture({
      loadSession: (_params, signal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(new RequestError(-32800, "cancelled")), { once: true });
        }),
    });
    await f.chat.start();
    await f.chat.prompt("first turn");
    const reconnecting = f.chat.reconnect();
    await settle(3);
    f.mock.emitSessionUpdate("s1", chunk("partial-restore", "m8"));
    await settle(2);
    f.chat.cancelLoad();
    await reconnecting;
    assert.ok(texts(f).join("\n").includes("retained-original"), "timeline intact after the cancelled restoration");
    assert.ok(texts(f).join("\n").includes("partial-restore"));
    const items = f.chat.snapshot().items as { type: string; text?: string; tone?: string }[];
    const notice = items.find((i) => i.type === "notice" && /restoration cancelled/.test(i.text ?? ""));
    assert.ok(notice, "a distinct restoration-cancelled notice is visible");
    await assert.rejects(() => f.chat.prompt("blocked"), /awaiting restoration|restore/i, "the restore intent is retained, not dropped to provisional");
    assert.strictEqual(f.mock.received.sessionNew.length, 1);
    await f.chat.dispose();
  });

  it("a late session/update after a failed restoration cannot mutate the rolled-back timeline (background isolation)", async () => {
    const f = reconnectFixture({
      loadSession: async () => {
        throw new RequestError(-32001, "gone immediately");
      },
    });
    await f.chat.start();
    await f.chat.prompt("first turn");
    await f.chat.reconnect();
    f.mock.emitSessionUpdate("s1", chunk("late-frame", "m7"));
    await settle(2);
    assert.ok(!texts(f).join("\n").includes("late-frame"), "the unbound owner cannot admit frames for the rejected session");
    await f.chat.dispose();
  });

  it("restore on reconnect: a -32002 naming THIS session prunes through onSessionGone (FIX-12)", async () => {
    const f = reconnectFixture({
      loadSession: async () => {
        throw new RequestError(-32002, "Resource not found", { sessionId: "s1" });
      },
    });
    await f.chat.start();
    await f.chat.prompt("first turn");
    await f.chat.reconnect();
    assert.deepStrictEqual(f.gone, ["s1"], "the restore call site must pass the attempted id and prune");
    const notice = f.chat.snapshot().items.find((i) => i.type === "notice") as { text?: string };
    assert.match(notice.text ?? "", /no longer exists.*removed from local history/);
    await f.chat.dispose();
  });

  it("restore on reconnect: a -32002 naming a DIFFERENT session does not prune (FIX-12)", async () => {
    const f = reconnectFixture({
      loadSession: async () => {
        throw new RequestError(-32002, "Resource not found", { sessionId: "s2" });
      },
    });
    await f.chat.start();
    await f.chat.prompt("first turn");
    await f.chat.reconnect();
    assert.deepStrictEqual(f.gone, [], "a mismatched structured id must not prune the attempted session");
    assert.ok(texts(f).join("\n").includes("retained-original"), "the retained transcript is intact");
    const notice = f.chat.snapshot().items.find((i) => i.type === "notice") as { text?: string };
    assert.match(notice.text ?? "", /^Couldn't restore the previous session: Resource not found\./);
    await f.chat.dispose();
  });
});
