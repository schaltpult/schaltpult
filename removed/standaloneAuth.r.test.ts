// Extracted from ./standaloneAuth.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 46-01 (AUTH-01): the standalone per-chat sign-in flow driven through the
// in-process mock agent. The real aggregate supplies the auth methods, the
// retention predicate and the establishment RPCs; the flow is the unit under
// test. Every assertion is a wire fact (received frames) or a flow projection.

import assert from "node:assert";
import { methods, type InitializeResponse } from "@agentclientprotocol/sdk/unstable";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { OutEnvelope } from "../src/chat/chatTypes.js";
import { isAuthIntent, isAuthRequired } from "../src/util/errors.js";
import {
  createStandaloneAuthFlow,
  type StandaloneAuthHandle,
} from "../src/server/standaloneAuth.js";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";
import { createMockAgent, DEFAULT_INITIALIZE_RESPONSE } from "./mocks/agent.js";
import { TEST_CLIENT_VERSION } from "./support/testInitialize.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { connectMockAgent } from "./support/agentFixtures.js";

const agentDefinition: AgentDefinition = { command: "mock", args: [], displayName: "Mock" };
const CHAT = "chat-1";

type Mock = ReturnType<typeof createMockAgent>;
type Chat = ReturnType<typeof createChatAggregate>;

const settle = () => new Promise((resolve) => setImmediate(resolve));
async function settleAll() {
  for (let i = 0; i < 8; i++) await settle();
}

type FixtureOptions = {
  /** Overrides the aggregate's authenticate (deferred-settlement fixtures). */
  authenticate?: (methodId: string) => Promise<void>;
};

type Fixture = {
  chat: Chat;
  flow: ReturnType<typeof createStandaloneAuthFlow>;
  mock: Mock;
  spawned: ReturnType<typeof fakeSpawned>;
  /** Every retryEstablishment invocation, with its `auto` flag. */
  retries: Array<boolean | undefined>;
  /** Lifecycle events the flow applied to the chat (REVIEW CR-01). */
  authEvents: Array<{ type: string }>;
  /** Flow projections in order (undefined = retired). */
  events: Array<{ state: string | undefined; failure: string | undefined }>;
  notify(error: unknown): void;
};

function makeFixture(mock: Mock, options: FixtureOptions = {}): Fixture {
  const spawned = fakeSpawned();
  const envelopes: OutEnvelope[] = [];
  const retries: Array<boolean | undefined> = [];
  const authEvents: Fixture["authEvents"] = [];
  const events: Fixture["events"] = [];
  let flow!: ReturnType<typeof createStandaloneAuthFlow>;

  const handleFor = (chat: Chat): StandaloneAuthHandle => ({
    chatId: CHAT,
    agentDefinition,
    cwd: "/ws",
    get authMethods() {
      return chat.authMethods();
    },
    applyAuthEvent: (event) => { authEvents.push({ type: event.type }); },
    authenticate: options.authenticate ?? ((methodId) => chat.authenticate(methodId)),
    retryEstablishment: (auto) => {
      retries.push(auto);
      return chat.retryEstablishment(auto);
    },
    retainedEstablishment: () => chat.retainedEstablishment(),
  });

  const deps = {
    spawnAgent: () => spawned,
    createConnection: connectMockAgent(mock, "test", "cancelled"),
    initialize: (peer: AcpPeer) => peer.initialize(),
    isAuthIntent,
    log: () => {},
    emit: (envelope: OutEnvelope) => envelopes.push(envelope),
    onStateChange: () => {},
  };

  const chat = createChatAggregate({
    agentDefinition,
    cwd: "/ws",
    chatId: CHAT,
    deps: {
      ...deps,
      onRpcError: (error: unknown) => flow.notifyRpcError(handleFor(chat), error),
    },
  });

  flow = createStandaloneAuthFlow({ isAuthIntent, log: () => {} });
  flow.subscribe((_chatId, description) => {
    events.push({ state: description?.state, failure: description?.failure });
  });

  return {
    chat,
    flow,
    mock,
    spawned,
    retries,
    authEvents,
    events,
    notify: (error) => flow.notifyRpcError(handleFor(chat), error),
  };
}
const loadCaps = {
  ...DEFAULT_INITIALIZE_RESPONSE,
  agentCapabilities: { loadSession: true },
} as InitializeResponse;

