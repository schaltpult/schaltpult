// 40-13-02 (AM-08, T-40-26/T-40-27): captured-cancel race oracle across the
// guarded aggregate — late actions, retired generations, duplicate cancels,
// an absent turn, completion races, a queued successor and owner-scoped
// pending permissions all carry the identity the live entrypoints capture,
// and stale authority has zero effects. Fixture analog: cancellationSettlement.test.ts.

import { cancelCapturedTurn } from "./support/capturedCancel.js";
import { deliverV1 } from "./support/v1Updates.js";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { client, methods, type PromptResponse } from "@agentclientprotocol/sdk/unstable";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChatAggregate, ChatHooks, ChatAggregateDeps } from "../src/chat/chatTypes.js";
import { mapPeerCapabilities } from "../src/connection/connection.js";
import { createMockAgent, type MockAgent } from "./mocks/agent.js";
import { TEST_CLIENT_VERSION, testV1Connection } from "./support/testInitialize.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { settle, tick } from "./support/ticks.js";
import { deferred } from "./support/deferred.js";
import { noopLog } from "../src/util/log.js";

/** Let the microtask queue (prompt dedupe, queue drain) run to quiescence. */
const drain = async () => { await tick(); await tick(); await tick(); };

type Fixture = {
  chat: ChatAggregate;
  mock: MockAgent;
  entered: { promise: Promise<void> };
};

/**
 * Hanging-prompt fixture: every session/prompt resolves only when the test
 * calls `settlePrompt(n)` — turns hang until explicitly settled, the exact
 * shape the captured-race scenarios need. Direct calls to the guarded
 * `cancelTurn(expected)` reproduce what every live entrypoint captures at
 * action time; the shared `cancelCapturedTurn` helper reproduces the
 * entrypoints' capture-then-call contract (absent identity = refused).
 */
function fixture(overrides: { resumeAdvertised?: boolean } = {}): Fixture & { settlePrompt: (n: number, response: PromptResponse) => void } {
  const entered = deferred<void>();
  const prompts: Array<(response: PromptResponse) => void> = [];
  let seen = 0;
  const mock = createMockAgent({
    prompt: () => { entered.resolve(); seen++; return new Promise(resolve => { prompts.push(resolve); }); },
    ...(overrides.resumeAdvertised ? { resumeSession: async () => ({}) } : {}),
  });
  const chat = createChatAggregate({ chatId: "race", agentDefinition: { command: "mock" }, cwd: "/ws", deps: {
    spawnAgent: () => ({ child: {} as ChildProcess, mechanism: "posix" as const, exited: new Promise(() => {}), onStderrLine() {}, onCrash() {}, async kill() {}, forceKill() {} }),
    createConnection: (_child, h: ChatHooks) => {
      const conn = client({ name: "race" })
        .onNotification(methods.client.session.update, ctx => deliverV1(h, ctx.params))
        .connect(mock.app);
      return testV1Connection(conn);
    },
    // The fixture bypasses `initializeConnection` ONLY when a custom
    // capability surface is requested: the restart test must advertise
    // session/resume or the replacement binding blocks replacement prompts.
    initialize: async (peer: AcpPeer) => {
      await peer.initialize();
      if (!overrides.resumeAdvertised) {
        return { authMethods: [], protocolVersion: 1, agentInfo: { name: "race", version: "0" }, capabilities: mapPeerCapabilities({ sessionCapabilities: {} }) };
      }
      return { authMethods: [], protocolVersion: 1, agentInfo: { name: "race", version: "0" }, capabilities: mapPeerCapabilities({ sessionCapabilities: { resume: {} } }) };
    },
    isAuthIntent: () => false,
    isAuthRequired: () => false,
    log: noopLog,
    emit: () => {},
    onStateChange: () => {},
  } });
  return {
    chat, mock, entered,
    settlePrompt: (n, response) => { prompts[n - 1]!(response); },
  };
}

