import assert from "node:assert/strict";
import { client, methods, type InitializeResponse } from "@agentclientprotocol/sdk/unstable";
import { createMockAgent } from "./mocks/agent";
import { memoryStreamPair, type MemoryStreamPair } from "./mocks/streams";

const INIT_PARAMS = {
  protocolVersion: 1,
  clientCapabilities: {},
  clientInfo: { name: "smoke-test", version: "0" },
};

describe("harness smoke", () => {

  it("crosses ndJsonStream memory pairs with byte-identical ndJSON frames", async () => {
    const pair: MemoryStreamPair = memoryStreamPair();
    const mock = createMockAgent();
    const agentConn = mock.app.connect(pair.agentStream);
    const clientApp = client({ name: "smoke" });
    const conn = clientApp.connect(pair.clientStream);

    const response: InitializeResponse = await conn.agent.request(
      methods.agent.initialize,
      { ...INIT_PARAMS },
    );
    assert.equal(response.agentInfo?.name, "mock");

    const outbound = pair.clientToAgentLines();
    const inbound = pair.agentToClientLines();
    assert.ok(outbound.length >= 1, "client sent at least one frame");
    assert.ok(inbound.length >= 1, "agent sent at least one frame");
    for (const frame of [...outbound, ...inbound]) {
      // ndJSON: one line per message, no embedded newlines, trailing \n stripped
      assert.ok(!frame.includes("\n"), `frame contains embedded newline: ${frame}`);
      const parsed = JSON.parse(frame) as { jsonrpc: string; id?: number; method?: string; result?: unknown };
      assert.equal(parsed.jsonrpc, "2.0");
      // byte-identical canonical JSON: re-serialization is unchanged
      assert.equal(JSON.stringify(parsed), frame);
    }
    const initRequest = outbound.find((f) => (JSON.parse(f) as { method?: string }).method === "initialize");
    assert.ok(initRequest, "initialize request frame captured on the wire");

    conn.close();
    agentConn.close();
  });
});