describe("standalone auth flow (46-01)", () => {

  it("terminal-only advertisement is manual-waiting: zero authenticate, terminal picks refused", async () => {
    const mock = createMockAgent({
      auth: {
        methods: [{ id: "terminal-login", name: "Terminal login", type: "terminal", args: ["--login"], env: { L: "1" } }],
        gated: ["session/new"],
      },
    });
    const f = makeFixture(mock);
    await f.chat.start();

    await assert.rejects(() => f.chat.prompt("hello"), (e: unknown) => isAuthRequired(e));
    await settleAll();

    assert.strictEqual(f.flow.state(CHAT), "manual-waiting");
    assert.deepStrictEqual(f.flow.describe(CHAT)?.methodIds, [], "no selectable method ids");
    assert.strictEqual(f.flow.pick(CHAT, "terminal-login"), false, "terminal id refused by pick");
    assert.strictEqual(mock.received.authenticate.length, 0, "MUST NOT authenticate a terminal method");
    assert.notStrictEqual(f.chat.state().lifecycle.phase, "closed");
    await f.chat.close();
  });

  it("mixed methods: only agent ids are selectable; a terminal pick is refused before any call", async () => {
    const mock = createMockAgent({
      auth: {
        methods: [
          { id: "agent-one", name: "Agent one" },
          { id: "agent-two", name: "Agent two" },
          { id: "terminal-login", name: "Terminal login", type: "terminal" },
        ],
        gated: ["session/new"],
      },
    });
    const f = makeFixture(mock);
    await f.chat.start();

    await assert.rejects(() => f.chat.prompt("hello"), (e: unknown) => isAuthRequired(e));
    await settleAll();

    assert.strictEqual(f.flow.state(CHAT), "waiting-pick", "two agent methods wait for an explicit pick");
    assert.deepStrictEqual(f.flow.describe(CHAT)?.methodIds, ["agent-one", "agent-two"], "terminal id is not selectable");
    assert.strictEqual(f.flow.pick(CHAT, "terminal-login"), false);
    assert.strictEqual(mock.received.authenticate.length, 0, "a refused pick issues no authenticate");
    assert.strictEqual(f.flow.pick(CHAT, "agent-one"), true);
    await settleAll();
    assert.deepStrictEqual(mock.received.authenticate, [{ methodId: "agent-one" }]);
    assert.strictEqual(f.flow.state(CHAT), undefined, "success retires the flow");
    await f.chat.close();
  });
  const terminalMethods = [
    {
      id: "terminal-login",
      name: "Terminal login",
      type: "terminal" as const,
      description: "Sign in in your terminal",
      args: ["--login"],
      env: { T: "1" },
    },
  ];

  it("terminal-only guidance offers no retry action when no establishment is retained", async () => {
    const mock = createMockAgent({ auth: { methods: terminalMethods, gated: ["session/new"] } });
    const f = makeFixture(mock);
    await f.chat.start();
    await assert.rejects(() => f.chat.prompt("hello"), (e: unknown) => isAuthRequired(e));
    await settleAll();

    assert.strictEqual(f.chat.retainedEstablishment(), false);
    assert.strictEqual(f.flow.describe(CHAT)?.retainedEstablishment, false, "the card offers no retry");
    assert.strictEqual(f.flow.retry(CHAT), "no-retained-establishment");
    assert.deepStrictEqual(f.retries, [], "a refused retry never calls the aggregate");
    await f.chat.close();
  });
});
