import { testV1Connection } from "../support/testInitialize.js";
// FIX-08 (A-7): raw `$/cancel_request` dismisses child-scoped interaction cards
// through the real connection seam. The wrapper in chatAggregate's
// trackAgentRequest must translate the tracker's composite key back to the raw
// wire id (D-03); the tracker stays owner-scoped (ATTN-03 composite keys).

import assert from "node:assert/strict";
import { makeTreeFixture, waitFor, type TreeFixture } from "../support/sessionTreeHarness.js";
import { createMockAgent, type MockAgent } from "../mocks/agent.js";
import { client } from "@agentclientprotocol/sdk/unstable";
import { registerAgentRequestHandlers } from "../../src/connection/connection.js";
import { registerSessionUpdateListener } from "../../src/protocol/sessionUpdateListener.js";
import { memoryStreamPair, type MemoryStreamPair } from "../mocks/streams.js";

function permissionFrame(id: string | number, sessionId: string, toolId: string): Record<string, unknown> {
  return {
    jsonrpc: "2.0", id, method: "session/request_permission",
    params: {
      sessionId, toolCall: { toolCallId: toolId, title: "Permission" },
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
    },
  };
}

function responsesFor(pair: MemoryStreamPair, id: string | number): Array<Record<string, unknown>> {
  return pair.clientToAgentLines().map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((frame) => frame.id === id && (frame.result !== undefined || frame.error !== undefined));
}

async function rawPairFixture(): Promise<{ f: TreeFixture & { readonly pair: MemoryStreamPair }; mock: MockAgent }> {
  const mock = createMockAgent();
  let pair!: MemoryStreamPair;
  const f = makeTreeFixture(mock, "cancel-dismiss", {
    createConnection: (_child, hooks) => {
      pair = memoryStreamPair();
      mock.app.connect(pair.agentStream);
      const conn = registerAgentRequestHandlers(registerSessionUpdateListener(client({ name: "cancel-dismiss" }), hooks), hooks)
        .connect(pair.clientStream);
      return testV1Connection(conn);
    },
  });
  // The pair is created inside createConnection at chat.start(); expose it live.
  const fixture = f as TreeFixture & { readonly pair: MemoryStreamPair };
  // TreeFixture is a plain object (not a class instance), so the pair rides
  // as an own property; the getter keeps pre-start access explicit.
  Object.defineProperty(fixture, "pair", {
    get: () => {
      if (pair === undefined) throw new Error("pair not yet created — call chat.start() first");
      return pair;
    },
    configurable: true,
    enumerable: true,
  });
  return { f: fixture, mock };
}

async function startWithChild(f: TreeFixture, mock: MockAgent): Promise<void> {
  await f.chat.start();
  await f.chat.prompt("root turn");
  mock.announceSubagent("s1", "child-1", { state: { state: "running" } });
  await waitFor(() => f.chat.childNodes().length === 1, "child announced");
}

