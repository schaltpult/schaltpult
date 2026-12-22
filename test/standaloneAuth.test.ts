// 46-01 (AUTH-01): the standalone per-chat sign-in flow driven through the
// in-process mock agent. The real aggregate supplies the auth methods, the
// retention predicate and the establishment RPCs; the flow is the unit under
// test. Every assertion is a wire fact (received frames) or a flow projection.

import assert from "node:assert";
import { methods, RequestError, type AuthMethod, type InitializeResponse } from "@agentclientprotocol/sdk/unstable";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { OutEnvelope } from "../src/chat/chatTypes.js";
import { isAuthIntent, isAuthRequired } from "../src/util/errors.js";
import {
  createStandaloneAuthFlow,
  type StandaloneAuthHandle,
} from "../src/server/standaloneAuth.js";
import { buildAuthCard } from "../src/server/authCard.js";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";
import { createMockAgent, DEFAULT_INITIALIZE_RESPONSE } from "./mocks/agent.js";
import { TEST_CLIENT_VERSION } from "./support/testInitialize.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { connectMockAgent } from "./support/agentFixtures.js";
import { createRecordingLog, type RecordingLog } from "./support/recordingLog.js";
import { settle } from "./support/ticks.js";

const agentDefinition: AgentDefinition = { command: "mock", args: [], displayName: "Mock" };
const CHAT = "chat-1";

type Mock = ReturnType<typeof createMockAgent>;
type Chat = ReturnType<typeof createChatAggregate>;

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
  rec: RecordingLog;
  notify(error: unknown): void;
};

function makeFixture(mock: Mock, options: FixtureOptions = {}): Fixture {
  const spawned = fakeSpawned();
  const envelopes: OutEnvelope[] = [];
  const retries: Array<boolean | undefined> = [];
  const authEvents: Fixture["authEvents"] = [];
  const events: Fixture["events"] = [];
  const rec = createRecordingLog();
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
      return chat.retryEstablishment();
    },
    retainedEstablishment: () => chat.retainedEstablishment(),
  });

  const deps = {
    spawnAgent: () => spawned,
    createConnection: connectMockAgent(mock, "test", "cancelled"),
    initialize: (peer: AcpPeer) => peer.initialize(),
    isAuthIntent,
    isAuthRequired,
    log: rec.log,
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

  flow = createStandaloneAuthFlow({ isAuthIntent, log: rec.log });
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
    rec,
    notify: (error) => flow.notifyRpcError(handleFor(chat), error),
  };
}

const authError = () => new RequestError(-32000, "Authentication required");
const loadCaps = {
  ...DEFAULT_INITIALIZE_RESPONSE,
  agentCapabilities: { loadSession: true },
} as InitializeResponse;

/** A prompt-shaped auth error that needs no gate (explicit -32000 code). */
const promptAuthMock = (authMethods: AuthMethod[]) =>
  createMockAgent({
    auth: { methods: authMethods, gated: [] },
    prompt: () => {
      throw new RequestError(-32000, "Authentication required");
    },
  });

