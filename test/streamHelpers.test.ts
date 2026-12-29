// Focused tests for the shared raw-stream injection helpers in test/mocks/streams.

import assert from "node:assert/strict";
import { client, methods } from "@agentclientprotocol/sdk/unstable";
import { rawInjectPair, sendRawLine, sessionUpdateFrame } from "./mocks/streams.js";
import { createWaitFor } from "./support/waitFor.js";

const waitFor = createWaitFor(5);

describe("mocks/streams raw injection helpers", () => {
  it("rawInjectPair connects a client stream fed by raw injected lines", async () => {
    const received: unknown[] = [];
    const pair = rawInjectPair((stream) =>
      client({ name: "raw-inject-test" })
        .onNotification(methods.client.session.update, (ctx) => { received.push(ctx.params); })
        .connect(stream),
    );
    try {
      assert.equal(pair.clientStream !== undefined, true);
      await sendRawLine(
        pair.inject,
        JSON.stringify(sessionUpdateFrame({ sessionUpdate: "usage_update", used: 1, size: 2 }, "s-test")),
      );
      await waitFor(() => received.length === 1, "injected update delivered");
      assert.deepEqual(received[0], { sessionId: "s-test", update: { sessionUpdate: "usage_update", used: 1, size: 2 } });
    } finally {
      pair.connection.close();
      await pair.connection.closed;
    }
  });

  it("sessionUpdateFrame builds the JSON-RPC frame and sendRawLine terminates the line", async () => {
    assert.deepEqual(sessionUpdateFrame({ sessionUpdate: "x" }), {
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: "s-raw", update: { sessionUpdate: "x" } },
    });
    assert.deepEqual(sessionUpdateFrame({ sessionUpdate: "x" }, "s9"), {
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: "s9", update: { sessionUpdate: "x" } },
    });
    const chunks: Uint8Array[] = [];
    const sink = new WritableStream<Uint8Array>({ write(chunk) { chunks.push(chunk); } });
    await sendRawLine(sink, "hello");
    assert.equal(new TextDecoder().decode(chunks[0]), "hello\n");
  });
});
