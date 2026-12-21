// Extracted from ./protocolFreeze.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 18-04 Task 2: root-protocol freeze (E9/E10). Pins the initialize frame the
// host actually sends (clientCapabilities baseline) and
// the post-parser outcomes of every ordinary-root session/update variant
// through the real SDK parser. These become the regression gates for the
// draft-protocol work in 18-02/18-03.

import assert from "node:assert/strict";
import {
  client,
  ndJsonStream,
  methods,
  type ClientConnection,
  type SessionUpdate,
} from "@agentclientprotocol/sdk/unstable";
import type { ChatHooks } from "../src/chat/chatTypes.js";
import {
  registerSessionUpdateListener,
  type SessionUpdateSink,
} from "../src/protocol/sessionUpdateListener.js";
import { sessionUpdateParser } from "../src/protocol/sessionUpdateParser.js";
import { initializeConnection } from "../src/connection/connection.js";
import { createMockAgent, type MockAgent } from "./mocks/agent";
import { memoryStreamPair, type MemoryStreamPair } from "./mocks/streams";
import { TEST_CLIENT_VERSION } from "./support/testInitialize.js";
import { createWaitFor } from "./support/waitFor.js";

type FreezePair = {
  pair: MemoryStreamPair;
  mock: MockAgent;
  conn: ClientConnection;
  /** Post-parser update objects received by the client app, in order. */
  received: SessionUpdate[];
};

/** Client + mock agent over a paired ndJsonStream, with update collection. */
function freezePair(): FreezePair {
  const pair = memoryStreamPair();
  const mock = createMockAgent();
  const received: SessionUpdate[] = [];
  const conn = client({ name: "freeze" })
    .onNotification(methods.client.session.update, (ctx) => {
      received.push(ctx.params.update);
    })
    .connect(pair.clientStream);
  mock.app.connect(pair.agentStream);
  return { pair, mock, conn, received };
}

async function dispose(p: FreezePair): Promise<void> {
  p.conn.close();
  p.mock.connection?.close();
  await Promise.allSettled([p.conn.closed, p.mock.connection?.closed ?? Promise.resolve()]);
}

const waitFor = createWaitFor(5);

// --- 18-02 Task 3: raw-frame injection harness (Pattern 3) -------------------

type RawPair = {
  clientStream: ReturnType<typeof ndJsonStream>;
  inject: WritableStream<Uint8Array>;
};

/** Client stream whose agent→client direction is fed RAW frame text. */
function rawPair(): RawPair {
  const agentToClient = new TransformStream<Uint8Array, Uint8Array>();
  const clientToAgent = new TransformStream<Uint8Array, Uint8Array>();
  const inject = new TransformStream<Uint8Array, Uint8Array>();
  void inject.readable.pipeTo(agentToClient.writable).catch(() => {});
  void clientToAgent.readable.pipeTo(new WritableStream({ write() {} })).catch(() => {});
  return {
    clientStream: ndJsonStream(clientToAgent.writable, agentToClient.readable),
    inject: inject.writable,
  };
}

async function sendRaw(to: WritableStream<Uint8Array>, frame: unknown): Promise<void> {
  const writer = to.getWriter();
  try {
    await writer.write(new TextEncoder().encode(`${JSON.stringify(frame)}\n`));
  } finally {
    writer.releaseLock();
  }
}