describe("captured turn cancellation race (40-13-02)", () => {
  it("delayed T1 cancel after T2 begins is inert — zero effects on the successor", async () => {
    const f = fixture();
    await f.chat.start();

    // Turn 1 settles end_turn BEFORE the delayed action is delivered.
    const t1 = f.chat.prompt("T1"); await f.entered.promise;
    assert.equal(f.chat.turnIdentity().status, "active");
    const identityT1 = f.chat.turnIdentity() as { status: "active"; generation: number; turnToken: number };
    const targetT1 = { generation: identityT1.generation, turnToken: identityT1.turnToken };
    f.settlePrompt(1, { stopReason: "end_turn" }); await t1; await settle();
    assert.equal(f.chat.state().turn.phase, "idle");

    // T2 — an identical replayed prompt text — becomes the live turn.
    f.chat.prompt("T1"); await drain();
    assert.equal(f.chat.state().turn.phase, "running");
    assert.equal(f.mock.received.prompt.length, 2);

    // The delayed T1 action finally arrives: T2 receives no cancel.
    assert.equal(await f.chat.cancelTurn(targetT1), false);
    assert.equal(f.mock.received.cancel.length, 0, "T1 cancel never reached T2");
    assert.equal(f.chat.state().turn.phase, "running", "T2 untouched");
    assert.equal(f.mock.received.prompt.length, 2);

    // Same-generation invalid turn token is inert too.
    const live = f.chat.turnIdentity() as { status: "active"; generation: number; turnToken: number };
    assert.equal(await f.chat.cancelTurn({ generation: live.generation, turnToken: 424242 }), false);
    assert.equal(f.mock.received.cancel.length, 0);
    assert.equal(f.chat.state().turn.phase, "running");

    f.settlePrompt(2, { stopReason: "end_turn" }); await drain();
    await f.chat.dispose();
  });

  it("retired-generation cancel cannot hit replacement work after a hanging-cancel restart", async () => {
    const f = fixture({ resumeAdvertised: true });
    await f.chat.start();

    const t1 = f.chat.prompt("T1"); await f.entered.promise;
    const before = f.chat.connectionIdentity()!.generation;
    const identityT1 = f.chat.turnIdentity() as { status: "active"; generation: number; turnToken: number };
    const targetT1 = { generation: identityT1.generation, turnToken: identityT1.turnToken };

    // The user cancels the hung turn, then restarts the connection — the
    // capture's generation retires with the old transport.
    assert.equal(await f.chat.cancelTurn(targetT1), true);
    assert.equal(f.chat.state().turn.phase, "cancelRequested");
    await settle(); // session/cancel rides the wire asynchronously
    assert.equal(f.mock.received.cancel.length, 1);
    await f.chat.reconnect();
    assert.ok(f.chat.connectionIdentity()!.generation > before, "a replacement generation owns the connection");
    assert.equal(f.chat.state().turn.phase, "idle");

    // Replacement work T2 begins on the successor generation.
    const t2 = f.chat.prompt("T2"); await drain();
    assert.equal(f.chat.state().turn.phase, "running");
    assert.equal(f.chat.turnIdentity().status, "active");
    const promptsSeen = f.mock.received.prompt.length;

    // The retired T1 action is refused — no cancel, no prompt, no state change.
    assert.equal(await f.chat.cancelTurn(targetT1), false);
    assert.equal(f.mock.received.cancel.length, 1, "retired cancel produced no successor cancel");
    assert.equal(f.mock.received.prompt.length, promptsSeen, "no successor prompt/request effect");
    assert.equal(f.chat.state().turn.phase, "running");

    // The live captured identity still cancels the replacement once.
    const identityT2 = f.chat.turnIdentity() as { status: "active"; generation: number; turnToken: number };
    assert.equal(await f.chat.cancelTurn({ generation: identityT2.generation, turnToken: identityT2.turnToken }), true);
    await settle();
    assert.equal(f.mock.received.cancel.length, 2);

    f.settlePrompt(f.mock.received.prompt.length, { stopReason: "end_turn" }); await t2; await settle();
    void t1;
    await f.chat.dispose();
  });

  it("duplicate actions emit once; invalid identity and absent turns keep zero effects", async () => {
    const f = fixture();
    await f.chat.start();

    // Absent turn: no active identity, no cancel, no state change.
    assert.equal(f.chat.turnIdentity().status, "absent");
    assert.equal(await cancelCapturedTurn(f.chat), false);
    assert.equal(f.mock.received.cancel.length, 0);
    assert.equal(f.chat.state().turn.phase, "idle");

    const t1 = f.chat.prompt("only"); await f.entered.promise;
    const identity = f.chat.turnIdentity() as { status: "active"; generation: number; turnToken: number };
    const target = { generation: identity.generation, turnToken: identity.turnToken };

    // Invalid identity while the exact turn IS live: no effects.
    assert.equal(await f.chat.cancelTurn({ generation: identity.generation + 999, turnToken: 0 }), false);
    assert.equal(await f.chat.cancelTurn({ generation: 0, turnToken: 71 }), false);
    assert.equal(f.mock.received.cancel.length, 0);
    assert.equal(f.chat.state().turn.phase, "running");

    // Duplicate captured cancels: one effect.
    assert.equal(await f.chat.cancelTurn(target), true);
    assert.equal(await f.chat.cancelTurn(target), false, "duplicate rejected by the guarded state");
    assert.equal(await cancelCapturedTurn(f.chat), false);
    await settle(); // the single session/cancel lands asynchronously
    assert.equal(f.mock.received.cancel.length, 1, "exactly one session/cancel");
    assert.equal(f.chat.state().turn.phase, "cancelRequested");

    // Invalid identity while cancelling: still no extra effects.
    assert.equal(await f.chat.cancelTurn({ generation: identity.generation, turnToken: 71 }), false);
    assert.equal(f.mock.received.cancel.length, 1);
    assert.equal(f.chat.state().turn.phase, "cancelRequested", "stays Cancelling until actual settlement");

    f.settlePrompt(1, { stopReason: "cancelled" }); await t1;
    assert.equal(f.chat.state().turn.phase, "idle");
    await f.chat.dispose();
  });

  it("ordinary completion race: a cancel captured while the response is in flight never fires a post-settlement cancel", async () => {
    const f = fixture();
    await f.chat.start();
    const t1 = f.chat.prompt("race"); await f.entered.promise;
    const identity = f.chat.turnIdentity() as { status: "active"; generation: number; turnToken: number };
    const target = { generation: identity.generation, turnToken: identity.turnToken };

    // The response WINS the race — the cancel arrives after the turn settled.
    f.settlePrompt(1, { stopReason: "end_turn" }); await t1; await settle();
    assert.equal(f.chat.turnIdentity().status, "absent");
    assert.equal(await f.chat.cancelTurn(target), false);
    assert.equal(f.mock.received.cancel.length, 0, "no cancel after actual settlement");

    // Fresh turn: cancel-then-response still settles exactly once.
    const t2 = f.chat.prompt("second"); await drain();
    const live = f.chat.turnIdentity() as { status: "active"; generation: number; turnToken: number };
    assert.equal(await f.chat.cancelTurn({ generation: live.generation, turnToken: live.turnToken }), true);
    assert.equal(f.chat.state().turn.phase, "cancelRequested");
    f.settlePrompt(2, { stopReason: "end_turn" }); await t2; await settle();
    assert.equal(f.chat.state().turn.phase, "idle");
    assert.equal(f.mock.received.cancel.length, 1);
    await f.chat.dispose();
  });

  it("queued native successor inherits the captured contract after a cancelled turn", async () => {
    const f = fixture();
    await f.chat.start();
    const first = f.chat.prompt("first"); await f.entered.promise;

    // Cancel the live turn with a queued successor behind it.
    f.chat.enqueuePrompt({ text: "successor" });
    const identity = f.chat.turnIdentity() as { status: "active"; generation: number; turnToken: number };
    assert.equal(await f.chat.cancelTurn({ generation: identity.generation, turnToken: identity.turnToken }), true);

    // The turn settles — the queued successor waits paused after the user Stop.
    f.settlePrompt(1, { stopReason: "cancelled" }); await first; await settle(); await drain(); await settle();
    assert.equal(f.chat.queuedProjection().paused, true);
    assert.equal(f.mock.received.prompt.length, 1, "the queued successor waits in the paused FIFO");
    assert.equal(f.chat.resumeQueue(), true, "Send queued drains the successor as a real turn");
    await settle(); await drain(); await settle();
    assert.equal(f.chat.state().turn.phase, "running");
    assert.equal(f.mock.received.prompt.length, 2, "the queued successor drained into a real session/prompt");
    assert.equal(f.chat.turnIdentity().status, "active");

    // The old target is stale (retired turn token): it hits nothing.
    assert.equal(await f.chat.cancelTurn({ generation: identity.generation, turnToken: identity.turnToken }), false);
    assert.equal(f.mock.received.cancel.length, 1, "only the first turn's cancel");

    // The successor cancels under its own captured identity.
    const live = f.chat.turnIdentity() as { status: "active"; generation: number; turnToken: number };
    assert.notEqual(live.turnToken, identity.turnToken);
    assert.equal(await f.chat.cancelTurn({ generation: live.generation, turnToken: live.turnToken }), true);
    await settle();
    assert.equal(f.mock.received.cancel.length, 2);
    f.settlePrompt(2, { stopReason: "cancelled" }); await drain(); await settle();
    assert.equal(f.chat.state().turn.phase, "idle");
    await f.chat.dispose();
  });

  it("pending permission cancellation stays owner-scoped: only the live generation's captured cancel resolves the card", async () => {
    const permissionEntered = deferred<void>();
    let hooks!: ChatHooks;
    const answers: string[] = [];
    const mock = createMockAgent({ prompt: () => new Promise<PromptResponse>(() => {}) });
    const chat = createChatAggregate({ chatId: "perm", agentDefinition: { command: "mock" }, cwd: "/ws", deps: {
      spawnAgent: () => ({ child: {} as ChildProcess, mechanism: "posix" as const, exited: new Promise(() => {}), onStderrLine() {}, onCrash() {}, async kill() {}, forceKill() {} }),
      createConnection: (_child, h: ChatHooks) => {
        hooks = h;
        const conn = client({ name: "perm" })
          .onRequest(methods.client.session.requestPermission, ctx => new Promise(resolve => {
            h.openRequest(String(ctx.requestId), {
              responder: { respond: () => { answers.push("answered"); resolve({ outcome: { outcome: "cancelled" } }); }, respondWithError: () => resolve({ outcome: { outcome: "cancelled" } }) },
              signal: ctx.signal, cancelledResult: { outcome: { outcome: "cancelled" } },
            });
            permissionEntered.resolve();
          }))
          .connect(mock.app);
        return testV1Connection(conn);
      },
      initialize: (peer: AcpPeer) => peer.initialize(),
      isAuthIntent: () => false,
      isAuthRequired: () => false,
      log: noopLog, emit: () => {}, onStateChange: () => {},
    } });
    await chat.start();

    // The agent holds a root permission card while the turn runs.
    void chat.prompt("held"); await tick(); await tick(); await settle();
    void mock.requestPermission({ sessionId: "perm", toolCall: { toolCallId: "p" }, options: [] }).catch(() => {});
    await permissionEntered.promise;
    assert.deepEqual(chat.state().turn, { phase: "waiting", pending: 1 });
    const identity = chat.turnIdentity() as { status: "active"; generation: number; turnToken: number };

    // A stale captured target (invalid turn token) does NOT answer the card.
    assert.equal(await chat.cancelTurn({ generation: identity.generation, turnToken: identity.turnToken + 1 }), false);
    await settle();
    assert.deepEqual(answers, [], "the pending permission is untouched by a stale target");
    assert.deepEqual(chat.state().turn, { phase: "waiting", pending: 1 });

    // The live captured cancel resolves the card owner-scoped: once, cancelled.
    assert.equal(await chat.cancelTurn({ generation: identity.generation, turnToken: identity.turnToken }), true);
    await settle();
    assert.equal(answers.length, 1, "the card settled exactly once through the tracker");
    assert.deepEqual(chat.state().turn, { phase: "cancelRequested", pending: 0 }, "Cancelling until actual settlement");

    // A repeat of the SAME captured target changes nothing.
    assert.equal(await chat.cancelTurn({ generation: identity.generation, turnToken: identity.turnToken }), false);
    await chat.dispose();
  });
});