describe("cancel_request dismissal (FIX-08 agent cancel dismisses child cards)", () => {
  it("a raw agent cancel dismisses a child-scoped permission card with exactly one response and one audit record", async () => {
    const { f, mock } = await rawPairFixture();
    try {
      await startWithChild(f, mock);
      await f.pair.sendAgentFrame(permissionFrame(7, "child-1", "tool-1"));
      await waitFor(() => f.chat.pendingInteractions().length === 1, "child permission card pending");
      await f.pair.sendAgentFrame({ jsonrpc: "2.0", method: "$/cancel_request", params: { requestId: 7 } });
      await waitFor(() => f.chat.pendingInteractions().length === 0, "card dismissed by agent cancel");
      await waitFor(() => responsesFor(f.pair, 7).length === 1, "response frame flushed");
      const cancelled = f.chat.answeredPermissions().filter((a) => a.outcome === "cancelled");
      assert.equal(cancelled.length, 1, "exactly one cancelled audit record");
      const frames = responsesFor(f.pair, 7);
      assert.equal(frames.length, 1, "exactly one response frame for raw id 7");
      assert.deepEqual(frames[0]!.result, { outcome: { outcome: "cancelled" } });
      // Second cancel is inert (tracker already settled / dismissed flag).
      await f.pair.sendAgentFrame({ jsonrpc: "2.0", method: "$/cancel_request", params: { requestId: 7 } });
    } finally { await f.dispose(); }
  });

  it("a raw agent cancel dismisses a child-scoped elicitation card and a repeated cancel is provably inert", async () => {
    const { f, mock } = await rawPairFixture();
    try {
      await startWithChild(f, mock);
      await f.pair.sendAgentFrame({
        jsonrpc: "2.0", id: 21, method: "elicitation/create",
        params: { sessionId: "child-1", mode: "form", message: "Pick one", requestedSchema: { properties: {} } },
      });
      await waitFor(() => f.chat.pendingInteractions().length === 1, "elicitation card pending");
      await f.pair.sendAgentFrame({ jsonrpc: "2.0", method: "$/cancel_request", params: { requestId: 21 } });
      await waitFor(() => f.chat.pendingInteractions().length === 0, "elicitation card dismissed");
      await waitFor(() => responsesFor(f.pair, 21).length === 1, "elicitation response flushed");
      assert.deepEqual(responsesFor(f.pair, 21)[0]!.result, { action: "cancel" });
      const cancelledCount = f.chat.answeredElicitations().filter((a) => a.outcome === "cancelled").length;
      const cards = f.chat.pendingInteractions().length;
      const responseCount = responsesFor(f.pair, 21).length;
      assert.equal(cancelledCount, 1, "exactly one cancelled audit record");
      await f.pair.sendAgentFrame({ jsonrpc: "2.0", method: "$/cancel_request", params: { requestId: 21 } });
      // Second cancel is inert: no second response, no card, no audit entry.
      assert.equal(responsesFor(f.pair, 21).length, responseCount, "no second response after repeat");
      assert.equal(f.chat.pendingInteractions().length, cards, "no card re-registered");
      assert.equal(f.chat.answeredElicitations().filter((a) => a.outcome === "cancelled").length, cancelledCount, "no duplicate audit entry");
    } finally { await f.dispose(); }
  });

  it("same-value different-kind ids stay owner-isolated: numeric child 42 and string root \"42\"", async () => {
    const { f, mock } = await rawPairFixture();
    try {
      await startWithChild(f, mock);
      await f.pair.sendAgentFrame(permissionFrame(42, "child-1", "tool-child"));
      const rootSession = f.chat.state().sessionId;
      assert.equal(typeof rootSession, "string");
      await f.pair.sendAgentFrame(permissionFrame("42", rootSession!, "tool-root"));
      await waitFor(() => f.chat.pendingInteractions().length === 2, "both cards pending");
      const childCard = f.chat.pendingInteractions().find((c) => c.child !== undefined);
      const rootCard = f.chat.pendingInteractions().find((c) => c.child === undefined);
      assert.ok(childCard && rootCard, "one child card and one root card");
      // Cancel the child's numeric 42 — the root's string "42" must stay.
      await f.pair.sendAgentFrame({ jsonrpc: "2.0", method: "$/cancel_request", params: { requestId: 42 } });
      await waitFor(() => f.chat.pendingInteractions().length === 1, "only the child card dismissed");
      assert.equal(f.chat.pendingInteractions()[0]!.interactionId, rootCard!.interactionId, "the root card survives");
      await waitFor(() => f.pair.clientToAgentLines().filter((l) => JSON.parse(l).id === 42 && JSON.parse(l).result).length === 1, "response flushed for 42");
      assert.equal(responsesFor(f.pair, 42).length, 1, "exactly one response for numeric 42");
      assert.equal(responsesFor(f.pair, "42").length, 0, "string \"42\" answered nothing");
      assert.equal(f.chat.answeredPermissions().filter((a) => a.outcome === "cancelled").length, 1);
      // Now cancel the root's string "42".
      await f.pair.sendAgentFrame({ jsonrpc: "2.0", method: "$/cancel_request", params: { requestId: "42" } });
      await waitFor(() => f.chat.pendingInteractions().length === 0, "root card dismissed by its own cancel");
      await waitFor(() => responsesFor(f.pair, "42").length === 1, "response flushed for \"42\"");
      assert.equal(responsesFor(f.pair, 42).length, 1, "the child id gains no second response");
      assert.equal(f.chat.answeredPermissions().filter((a) => a.outcome === "cancelled").length, 2);
    } finally { await f.dispose(); }
  });
});