function sessionUpdateFrame(update: unknown): unknown {
  return { jsonrpc: "2.0", method: "session/update", params: { sessionId: "s-raw", update } };
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Emits one update and resolves with the single post-parser object it yields. */
async function emitAndCollect(p: FreezePair, update: SessionUpdate): Promise<SessionUpdate> {
  const before = p.received.length;
  p.mock.emitSessionUpdate("s-freeze", update);
  await waitFor(() => p.received.length > before, `update ${update.sessionUpdate} to reach the client`);
  assert.equal(p.received.length, before + 1, `exactly one ${update.sessionUpdate} delivered`);
  return p.received[p.received.length - 1];
}

// E9 baseline (src/connection/connection.ts initializeConnection): exactly the
// implemented client capabilities.
const CLIENT_CAPABILITIES_BASELINE = { auth: { terminal: true }, elicitation: { form: {}, url: {} }, subagents: {} };

describe("protocol freeze (18-04, E9/E10)", () => {
  it("E9: the host's initialize frame carries the pinned clientCapabilities including subagents", async () => {
    const p = freezePair();
    try {
      await initializeConnection(p.conn, { logLine: () => {} }, TEST_CLIENT_VERSION);
      const frame = JSON.parse(p.pair.clientToAgentLines()[0]) as {
        method: string;
        params: { clientCapabilities: Record<string, unknown> };
      };
      assert.equal(frame.method, "initialize");
      assert.deepEqual(frame.params.clientCapabilities, CLIENT_CAPABILITIES_BASELINE);
    } finally {
      await dispose(p);
    }
  });

  it("E10: ordinary-root updates parse to the pinned post-parser objects", async () => {
    const p = freezePair();
    try {
      await initializeConnection(p.conn, { logLine: () => {} }, TEST_CLIENT_VERSION);

      const agentMessageChunk = await emitAndCollect(p, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "frozen" },
      });
      assert.deepEqual(agentMessageChunk, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "frozen" },
      });

      const toolCall = await emitAndCollect(p, {
        sessionUpdate: "tool_call",
        toolCallId: "tc-1",
        title: "Frozen tool",
        kind: "execute",
        status: "in_progress",
        content: [],
      });
      assert.deepEqual(toolCall, {
        sessionUpdate: "tool_call",
        toolCallId: "tc-1",
        title: "Frozen tool",
        kind: "execute",
        status: "in_progress",
        content: [],
      });

      const toolCallUpdate = await emitAndCollect(p, {
        sessionUpdate: "tool_call_update",
        toolCallId: "tc-1",
        status: "completed",
      });
      assert.deepEqual(toolCallUpdate, {
        sessionUpdate: "tool_call_update",
        toolCallId: "tc-1",
        status: "completed",
      });

      const plan = await emitAndCollect(p, {
        sessionUpdate: "plan",
        entries: [{ content: "frozen step", priority: "high", status: "completed" }],
      });
      assert.deepEqual(plan, {
        sessionUpdate: "plan",
        entries: [{ content: "frozen step", priority: "high", status: "completed" }],
      });

      const usage = await emitAndCollect(p, { sessionUpdate: "usage_update", used: 10, size: 200 });
      assert.deepEqual(usage, { sessionUpdate: "usage_update", used: 10, size: 200 });

      const sessionInfo = await emitAndCollect(p, {
        sessionUpdate: "session_info_update",
        title: "frozen title",
      });
      assert.deepEqual(sessionInfo, { sessionUpdate: "session_info_update", title: "frozen title" });

      const configOption = await emitAndCollect(p, {
        sessionUpdate: "config_option_update",
        configOptions: [{ type: "boolean", id: "opt-1", name: "Frozen option", currentValue: true }],
      });
      assert.deepEqual(configOption, {
        sessionUpdate: "config_option_update",
        configOptions: [{ type: "boolean", id: "opt-1", name: "Frozen option", currentValue: true }],
      });

      const commands = await emitAndCollect(p, {
        sessionUpdate: "available_commands_update",
        availableCommands: [{ name: "/frozen", description: "a frozen command" }],
      });
      assert.deepEqual(commands, {
        sessionUpdate: "available_commands_update",
        availableCommands: [{ name: "/frozen", description: "a frozen command" }],
      });
    } finally {
      await dispose(p);
    }
  });

  // Pitfall 3 decision (18-RESEARCH): keep the strict schema. A `used: -1`
  // usage_update is dropped by the real parser and surfaces as -32602.
  it("E10: a usage_update with used: -1 is dropped with -32602 (kept-strict, Pitfall 3)", async () => {
    const p = freezePair();
    const logs: Array<{ method?: string; code?: number }> = [];
    const origError = console.error;
    console.error = (...args: unknown[]) => {
      const rec = args[1] as { method?: string; code?: number } | undefined;
      if (rec && typeof rec === "object" && rec.method === "session/update") logs.push(rec);
    };
    try {
      await initializeConnection(p.conn, { logLine: () => {} }, TEST_CLIENT_VERSION);
      const good = await emitAndCollect(p, { sessionUpdate: "usage_update", used: 5, size: 100 });
      assert.deepEqual(good, { sessionUpdate: "usage_update", used: 5, size: 100 });

      const before = p.received.length;
      p.mock.emitSessionUpdate("s-freeze", {
        sessionUpdate: "usage_update",
        used: -1,
        size: 100,
      } as SessionUpdate);
      // Give the dropped frame a delivery window: nothing may arrive.
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal(p.received.length, before, "the used: -1 frame must never reach the handler");
      await waitFor(() => logs.length > 0, "the -32602 notification error to be logged");
      assert.equal(logs[0].code, -32602, "the parser rejection surfaces as JSON-RPC -32602");
    } finally {
      console.error = origError;
      await dispose(p);
    }
  });
});

