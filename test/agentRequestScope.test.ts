import { testV1Peer } from "./support/testInitialize.js";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { client } from "@agentclientprotocol/sdk/unstable";
import { registerAgentRequestHandlers, mapPeerCapabilities } from "../src/connection/connection.js";
import type { AgentRequestScope, AgentRequestPort } from "../src/connection/agentRequestTypes.js";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChatHooks, ChatAggregateDeps } from "../src/chat/chatTypes.js";
import type { ClientConnection } from "@agentclientprotocol/sdk/unstable";
import type { SpawnedAgent } from "../src/connection/spawnTypes.js";
import { createMockAgent } from "./mocks/agent.js";
import { noopLog } from "../src/util/log.js";

/** No process fixture; handlers still pass through the SDK JSON-RPC dispatcher. */
function fixture(scope: AgentRequestScope) {
  let current = scope;
  let registered = 0;
  let tracked = 0;
  const hooks: AgentRequestPort = {
    requestScope: () => current,
    onUpdate() {}, dismissInteraction() {},
    registerInteraction() { registered++; },
    trackAgentRequest(id, options) {
      tracked++;
      options.responder.respond(options.cancelledResult);
      return { requestId: id, settled: true, resolveOnce: () => false };
    },
  };
  const agent = createMockAgent();
  const connection = registerAgentRequestHandlers(client({ name: "scope-test" }), hooks).connect(agent.app);
  return { agent, connection, setScope: (s: AgentRequestScope) => { current = s; }, counts: () => ({ registered, tracked }) };
}

describe("agent request session scope", () => {
  for (const kind of ["permission", "elicitation"] as const) {
    const params = (sessionId: unknown) => kind === "permission"
      ? { sessionId, toolCall: { toolCallId: "t" }, options: [] }
      : { sessionId, mode: "form", message: "ask", requestedSchema: { properties: {} } };
    const send = (f: ReturnType<typeof fixture>, sessionId: unknown) => kind === "permission"
      ? f.agent.requestPermission(params(sessionId) as never)
      : f.agent.elicitationCreate(params(sessionId) as never);
    for (const sessionId of ["foreign", "", 42, null]) it(`${kind}: rejects supplied foreign/invalid session ${String(sessionId)} before registering`, async () => {
      const f = fixture({ state: "session", sessionId: "owner" });
      try {
        await assert.rejects(send(f, sessionId));
        assert.deepEqual(f.counts(), { registered: 0, tracked: 0 });
      } finally { f.connection.close(); }
    });
    it(`${kind}: accepts the current owner session`, async () => {
      const f = fixture({ state: "session", sessionId: "owner" });
      try {
        await send(f, "owner");
        assert.deepEqual(f.counts(), { registered: 1, tracked: 1 });
      } finally { f.connection.close(); }
    });
    it(`${kind}: rejects supplied session before one is bound`, async () => {
      const f = fixture({ state: "request-only" });
      try {
        await assert.rejects(send(f, "owner"), /session|Invalid params/i);
        assert.deepEqual(f.counts(), { registered: 0, tracked: 0 });
      } finally { f.connection.close(); }
    });
    it(`${kind}: rejects a retired generation even if the session value matches`, async () => {
      const f = fixture({ state: "session", sessionId: "owner" });
      f.setScope({ state: "retired" });
      try {
        await assert.rejects(send(f, "owner"), /retired|Invalid params/i);
        assert.deepEqual(f.counts(), { registered: 0, tracked: 0 });
      } finally { f.connection.close(); }
    });
  }
  for (const state of ["request-only", "retired"] as const) it(`request-scoped auth elicitation with owner ${state}`, async () => {
    const f = fixture({ state });
    try {
      const pending = f.agent.elicitationCreate({ requestId: "auth", mode: "form", message: "ask", requestedSchema: { properties: {} } } as never);
      if (state === "retired") {
        await assert.rejects(pending, /retired|Invalid params/i);
        assert.deepEqual(f.counts(), { registered: 0, tracked: 0 });
      } else {
        await pending;
        assert.deepEqual(f.counts(), { registered: 1, tracked: 1 });
      }
    } finally { f.connection.close(); }
  });
});


describe("aggregate request scope ownership", () => {
  it("advertises request-only until session bind and retires old generation hooks", async () => {
    const owners: ChatHooks[] = [];
    const deps: ChatAggregateDeps = {
      spawnAgent: () => ({
        child: {} as ChildProcess,
        mechanism: "posix" as const,
        exited: new Promise<never>(() => {}),
        kill: async () => {},
        // Required force signature ahead of the public contract (28-05).
        forceKill() {},
        onStderrLine() {},
        onCrash() {},
      } satisfies SpawnedAgent & { forceKill(): void }),
      createConnection: (_child, hooks) => {
        owners.push(hooks);
        return { peer: testV1Peer({ agent: { request: async (method: string) => method === "session/new" ? { sessionId: "owner" } : { stopReason: "end_turn" }, notify() {} } } as unknown as ClientConnection), close() {} };
      },
      // 06.2-05 (B03): the reconnect below must restore the prior session —
      // advertise resume so the replacement owner rebinds instead of
      // silently starting a different one.
      initialize: async () => ({ authMethods: [], protocolVersion: 1, agentInfo: { name: "fixture", version: "1" }, capabilities: mapPeerCapabilities({ sessionCapabilities: { resume: {} } }) }),
      isAuthIntent: () => false,
      isAuthRequired: () => false,
      log: noopLog, emit() {}, onStateChange() {},
    };
    const chat = createChatAggregate({ chatId: "scope-owner", cwd: "/host", agentDefinition: { command: "mock" }, deps });
    try {
      await chat.start();
      assert.deepEqual(owners[0].requestScope(), { state: "request-only" });
      await chat.prompt("bind session");
      assert.deepEqual(owners[0].requestScope(), { state: "session", sessionId: "owner" });
      await chat.reconnect();
      assert.deepEqual(owners[0].requestScope(), { state: "retired" });
      assert.deepEqual(owners[1].requestScope(), { state: "session", sessionId: "owner" }, "reconnect restored the original binding (session/resume)");
      await chat.prompt("bind replacement");
      assert.deepEqual(owners[1].requestScope(), { state: "session", sessionId: "owner" });
      await chat.dispose();
      assert.deepEqual(owners[1].requestScope(), { state: "retired" });
    } finally { await chat.dispose(); }
  });
});