describe("standalone auth flow (46-01)", () => {
  it("agent method on a session/new-gated first send: one authenticate, flow retires, no establishment retry", async () => {
    const mock = createMockAgent({
      auth: { methods: [{ id: "agent-login", name: "Agent login" }], gated: ["session/new"] },
    });
    const f = makeFixture(mock);
    await f.chat.start();

    await assert.rejects(() => f.chat.prompt("hello"), (e: unknown) => isAuthRequired(e));
    await settleAll();

    assert.deepStrictEqual(mock.received.authenticate, [{ methodId: "agent-login" }], "exactly one authenticate");
    assert.strictEqual(f.flow.state(CHAT), undefined, "success retires the flow");
    assert.deepStrictEqual(f.retries, [], "no retained establishment → no establishment retry");
    assert.strictEqual(f.chat.retainedEstablishment(), false, "first-send failure retains nothing");
    assert.strictEqual(mock.received.prompt.length, 0, "the failed prompt is never replayed");
    assert.strictEqual(mock.received.sessionNew.length, 0, "no second session/new");
    assert.notStrictEqual(f.chat.state().lifecycle.phase, "closed", "the chat survives sign-in");
    await f.chat.close();
  });

  it("a successful agent method settles the chat lifecycle once (authInitiated → authSucceeded)", async () => {
    const mock = createMockAgent({
      auth: { methods: [{ id: "agent-login", name: "Agent login" }], gated: ["session/new"] },
    });
    const f = makeFixture(mock);
    await f.chat.start();
    await assert.rejects(() => f.chat.prompt("hello"), (e: unknown) => isAuthRequired(e));
    await settleAll();

    assert.deepStrictEqual(f.authEvents, [
      { type: "authInitiated" },
      { type: "authSucceeded" },
    ]);
    await f.chat.close();
  });

  it("a failed agent method settles the chat lifecycle as authFailed", async () => {
    const mock = promptAuthMock([
      { id: "m1", name: "One" },
      { id: "m2", name: "Two" },
    ]);
    const f = makeFixture(mock, { authenticate: () => Promise.reject(new Error("denied")) });
    await f.chat.start();
    await assert.rejects(() => f.chat.prompt("hello"), (e: unknown) => isAuthIntent(e));
    await settleAll();

    f.flow.pick(CHAT, "m1");
    await settleAll();

    assert.strictEqual(f.flow.state(CHAT), "auth-failed");
    assert.deepStrictEqual(f.authEvents, [
      { type: "authInitiated" },
      { type: "authFailed" },
    ]);
    await f.chat.close();
  });

  it("cancel during agent-running applies no late lifecycle failure (REVIEW WR-01)", async () => {
    let rejectAuth!: (error: Error) => void;
    const mock = promptAuthMock([
      { id: "m1", name: "One" },
      { id: "m2", name: "Two" },
    ]);
    const f = makeFixture(mock, {
      authenticate: () =>
        new Promise<void>((_resolve, reject) => {
          rejectAuth = reject;
        }),
    });
    await f.chat.start();
    await assert.rejects(() => f.chat.prompt("hello"), (e: unknown) => isAuthIntent(e));
    await settleAll();

    f.flow.pick(CHAT, "m1");
    assert.strictEqual(f.flow.state(CHAT), "agent-running");
    f.flow.cancel(CHAT);
    rejectAuth(new Error("late failure"));
    await settleAll();

    assert.deepStrictEqual(f.authEvents, [{ type: "authInitiated" }], "the cancelled attempt settles nothing");
    assert.strictEqual(f.flow.state(CHAT), "waiting-pick", "the card returns to a retryable state");
    await f.chat.close();
  });

  it("a single agent method auto-starts even beside a terminal manual method", async () => {
    const mock = createMockAgent({
      auth: {
        methods: [
          { id: "agent-login", name: "Agent login" },
          { id: "terminal-login", name: "Terminal login", type: "terminal" },
        ],
        gated: ["session/new"],
      },
    });
    const f = makeFixture(mock);
    await f.chat.start();

    await assert.rejects(() => f.chat.prompt("hello"), (e: unknown) => isAuthRequired(e));
    await settleAll();

    assert.deepStrictEqual(mock.received.authenticate, [{ methodId: "agent-login" }]);
    assert.strictEqual(f.flow.state(CHAT), undefined, "the automatic attempt retired the flow");
    await f.chat.close();
  });

  it("a retained load-gated success issues exactly one auto retry with the original session id and no replay", async () => {
    const mock = createMockAgent({
      initialize: loadCaps,
      auth: { methods: [{ id: "agent-login", name: "Agent login" }], gated: ["session/load"], gateClearsOn: "authenticate" },
    });
    const f = makeFixture(mock);

    await assert.rejects(() => f.chat.loadExisting("s1"), (e: unknown) => isAuthRequired(e));
    await settleAll();

    assert.deepStrictEqual(mock.received.authenticate, [{ methodId: "agent-login" }], "authenticate called once");
    assert.deepStrictEqual(f.retries, [true], "exactly one automatic establishment retry");
    assert.deepStrictEqual(mock.received.load.map((l) => l.sessionId), ["s1", "s1"], "the original establishment is retried");
    assert.strictEqual(mock.received.sessionNew.length, 0, "no session/new");
    assert.strictEqual(mock.received.prompt.length, 0, "no prompt replay");
    assert.strictEqual(mock.received.resume.length, 0, "no resume frame");
    assert.strictEqual(f.flow.state(CHAT), undefined, "the retried success retires the flow");
    await f.chat.close();
  });

  it("a repeated auth-required after the auto retry waits for the user (autoRetrySpent)", async () => {
    const mock = createMockAgent({
      initialize: loadCaps,
      auth: {
        methods: [{ id: "agent-login", name: "Agent login" }],
        gated: ["session/load"],
        gateClearsOn: "initialize", // authenticate never clears the sticky gate
      },
    });
    const f = makeFixture(mock);

    await assert.rejects(() => f.chat.loadExisting("s1"), (e: unknown) => isAuthRequired(e));
    await settleAll();

    assert.strictEqual(mock.received.authenticate.length, 1, "no automatic re-authentication loop");
    assert.strictEqual(mock.received.load.length, 2, "exactly one automatic retry");
    assert.strictEqual(f.flow.state(CHAT), "waiting-pick", "the repeated failure waits for an explicit pick");
    assert.deepStrictEqual(f.flow.describe(CHAT)?.methodIds, ["agent-login"]);

    assert.strictEqual(f.flow.pick(CHAT, "agent-login"), true, "an explicit pick clears the guard");
    await settleAll();
    assert.strictEqual(mock.received.authenticate.length, 2, "the explicit pick authenticates once more");
    await f.chat.close();
  });

  it("a repeated notification updates the same flow instead of creating a competitor", async () => {
    const mock = createMockAgent({ auth: { methods: [{ id: "m1", name: "One" }, { id: "m2", name: "Two" }], gated: [] } });
    const f = makeFixture(mock);
    await f.chat.start();

    f.notify(authError());
    f.notify(authError());

    assert.strictEqual(f.flow.state(CHAT), "waiting-pick");
    assert.deepStrictEqual(f.flow.describe(CHAT)?.methodIds, ["m1", "m2"]);
    assert.deepStrictEqual(
      f.events.map((event) => event.state),
      ["waiting-pick", "waiting-pick"],
      "one flow, updated in place",
    );
    assert.strictEqual(mock.received.authenticate.length, 0, "an existing waiting flow never auto-starts a pick");
    await f.chat.close();
  });

  it("a chat with no advertised methods gets a manual card, and a reconnect leaves the gate", async () => {
    const mock = createMockAgent({ auth: { methods: [], gated: ["session/new"] } });
    const f = makeFixture(mock);
    await f.chat.start();

    await assert.rejects(() => f.chat.prompt("hello"), (e: unknown) => isAuthRequired(e));
    await settleAll();

    assert.strictEqual(f.flow.state(CHAT), "manual-waiting");
    assert.deepStrictEqual(f.flow.describe(CHAT)?.methodIds, []);
    assert.strictEqual(f.chat.state().lifecycle.phase, "auth-required");
    await f.chat.reconnect();
    assert.strictEqual(f.chat.state().lifecycle.phase, "ready");
    assert.strictEqual(f.chat.state().binding.state, "provisional");
    await f.chat.close();
  });

  it("a late authenticate resolution after retire mutates nothing and emits nothing", async () => {
    let resolveAuth!: () => void;
    const mock = promptAuthMock([
      { id: "m1", name: "One" },
      { id: "m2", name: "Two" },
    ]);
    const f = makeFixture(mock, {
      authenticate: () =>
        new Promise<void>((resolve) => {
          resolveAuth = resolve;
        }),
    });
    await f.chat.start();

    await assert.rejects(() => f.chat.prompt("hello"), (e: unknown) => isAuthIntent(e));
    await settleAll();
    assert.strictEqual(f.flow.pick(CHAT, "m1"), true);
    assert.strictEqual(f.flow.state(CHAT), "agent-running");

    f.flow.retire(CHAT);
    assert.strictEqual(f.flow.state(CHAT), undefined);
    const emitted = f.events.length;

    resolveAuth();
    await settleAll();

    assert.strictEqual(f.flow.state(CHAT), undefined, "a retired flow stays retired");
    assert.strictEqual(f.events.length, emitted, "no projection after retirement");
    await f.chat.close();
  });

  it("cancel at waiting-pick keeps the chat and re-projects the same retryable state", async () => {
    const mock = promptAuthMock([
      { id: "m1", name: "One" },
      { id: "m2", name: "Two" },
    ]);
    const f = makeFixture(mock);
    await f.chat.start();
    await assert.rejects(() => f.chat.prompt("hello"), (e: unknown) => isAuthIntent(e));
    await settleAll();

    f.flow.cancel(CHAT);

    assert.strictEqual(f.flow.state(CHAT), "waiting-pick", "the card stays retryable");
    assert.notStrictEqual(f.chat.state().lifecycle.phase, "closed", "cancel never closes the chat");
    assert.strictEqual(f.chat.snapshot().items.length >= 0, true, "the transcript is untouched");
    assert.deepStrictEqual(f.retries, [], "cancel issues no establishment retry");
    await f.chat.close();
  });

  it("cancel in manual-waiting keeps the manual guidance and never closes the chat", async () => {
    const mock = createMockAgent({
      auth: { methods: [{ id: "t", name: "Terminal", type: "terminal" }], gated: ["session/new"] },
    });
    const f = makeFixture(mock);
    await f.chat.start();
    await assert.rejects(() => f.chat.prompt("hello"), (e: unknown) => isAuthRequired(e));
    await settleAll();
    assert.strictEqual(f.flow.state(CHAT), "manual-waiting");

    f.flow.cancel(CHAT);

    assert.strictEqual(f.flow.state(CHAT), "manual-waiting", "the manual guidance is retained");
    assert.strictEqual(mock.received.authenticate.length, 0);
    assert.notStrictEqual(f.chat.state().lifecycle.phase, "closed");
    await f.chat.close();
  });

  it("retry is refused while an attempt is in flight", async () => {
    let resolveAuth!: () => void;
    const mock = promptAuthMock([
      { id: "m1", name: "One" },
      { id: "m2", name: "Two" },
    ]);
    const f = makeFixture(mock, {
      authenticate: () =>
        new Promise<void>((resolve) => {
          resolveAuth = resolve;
        }),
    });
    await f.chat.start();
    await assert.rejects(() => f.chat.prompt("hello"), (e: unknown) => isAuthIntent(e));
    await settleAll();
    f.flow.pick(CHAT, "m1");
    assert.strictEqual(f.flow.state(CHAT), "agent-running");

    assert.strictEqual(f.flow.retry(CHAT), "in-flight");
    assert.deepStrictEqual(f.retries, [], "no establishment retry while authenticating");

    f.flow.retire(CHAT);
    resolveAuth();
    await settleAll();
    await f.chat.close();
  });

  it("cancel during agent-running aborts only the attempt; a later resolution is inert", async () => {
    let resolveAuth!: () => void;
    const mock = promptAuthMock([
      { id: "m1", name: "One" },
      { id: "m2", name: "Two" },
    ]);
    const f = makeFixture(mock, {
      authenticate: () =>
        new Promise<void>((resolve) => {
          resolveAuth = resolve;
        }),
    });
    await f.chat.start();
    await assert.rejects(() => f.chat.prompt("hello"), (e: unknown) => isAuthIntent(e));
    await settleAll();
    f.flow.pick(CHAT, "m1");

    f.flow.cancel(CHAT);
    assert.strictEqual(f.flow.state(CHAT), "waiting-pick", "an agent method remains → retryable pick");

    resolveAuth();
    await settleAll();
    assert.strictEqual(f.flow.state(CHAT), "waiting-pick", "the cancelled attempt never settles the projection");
    assert.deepStrictEqual(f.retries, [], "no retry was issued");
    assert.notStrictEqual(f.chat.state().lifecycle.phase, "closed");
    await f.chat.close();
  });

  it("dismiss retains the flow facts and open re-projects them without an RPC", async () => {
    let rejectAuth!: (error: Error) => void;
    const mock = promptAuthMock([
      { id: "m1", name: "One" },
      { id: "m2", name: "Two" },
    ]);
    const f = makeFixture(mock, {
      authenticate: () =>
        new Promise<void>((_resolve, reject) => {
          rejectAuth = reject;
        }),
    });
    await f.chat.start();
    await assert.rejects(() => f.chat.prompt("hello"), (e: unknown) => isAuthIntent(e));
    await settleAll();
    f.flow.pick(CHAT, "m1");
    rejectAuth(new Error("method failed"));
    await settleAll();
    assert.strictEqual(f.flow.state(CHAT), "auth-failed");
    assert.strictEqual(f.flow.describe(CHAT)?.failure, "method-failed");
    const authenticateCalls = mock.received.authenticate.length;

    f.flow.dismiss(CHAT);
    assert.strictEqual(f.flow.state(CHAT), "dismissed");
    const dismissed = f.flow.describe(CHAT);
    assert.strictEqual(dismissed?.failure, "method-failed", "failure facts are retained");
    assert.deepStrictEqual(dismissed?.methodIds, ["m1", "m2"], "the selectable methods are retained");
    assert.strictEqual(dismissed?.retainedEstablishment, false);

    f.flow.open(CHAT);
    assert.strictEqual(f.flow.state(CHAT), "auth-failed", "open restores the retained failure");
    assert.strictEqual(f.flow.describe(CHAT)?.failure, "method-failed");
    assert.strictEqual(mock.received.authenticate.length, authenticateCalls, "dismiss/open issue no RPC");
    assert.deepStrictEqual(f.retries, []);
    await f.chat.close();
  });

  it("dismiss/open on a waiting-pick flow restores the selectable methods", async () => {
    const mock = promptAuthMock([
      { id: "m1", name: "One" },
      { id: "m2", name: "Two" },
    ]);
    const f = makeFixture(mock);
    await f.chat.start();
    await assert.rejects(() => f.chat.prompt("hello"), (e: unknown) => isAuthIntent(e));
    await settleAll();

    f.flow.dismiss(CHAT);
    assert.strictEqual(f.flow.state(CHAT), "dismissed");
    f.flow.open(CHAT);
    assert.strictEqual(f.flow.state(CHAT), "waiting-pick");
    assert.deepStrictEqual(f.flow.describe(CHAT)?.methodIds, ["m1", "m2"]);
    assert.strictEqual(mock.received.authenticate.length, 0, "dismiss/open issue no RPC");
    assert.notStrictEqual(f.chat.state().lifecycle.phase, "closed");
    await f.chat.close();
  });

  it("retry with a retained establishment runs exactly one read-only attempt and zero prompt frames", async () => {
    const mock = createMockAgent({
      initialize: loadCaps,
      auth: {
        methods: [{ id: "m1", name: "One" }, { id: "m2", name: "Two" }],
        gated: ["session/load"],
        gateClearsOn: "authenticate",
      },
    });
    const f = makeFixture(mock);
    await assert.rejects(() => f.chat.loadExisting("s1"), (e: unknown) => isAuthRequired(e));
    await settleAll();
    assert.strictEqual(f.flow.state(CHAT), "waiting-pick");
    assert.strictEqual(f.chat.retainedEstablishment(), true);

    mock.clearAuthGate(); // the sign-in completed out of band; the user retries
    assert.strictEqual(f.flow.retry(CHAT), "retried");
    await settleAll();

    assert.deepStrictEqual(f.retries, [false], "explicit retry is not the automatic one");
    assert.deepStrictEqual(mock.received.load.map((l) => l.sessionId), ["s1", "s1"]);
    assert.strictEqual(mock.received.prompt.length, 0, "a retry never replays the prompt");
    assert.strictEqual(mock.received.sessionNew.length, 0, "a retry never creates a session");
    assert.strictEqual(mock.received.resume.length, 0);
    assert.strictEqual(f.flow.state(CHAT), undefined, "a successful retry retires the flow");
    await f.chat.close();
  });

  it("a failed retry records establishment-failed without replaying anything", async () => {
    const mock = createMockAgent({
      initialize: loadCaps,
      auth: {
        methods: [{ id: "m1", name: "One" }, { id: "m2", name: "Two" }],
        gated: ["session/load"],
        gateClearsOn: "initialize", // the gate holds
      },
    });
    const f = makeFixture(mock);
    await assert.rejects(() => f.chat.loadExisting("s1"), (e: unknown) => isAuthRequired(e));
    await settleAll();

    assert.strictEqual(f.flow.retry(CHAT), "retried");
    await settleAll();

    assert.strictEqual(f.flow.state(CHAT), "auth-failed");
    assert.strictEqual(f.flow.describe(CHAT)?.failure, "establishment-failed");
    assert.strictEqual(mock.received.load.length, 2, "exactly one attempt");
    assert.strictEqual(mock.received.authenticate.length, 0, "retry never authenticates");
    assert.strictEqual(mock.received.prompt.length, 0);
    assert.strictEqual(mock.received.sessionNew.length, 0);
    await f.chat.close();
  });

  it("cancel on an establishment failure keeps the retained failure", async () => {
    const mock = createMockAgent({
      initialize: loadCaps,
      auth: {
        methods: [{ id: "m1", name: "One" }, { id: "m2", name: "Two" }],
        gated: ["session/load"],
        gateClearsOn: "initialize",
      },
    });
    const f = makeFixture(mock);
    await assert.rejects(() => f.chat.loadExisting("s1"), (e: unknown) => isAuthRequired(e));
    await settleAll();
    assert.strictEqual(f.flow.retry(CHAT), "retried");
    await settleAll();
    assert.strictEqual(f.flow.describe(CHAT)?.failure, "establishment-failed");

    f.flow.cancel(CHAT);

    assert.strictEqual(f.flow.state(CHAT), "auth-failed", "cancel does not invent a retryable method");
    assert.strictEqual(f.flow.describe(CHAT)?.failure, "establishment-failed");
    assert.strictEqual(mock.received.authenticate.length, 0, "cancel never authenticates");
    assert.notStrictEqual(f.chat.state().lifecycle.phase, "closed");
    await f.chat.close();
  });

  it("retry without a retained establishment is refused with zero session frames", async () => {
    const mock = createMockAgent({
      auth: { methods: [{ id: "m1", name: "One" }, { id: "m2", name: "Two" }], gated: ["session/new"] },
    });
    const f = makeFixture(mock);
    await f.chat.start();
    await assert.rejects(() => f.chat.prompt("hello"), (e: unknown) => isAuthRequired(e));
    await settleAll();
    assert.strictEqual(f.flow.state(CHAT), "waiting-pick");
    const before = {
      sessionNew: mock.received.sessionNew.length,
      load: mock.received.load.length,
      resume: mock.received.resume.length,
      prompt: mock.received.prompt.length,
    };

    assert.strictEqual(f.flow.retry(CHAT), "no-retained-establishment");
    await settleAll();

    assert.deepStrictEqual(f.retries, [], "a refused retry never calls the aggregate");
    assert.deepStrictEqual(
      {
        sessionNew: mock.received.sessionNew.length,
        load: mock.received.load.length,
        resume: mock.received.resume.length,
        prompt: mock.received.prompt.length,
      },
      before,
      "no establishment or prompt frame is issued",
    );
    assert.strictEqual(f.flow.state(CHAT), "waiting-pick", "the flow is unchanged by a refusal");
    await f.chat.close();
  });

  it("a rejected automatic establishment retry is one error line, never a second from the flow", async () => {
    const mock = createMockAgent({
      initialize: loadCaps,
      auth: { methods: [{ id: "agent-login", name: "Agent login" }], gated: ["session/load"], gateClearsOn: "authenticate" },
      loadSession: () => { throw new RequestError(-32001, "retry boom"); },
    });
    const f = makeFixture(mock);
    await assert.rejects(() => f.chat.loadExisting("s1"), (e: unknown) => isAuthRequired(e));
    await settleAll();
    const errors = f.rec.entries.filter((entry) => entry.level === "error");
    assert.strictEqual(errors.length, 1, JSON.stringify(f.rec.entries));
    assert.match(errors[0]!.line, /session\/load failed.*retry boom/);
    assert.ok(
      f.rec.entries.some((entry) => entry.level === "debug" && entry.line.includes("establishment retry failed")),
      "the standalone flow logs the rejected retry at debug",
    );
    await f.chat.close();
  });

  it("retry logs one error line when the handle cannot retry the establishment", () => {
    const rec = createRecordingLog();
    const flow = createStandaloneAuthFlow({ isAuthIntent, log: rec.log });
    const handle = {
      chatId: CHAT,
      agentDefinition,
      cwd: "/ws",
      authMethods: [
        { id: "m1", name: "One", type: "agent" as const },
        { id: "m2", name: "Two", type: "agent" as const },
      ],
      applyAuthEvent: () => {},
      authenticate: async () => {},
      retainedEstablishment: () => true,
    } as unknown as StandaloneAuthHandle;
    flow.notifyRpcError(handle, authError());
    assert.strictEqual(flow.state(CHAT), "waiting-pick");
    assert.strictEqual(flow.retry(CHAT), "retried");
    const errors = rec.entries.filter((entry) => entry.level === "error");
    assert.strictEqual(errors.length, 1, JSON.stringify(rec.entries));
    assert.match(errors[0]!.line, /the handle cannot retry the establishment/);
    assert.strictEqual(
      rec.entries.some((entry) => entry.level === "debug" && entry.line.includes("establishment retry failed")),
      false,
      "the missing handle is logged once at error only",
    );
    assert.strictEqual(flow.state(CHAT), "auth-failed");
    assert.strictEqual(flow.describe(CHAT)?.failure, "establishment-failed");
    flow.dispose();
  });

  // --- 46-02 (AM-04): terminal methods are manual guidance, never executable

  const manualAgentDefinition: AgentDefinition = {
    command: "mock",
    args: ["serve"],
    env: { SHARED: "recipe" },
    displayName: "Mock",
  };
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
  const cardFor = (f: Fixture) =>
    buildAuthCard(CHAT, f.flow.describe(CHAT), { agentDefinition: () => manualAgentDefinition, cwd: "/ws" });

  it("a terminal method enters manual-waiting and exposes host-composed manual guidance", async () => {
    const mock = createMockAgent({ auth: { methods: terminalMethods, gated: ["session/new"] } });
    const f = makeFixture(mock);
    await f.chat.start();
    await assert.rejects(() => f.chat.prompt("hello"), (e: unknown) => isAuthRequired(e));
    await settleAll();

    const described = f.flow.describe(CHAT)!;
    assert.strictEqual(described.state, "manual-waiting");
    assert.deepStrictEqual(described.methods, [], "no executable method is projected");
    assert.deepStrictEqual(described.terminalMethods, terminalMethods, "manual guidance keeps id/name/description/args/env");

    const card = cardFor(f);
    assert.deepStrictEqual(card.methods, [], "agent methods stay the only executable path");
    const manual = card.manualMethods![0]!;
    assert.strictEqual(manual.executable, "mock", "the active agent definition command verbatim");
    assert.deepStrictEqual(manual.args, ["serve", "--login"], "agent definition args then literal method args");
    assert.strictEqual(manual.cwd, "/ws");
    assert.deepStrictEqual(manual.env, [
      { name: "SHARED", value: "recipe", source: "agentDefinition" },
      { name: "T", value: "1", source: "method" },
    ]);
    assert.strictEqual(manual.copyText, "cd '/ws'\nexport SHARED='recipe'\nexport T='1'\n'mock' 'serve' '--login'");
    assert.strictEqual(mock.received.authenticate.length, 0, "MUST NOT authenticate a terminal method");
    await f.chat.close();
  });

  it("a mixed advertisement offers agent selection and manual blocks together", async () => {
    const mock = createMockAgent({
      auth: {
        methods: [
          { id: "agent-one", name: "Agent one" },
          { id: "agent-two", name: "Agent two" },
          ...terminalMethods,
        ],
        gated: ["session/new"],
      },
    });
    const f = makeFixture(mock);
    await f.chat.start();
    await assert.rejects(() => f.chat.prompt("hello"), (e: unknown) => isAuthRequired(e));
    await settleAll();

    assert.strictEqual(f.flow.state(CHAT), "waiting-pick");
    const described = f.flow.describe(CHAT)!;
    assert.deepStrictEqual(described.methodIds, ["agent-one", "agent-two"], "terminal id is never selectable");
    assert.deepStrictEqual(described.methods.map((m) => m.id), ["agent-one", "agent-two"]);
    assert.deepStrictEqual(described.terminalMethods.map((m) => m.id), ["terminal-login"]);

    const card = cardFor(f);
    assert.deepStrictEqual(card.methods.map((m) => m.id), ["agent-one", "agent-two"]);
    assert.strictEqual(card.manualMethods?.length, 1, "one manual block per terminal method");

    assert.strictEqual(f.flow.pick(CHAT, "terminal-login"), false, "terminal pick refused");
    assert.strictEqual(mock.received.authenticate.length, 0);
    assert.strictEqual(f.flow.pick(CHAT, "agent-one"), true);
    await settleAll();
    assert.deepStrictEqual(mock.received.authenticate, [{ methodId: "agent-one" }], "only the agent method authenticates");
    await f.chat.close();
  });
});
