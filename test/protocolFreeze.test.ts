// 18-04 Task 2: root-protocol freeze (E9/E10). Pins the initialize frame the
// host actually sends (clientCapabilities baseline) and
// the post-parser outcomes of every ordinary-root session/update variant
// through the real SDK parser. These become the regression gates for the
// draft-protocol work in 18-02/18-03.

import assert from "node:assert/strict";
import { client, methods } from "@agentclientprotocol/sdk/unstable";
import { sessionUpdateParser } from "../src/protocol/sessionUpdateParser.js";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { rawInjectPair, sendRawLine, sessionUpdateFrame } from "./mocks/streams.js";
import { createWaitFor } from "./support/waitFor.js";

const waitFor = createWaitFor(5);

// --- 18-02 Task 3: parity + E4 + production-seam wiring ----------------------

describe("protocol freeze (18-02, mirror parity / E4 / seam)", () => {
  // Fixed ordinary-root frames: the mirror must agree with the STOCK parser
  // (throwaway client, no custom parser) on accept/reject AND parsed value.
  const PARITY_FRAMES: Array<{ name: string; update: unknown }> = [
    { name: "agent_message_chunk", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hi" } } },
    { name: "tool_call", update: { sessionUpdate: "tool_call", toolCallId: "tc", title: "T", kind: "execute", status: "in_progress", content: [] } },
    { name: "tool_call unknown keys are stripped", update: { sessionUpdate: "tool_call", toolCallId: "tc", title: "T", kind: "execute", status: "in_progress", content: [], bogus: 1 } },
    { name: "tool_call_update", update: { sessionUpdate: "tool_call_update", toolCallId: "tc", status: "completed" } },
    { name: "plan", update: { sessionUpdate: "plan", entries: [{ content: "s", priority: "high", status: "completed" }] } },
    { name: "plan invalid entries salvaged to []", update: { sessionUpdate: "plan", entries: "not-an-array" } },
    { name: "usage_update", update: { sessionUpdate: "usage_update", used: 10, size: 200 } },
    { name: "session_info_update null title", update: { sessionUpdate: "session_info_update", title: null } },
    { name: "config_option_update", update: { sessionUpdate: "config_option_update", configOptions: [{ type: "boolean", id: "o", name: "O", currentValue: true }] } },
    { name: "available_commands_update", update: { sessionUpdate: "available_commands_update", availableCommands: [{ name: "/c", description: "d" }] } },
    { name: "notice", update: { sessionUpdate: "notice", severity: "info", title: "n" } },
  ];
  const PARITY_REJECTS: Array<{ name: string; update: unknown }> = [
    { name: "usage_update used:-1 (kept-strict)", update: { sessionUpdate: "usage_update", used: -1, size: 100 } },
    { name: "tool_call missing title", update: { sessionUpdate: "tool_call", toolCallId: "tc", kind: "execute", status: "in_progress", content: [] } },
  ];
  const SENTINEL_UPDATE = { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "sentinel" } };

  it("mirror parity: accept/reject + parsed value equal the stock parser (Pitfall 4)", async () => {
    const stock: unknown[] = [];
    const rp = rawInjectPair((stream) =>
      client({ name: "parity-stock" })
        .onNotification(methods.client.session.update, (ctx) => {
          stock.push(ctx.params);
        })
        .connect(stream));
    const conn = rp.connection;
    try {
      for (const frame of [...PARITY_FRAMES, ...PARITY_REJECTS]) {
        stock.length = 0;
        await sendRawLine(rp.inject, JSON.stringify(sessionUpdateFrame(frame.update)));
        if (PARITY_FRAMES.some((f) => f.name === frame.name)) {
          await waitFor(() => stock.length === 1, `stock accept of ${frame.name}`);
          let mirrorParams: unknown;
          assert.doesNotThrow(() => {
            mirrorParams = sessionUpdateParser.parse({ sessionId: "s-raw", update: frame.update });
          }, `mirror must accept ${frame.name}`);
          assert.deepEqual(
            (mirrorParams as { update: unknown }).update,
            (stock[0] as { update: unknown }).update,
            `mirror parsed value must equal the stock parse for ${frame.name}`,
          );
        } else {
          // A following valid frame is the same-stream round trip sentinel:
          // it notifies once, and the rejected frame contributed nothing.
          await sendRawLine(rp.inject, JSON.stringify(sessionUpdateFrame(SENTINEL_UPDATE)));
          await waitFor(() => stock.length > 0, `sentinel after ${frame.name}`);
          assert.equal(stock.length, 1, `stock must reject ${frame.name}`);
          assert.deepEqual((stock[0] as { update: unknown }).update, SENTINEL_UPDATE, "only the sentinel notified");
          let threw = false;
          try {
            sessionUpdateParser.parse({ sessionId: "s-raw", update: frame.update });
          } catch {
            threw = true;
          }
          assert.ok(threw, `mirror must reject ${frame.name}`);
        }
      }
    } finally {
      conn.close();
      await conn.closed;
    }
  });

  it("unknown sessionUpdate tags are accepted by the mirror only (documented E11 divergence)", () => {
    const parsed = sessionUpdateParser.parse({
      sessionId: "s-raw",
      update: { sessionUpdate: "future_thing", payload: { a: 1 } },
    });
    assert.deepEqual(parsed.update, { sessionUpdate: "future_thing", payload: { a: 1 } });
  });

  it("Pitfall 1: extension.ts registers only through registerSessionUpdateListener", () => {
    const extensionPath = path.resolve(__dirname, "..", "..", "src", "extension.ts");
    const source = readFileSync(extensionPath, "utf8");
    const connectorPath = path.resolve(__dirname, "..", "..", "src", "protocol", "peerConnect.ts");
    const connector = readFileSync(connectorPath, "utf8");
    assert.match(source, /connectAgentPeer\(/);
    assert.match(connector, /registerSessionUpdateListener\(/);
    assert.ok(
      !source.includes("methods.client.session.update") && !connector.includes("methods.client.session.update"),
      "src/extension.ts and its peer connector must contain no direct session/update registration",
    );
  });
});

describe("protocol freeze (SDK 2.8 schema)", () => {
  it("prompt_suggestions_update parses valid suggestions", () => {
    const parsed = sessionUpdateParser.parse({
      sessionId: "s-raw",
      update: {
        sessionUpdate: "prompt_suggestions_update",
        suggestions: [
          { prompt: [{ type: "text", text: "first" }] },
          { prompt: [{ type: "text", text: "second" }] },
        ],
      },
    });
    assert.deepEqual(parsed.update, {
      sessionUpdate: "prompt_suggestions_update",
      suggestions: [
        { prompt: [{ type: "text", text: "first" }] },
        { prompt: [{ type: "text", text: "second" }] },
      ],
    });
  });

  it("prompt_suggestions_update enforces minItems by skipping an empty prompt", () => {
    // SDK semantics: x-deserialize-skip-invalid-items drops the bad entry and
    // keeps the rest; it does not reject the whole update.
    const parsed = sessionUpdateParser.parse({
      sessionId: "s-raw",
      update: {
        sessionUpdate: "prompt_suggestions_update",
        suggestions: [
          { prompt: [] },
          { prompt: [{ type: "text", text: "keep" }] },
        ],
      },
    });
    assert.deepEqual(parsed.update, {
      sessionUpdate: "prompt_suggestions_update",
      suggestions: [{ prompt: [{ type: "text", text: "keep" }] }],
    });
  });

  it("cursor_update parses as an explicit variant with a strict cursorId", () => {
    const parsed = sessionUpdateParser.parse({
      sessionId: "s-raw",
      update: { sessionUpdate: "cursor_update", cursorId: "c1", capabilities: { fork: {} } },
    });
    assert.deepEqual(parsed.update, {
      sessionUpdate: "cursor_update",
      cursorId: "c1",
      capabilities: { fork: {} },
    });
    // The catch-all only covers unknown tags; a malformed known tag must fail.
    assert.throws(() =>
      sessionUpdateParser.parse({
        sessionId: "s-raw",
        update: { sessionUpdate: "cursor_update", cursorId: 7 },
      }),
    );
  });

  it("plan_update rejects the removed file variant", () => {
    assert.throws(() =>
      sessionUpdateParser.parse({
        sessionId: "s-raw",
        update: { sessionUpdate: "plan_update", plan: { type: "file", planId: "p1", path: "plan.md" } },
      }),
    );
    const parsed = sessionUpdateParser.parse({
      sessionId: "s-raw",
      update: { sessionUpdate: "plan_update", plan: { type: "markdown", planId: "p1", content: "# plan" } },
    });
    assert.equal((parsed.update as { plan: { type: string } }).plan.type, "markdown");
  });
});
