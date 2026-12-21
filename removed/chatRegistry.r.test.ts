// Extracted from ./chatRegistry.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// D-05 (Phase 2): the chat registry — chatId → aggregate map with focus,
// close isolation, and change events. Real ChatAggregates over stub deps
// (no processes); real two-process cross-delivery lives in parallel.e2e.test.ts.


import assert from "node:assert";
import { client, methods } from "@agentclientprotocol/sdk/unstable";
import { initializeConnection } from "../src/connection/connection.js";
import { createMockAgent } from "./mocks/agent.js";
import { TEST_CLIENT_VERSION } from "./support/testInitialize.js";

describe("mockAgent session surface (06-02)", () => {
  // SDK 2.1.0: the agent gates session RPCs on a completed initialize
  // handshake; the old direct-request flow now gets -32602. Initialize first.
  async function connectInitialized(mock: ReturnType<typeof createMockAgent>) {
    const conn = client({ name: "mock-test" }).connect(mock.app);
    await initializeConnection(conn, { logLine: () => {} }, TEST_CLIENT_VERSION);
    return conn;
  }

  it("listSessions/loadSession/resumeSession overrides run and record into received.list/load/resume", async () => {
    const mock = createMockAgent({
      listSessions: () => ({ sessions: [{ sessionId: "s1", cwd: "/ws" }], nextCursor: null }),
      loadSession: () => ({}),
      resumeSession: () => ({}),
    });
    const conn = await connectInitialized(mock);
    const listed = await conn.agent.request(methods.agent.session.list, { cwd: "/ws" });
    assert.strictEqual(listed.sessions.length, 1);
    await conn.agent.request(methods.agent.session.load, { sessionId: "s1", cwd: "/ws", mcpServers: [] });
    await conn.agent.request(methods.agent.session.resume, { sessionId: "s1", cwd: "/ws" });
    assert.deepStrictEqual(mock.received.list, [{ cwd: "/ws" }]);
    assert.deepStrictEqual(mock.received.load, [{ sessionId: "s1", cwd: "/ws", mcpServers: [] }]);
    assert.deepStrictEqual(mock.received.resume, [{ sessionId: "s1", cwd: "/ws" }]);
    conn.close();
  });

  it("defaults: list returns an empty page; load/resume return an empty options response", async () => {
    const mock = createMockAgent();
    const conn = await connectInitialized(mock);
    const listed = await conn.agent.request(methods.agent.session.list, {});
    assert.deepStrictEqual(listed, { sessions: [] });
    await conn.agent.request(methods.agent.session.load, { sessionId: "s1", cwd: "/ws", mcpServers: [] });
    await conn.agent.request(methods.agent.session.resume, { sessionId: "s1", cwd: "/ws" });
    assert.strictEqual(mock.received.load.length, 1);
    assert.strictEqual(mock.received.resume.length, 1);
    conn.close();
  });
});