// --- 18-02 Task 3: parity + E4 + production-seam wiring ----------------------

describe("protocol freeze (18-02, mirror parity / E4 / seam)", () => {

  it("19-06 draft parity: session_message_chunk accepted by stock AND adapted to chunk ops by the mirror parser", async () => {
    // 19-06 (MSG-01): the stock parser accepts chunk frames (raw member);
    // the production parser adapts them — one content block, no identity
    // fields, chunk _meta belongs to the chunk (T-19-14).
    const stock: unknown[] = [];
    const rp = rawPair();
    const conn = client({ name: "parity-chunk" })
      .onNotification(methods.client.session.update, (ctx) => {
        stock.push(ctx.params);
      })
      .connect(rp.clientStream);
    try {
      const frames = [
        { name: "chunk text", update: { sessionUpdate: "session_message_chunk", messageId: "m", content: { type: "text", text: "x" } } },
        { name: "chunk malformed _meta salvaged", update: { sessionUpdate: "session_message_chunk", messageId: "m", content: { type: "text", text: "x" }, _meta: 42 } },
      ];
      for (const frame of frames) {
        stock.length = 0;
        await sendRaw(rp.inject, sessionUpdateFrame(frame.update));
        await waitFor(() => stock.length === 1, `stock accept of ${frame.name}`);
        const parsed = sessionUpdateParser.parse({ sessionId: "s-raw", update: frame.update });
        const update = (parsed as { update: { messageId: string; contentBlock: Record<string, unknown>; _meta: unknown } }).update;
        assert.equal(update.messageId, "m");
        assert.equal(update.contentBlock.type, "text");
        assert.equal(update.contentBlock.text, "x");
        assert.equal(update._meta, frame.update._meta === 42 ? undefined : frame.update._meta ?? undefined);
        assert.equal("senderSessionId" in update, false, "chunk ops carry no participant fields");
        assert.equal("senderMessageId" in update, false, "chunk ops carry no reference fields");
      }
    } finally {
      conn.close();
      await conn.closed;
    }
  });

  // SDK 2.4.0 shipped cwd/additionalDirectories as plain upstream fields;
  // the wire no longer rejects relative values (the old E4 behavior). The
  // RFD absolute-path MUST is enforced at the presentation layer
  // (childNode.applyDirectories — see test/subagents/childNode.test.ts).
  it("post-2.4.0: relative cwd reaches the handler as a set op", async () => {
    const received: unknown[] = [];
    const rp = rawPair();
    const conn = registerSessionUpdateListener(client({ name: "e4" }), {
      onUpdate: (params) => received.push(params),
    }).connect(rp.clientStream);
    try {
      await sendRaw(rp.inject, sessionUpdateFrame({ sessionUpdate: "subagent_update", sessionId: "c1", cwd: "rel/dir" }));
      await waitFor(() => received.length === 1, "the cwd frame to reach the handler");
      const update = (received[0] as { update: { dirs: { cwd: unknown } } }).update;
      assert.deepEqual(update.dirs.cwd, { kind: "set", value: "rel/dir" });
    } finally {
      conn.close();
      await conn.closed;
    }
  });

  it("E4: cwd:null reaches the handler as {kind:\"clear\"}", async () => {
    const received: unknown[] = [];
    const rp = rawPair();
    const conn = registerSessionUpdateListener(client({ name: "e4c" }), {
      onUpdate: (params) => received.push(params),
    }).connect(rp.clientStream);
    try {
      await sendRaw(rp.inject, sessionUpdateFrame({ sessionUpdate: "subagent_update", sessionId: "c1", cwd: null }));
      await waitFor(() => received.length === 1, "the cwd:null frame to reach the handler");
      const update = (received[0] as { update: unknown }).update;
      assert.ok(isPlainObject(update), "draft params carry an ops object");
      const dirs = isPlainObject(update.dirs) ? update.dirs : undefined;
      assert.ok(dirs, "draft params carry dirs ops");
      assert.deepEqual(dirs.cwd, { kind: "clear" });
    } finally {
      conn.close();
      await conn.closed;
    }
  });

  it("ChatHooks.onUpdate satisfies SessionUpdateSink structurally", () => {
    const hooks: Pick<ChatHooks, "onUpdate"> = { onUpdate: (params) => void params };
    const sink: SessionUpdateSink = hooks;
    sink.onUpdate({});
  });
});
