// Extracted from ./connection.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// initialize handshake: version mismatch, malformed response, closed-before-
// response — all explicit errors, no silent hang.

import assert from "node:assert";
import { client } from "@agentclientprotocol/sdk/unstable";
import { initializeConnection } from "../src/connection/connection.js";
import { parseUrlView } from "../src/protocol/elicitationRequest.js";
import { createMockAgent } from "./mocks/agent.js";
import { TEST_CLIENT_VERSION } from "./support/testInitialize.js";

function connect(mock = createMockAgent()) {
  const app = client({ name: "test" }).connect(mock.app);
  return { mock, conn: app };
}

describe("initializeConnection", () => {

  it("advertises elicitation form+url alongside auth.terminal (CON-02)", async () => {
    const mock = createMockAgent();
    const app = client({ name: "test" }).connect(mock.app);
    await initializeConnection(app, { logLine: () => {} }, TEST_CLIENT_VERSION);
    const caps = mock.received.initialize[0].clientCapabilities as Record<string, unknown>;
    assert.deepStrictEqual(caps.elicitation, { form: {}, url: {} });
    assert.strictEqual((caps.auth as Record<string, unknown> | undefined)?.terminal, true);
    app.close();
  });
});

describe("parseUrlView (WR-03 over-cap fallback)", () => {

  it("an empty or non-string URL is still rejected outright", () => {
    assert.equal(parseUrlView(""), undefined);
    assert.equal(parseUrlView(42), undefined);
  });
});
