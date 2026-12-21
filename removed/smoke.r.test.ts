// Extracted from ./smoke.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  client,
  methods,
  type ClientConnection,
  type InitializeResponse,
} from "@agentclientprotocol/sdk/unstable";
import { createMockAgent, type MockAgent } from "./mocks/agent";

const INIT_PARAMS = {
  protocolVersion: 1,
  clientCapabilities: {},
  clientInfo: { name: "smoke-test", version: "0" },
};

function connectInProcess(mock: MockAgent): ClientConnection {
  return client({ name: "smoke" }).connect(mock.app);
}

describe("harness smoke", () => {
  it("round-trips an initialize request in-process via client().connect(agentApp)", async () => {
    const mock = createMockAgent();
    const conn = connectInProcess(mock);
    const response: InitializeResponse = await conn.agent.request(
      methods.agent.initialize,
      { ...INIT_PARAMS },
    );
    assert.equal(response.protocolVersion, 1);
    assert.equal(response.agentInfo?.name, "mock");
    // the mock observed the client's initialize params
    assert.equal(mock.received.initialize.length, 1);
    assert.equal(mock.received.initialize[0]?.clientInfo?.name, "smoke-test");
    conn.close();
  });

  it("honors a scripted initialize response", async () => {
    const mock = createMockAgent({
      initialize: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true },
        agentInfo: { name: "scripted", version: "9.9" },
        authMethods: [],
      },
    });
    const conn = connectInProcess(mock);
    const response: InitializeResponse = await conn.agent.request(
      methods.agent.initialize,
      { ...INIT_PARAMS },
    );
    assert.equal(response.agentInfo?.name, "scripted");
    assert.equal(response.agentCapabilities?.loadSession, true);
    conn.close();
  });

  it("emits session/update notifications to a connected client", async () => {
    const mock = createMockAgent();
    const updates: Array<{ sessionId: string; update: unknown }> = [];
    const conn = client({ name: "smoke" })
      .onNotification(methods.client.session.update, (ctx) => {
        updates.push({ sessionId: ctx.params.sessionId, update: ctx.params.update });
      })
      .connect(mock.app);
    // establish the connection context the mock needs
    await conn.agent.request(methods.agent.initialize, { ...INIT_PARAMS });

    mock.emitSessionUpdate("session-1", {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "hello" },
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(updates.length, 1);
    assert.equal(updates[0]?.sessionId, "session-1");
    conn.close();
  });

  it("sends session/request_permission and resolves the client's answer", async () => {
    const mock = createMockAgent();
    const conn = client({ name: "smoke" })
      .onRequest(methods.client.session.requestPermission, () => ({
        outcome: { outcome: "cancelled" as const },
      }))
      .connect(mock.app);
    await conn.agent.request(methods.agent.initialize, { ...INIT_PARAMS });

    const answer = mock.requestPermission({
      sessionId: "session-1",
      toolCall: {
        toolCallId: "tc-1",
        title: "run tests",
        kind: "execute",
        status: "pending",
        content: [],
      },
      options: [{ optionId: "allow_once", kind: "allow_once", name: "Allow" }],
    });
    assert.deepEqual(await answer, { outcome: { outcome: "cancelled" } });
    conn.close();
  });

  it("child-mock argv-echo prints argv as one ndJSON line on stdout", async () => {
    const { stdout, exitCode } = await runChild("argv-echo", ["alpha", "beta gamma"]);
    assert.equal(exitCode, 0);
    const lines = stdout.split("\n").filter((l) => l.length > 0);
    assert.equal(lines.length, 1, `expected exactly one ndJSON line, got: ${JSON.stringify(lines)}`);
    const parsed = JSON.parse(lines[0]) as string[];
    assert.deepEqual(parsed, ["alpha", "beta gamma"]);
  });

  it("child-mock stderr-crash writes stderr then exits 1", async () => {
    const { stderr, exitCode } = await runChild("stderr-crash", []);
    assert.equal(exitCode, 1);
    assert.ok(stderr.trim().length > 0, "stderr must contain a line");
  });
});

function runChild(
  script: string,
  args: string[],
): Promise<{ stdout: string; stderr: string; exitCode: number | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["dist-test/test/child-mock.js", ...args],
      {
        env: { ...process.env, MOCK_SCRIPT: script },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c: Buffer) => (stdout += c.toString("utf8")));
    child.stderr.on("data", (c: Buffer) => (stderr += c.toString("utf8")));
    child.on("error", reject);
    child.on("close", (code) => resolve({ stdout, stderr, exitCode: code }));
  });
}
