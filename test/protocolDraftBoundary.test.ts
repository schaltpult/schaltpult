// 18-03 (PROT-02): serialized-frame round-trip fixtures for the draft
// subagents protocol. This file owns BOTH halves of the corpus discipline:
//
//  - Recording (ACP_RECORD_FIXTURES=1, normally skipped): regenerates the
//    committed test/fixtures/protocol/sessions/*.frames.jsonl wire bytes.
//    Client→agent handshake lines are CAPTURED from a real client()↔agent()
//    pair over ndJsonStream (memoryStreamPair); ordinary-root agent→client
//    lines are captured from the mock agent's typed emitter; draft-member
//    lines are exact JSON text (the typed emitter cannot express them).
//  - Replay (18-03 Task 2): reads the committed bytes back and drives them
//    through the production seam (registerSessionUpdateListener).
//
// Direction marking (see test/fixtures/protocol/README.md): every line is a
// JSON-RPC frame; `initialize` / `session/new` frames are client→agent
// baseline bytes, `session/update` frames are agent→client replays.

import {
  client,
  methods,
  ndJsonStream,
  type ClientConnection,
  type SessionUpdate,
} from "@agentclientprotocol/sdk/unstable";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { initializeConnection } from "../src/connection/connection.js";
import { registerSessionUpdateListener } from "../src/protocol/sessionUpdateListener.js";
import { createMockAgent } from "./mocks/agent";
import { memoryStreamPair } from "./mocks/streams";
import { TEST_CLIENT_VERSION } from "./support/testInitialize.js";
import { createWaitFor } from "./support/waitFor.js";

const ROOT = path.resolve(__dirname, "..", "..");
const SESSIONS_DIR = path.join(ROOT, "test", "fixtures", "protocol", "sessions");

// --- committed frame definitions (recorder input; also the committed
// --- expected `raw` values for the replay suite) ------------------------------

type DraftUpdate = Record<string, unknown>;

function sessionUpdateFrame(sessionId: string, update: DraftUpdate): unknown {
  return { jsonrpc: "2.0", method: "session/update", params: { sessionId, update } };
}

/** subagent-dirs: cwd / additionalDirectories patch semantics (A3, RFD). */
const SUBAGENT_DIR_UPDATES: DraftUpdate[] = [
  { sessionUpdate: "subagent_update", sessionId: "d1" },
  { sessionUpdate: "subagent_update", sessionId: "d2", cwd: null },
  { sessionUpdate: "subagent_update", sessionId: "d3", cwd: "/home/u/proj" },
  { sessionUpdate: "subagent_update", sessionId: "d4", cwd: "C:\\work\\agent" },
  { sessionUpdate: "subagent_update", sessionId: "d5", cwd: "\\\\srv\\share\\agent" },
  { sessionUpdate: "subagent_update", sessionId: "d6", additionalDirectories: null },
  { sessionUpdate: "subagent_update", sessionId: "d7", additionalDirectories: [] },
  { sessionUpdate: "subagent_update", sessionId: "d8", additionalDirectories: ["/a", "/b"] },
  { sessionUpdate: "subagent_update", sessionId: "d9", additionalDirectories: ["/only"] },
];

/** message-refs: cross-view message references (2.1.0-closed drift). */
const MESSAGE_REF_UPDATES: DraftUpdate[] = [
  {
    sessionUpdate: "session_message",
    messageId: "m1",
    senderSessionId: "root",
    recipientSessionId: "child",
    senderMessageId: "rm-9",
    recipientMessageId: "pm-2",
  },
  {
    sessionUpdate: "session_message_chunk",
    messageId: "m2",
    content: { type: "text", text: "ref reply" },
    _meta: { replyTo: "rm-9" },
  },
];

/** root-updates: the E10 ordinary-root set (typed emitter) + the two draft
 * state rows the emitter cannot express (appended as exact text). */
const ROOT_E10_UPDATES: SessionUpdate[] = [
  { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "fixture" } },
  { sessionUpdate: "tool_call", toolCallId: "tc-1", title: "Fixture tool", kind: "execute", status: "in_progress", content: [] },
  { sessionUpdate: "tool_call_update", toolCallId: "tc-1", status: "completed" },
  { sessionUpdate: "plan", entries: [{ content: "fixture step", priority: "high", status: "completed" }] },
  { sessionUpdate: "usage_update", used: 10, size: 200 },
  { sessionUpdate: "session_info_update", title: "fixture title" },
  { sessionUpdate: "config_option_update", configOptions: [{ type: "boolean", id: "opt-1", name: "Fixture option", currentValue: true }] },
  { sessionUpdate: "available_commands_update", availableCommands: [{ name: "/fixture", description: "a fixture command" }] },
];

const ROOT_DRAFT_UPDATES: DraftUpdate[] = [
  { sessionUpdate: "subagent_update", sessionId: "c-clear", state: null },
  { sessionUpdate: "subagent_update", sessionId: "c-spawn", state: { state: "spawning", progress: 0.5 } },
];

/** negative: presentation-invalid directory payloads the 2.4.0 wire accepts;
 * childNode.applyDirectories owns the RFD absolute-path rejection. */
const NEGATIVE_UPDATES: DraftUpdate[] = [
  { sessionUpdate: "subagent_update", sessionId: "n1", cwd: "rel/dir" },
  { sessionUpdate: "subagent_update", sessionId: "n2", additionalDirectories: ["/a", "b"] },
  {
    sessionUpdate: "subagent_update",
    sessionId: "n3",
    additionalDirectories: Array.from({ length: 257 }, (_, i) => `/abs-${String(i).padStart(3, "0")}`),
  },
];

const waitFor = createWaitFor(5);

// --- recorder (ACP_RECORD_FIXTURES=1) -----------------------------------------

const SESSION_NEW_PARAMS = { cwd: "/home/buz/proj", mcpServers: [] };

async function recordCorpus(): Promise<void> {
  // Real client()↔agent() pair over two ndJsonStreams (test/mocks/streams).
  const pair = memoryStreamPair();
  const mock = createMockAgent();
  const conn = client({ name: "record" }).connect(pair.clientStream);
  mock.app.connect(pair.agentStream);
  try {
    await initializeConnection(conn, { logLine: () => {} }, TEST_CLIENT_VERSION);
    await conn.agent.request(methods.agent.session.new, SESSION_NEW_PARAMS);
    // Capture the E10 set as real agent→client wire lines.
    for (const update of ROOT_E10_UPDATES) {
      const before = pair.agentToClientLines().length;
      mock.emitSessionUpdate("s-root", update);
      await waitFor(() => pair.agentToClientLines().length > before, `capture of ${update.sessionUpdate}`);
    }
    const handshake = pair.clientToAgentLines();
    const rootCaptured = pair.agentToClientLines();

    const draftLine = (sessionId: string, update: DraftUpdate) =>
      JSON.stringify(sessionUpdateFrame(sessionId, update));

    mkdirSync(SESSIONS_DIR, { recursive: true });
    writeFileSync(
      path.join(SESSIONS_DIR, "subagent-dirs.frames.jsonl"),
      SUBAGENT_DIR_UPDATES.map((u) => draftLine("s-dirs", u)).join("\n") + "\n",
    );
    writeFileSync(
      path.join(SESSIONS_DIR, "message-refs.frames.jsonl"),
      MESSAGE_REF_UPDATES.map((u) => draftLine("s-refs", u)).join("\n") + "\n",
    );
    // Handshake lines first (client→agent baseline bytes), then captures,
    // then the draft rows as exact text.
    writeFileSync(
      path.join(SESSIONS_DIR, "root-updates.frames.jsonl"),
      [...handshake, ...rootCaptured, ...ROOT_DRAFT_UPDATES.map((u) => draftLine("s-root", u))].join("\n") + "\n",
    );
    writeFileSync(
      path.join(SESSIONS_DIR, "negative.frames.jsonl"),
      NEGATIVE_UPDATES.map((u) => draftLine("s-neg", u)).join("\n") + "\n",
    );
  } finally {
    conn.close();
    mock.connection?.close();
    await Promise.allSettled([conn.closed, mock.connection?.closed ?? Promise.resolve()]);
  }
}

const RECORD = process.env.ACP_RECORD_FIXTURES === "1";

(RECORD ? describe : describe.skip)("protocol fixture recorder (18-03)", () => {
  it("regenerates the sessions/*.frames.jsonl corpus from the production harness", async () => {
    await recordCorpus();
  });
});

// --- replay suite (18-03 Task 2) ----------------------------------------------
//
// Replays the committed corpus bytes through the PRODUCTION path only: a real
// client() connection whose session/update handler is registered via
// registerSessionUpdateListener (the seam extension.ts uses). Expected ops are
// committed literals — never recomputed from the parser under test.

type WireFrame = {
  jsonrpc: string;
  id?: number;
  method?: string;
  result?: unknown;
  params?: { sessionId: string; update: unknown };
};

const UNCHANGED = { kind: "unchanged" } as const;
const CLEAR = { kind: "clear" } as const;

function corpusLines(name: string): string[] {
  return readFileSync(path.join(SESSIONS_DIR, `${name}.frames.jsonl`), "utf8")
    .split("\n")
    .filter((line) => line.length > 0);
}

function parseFrame(line: string): WireFrame {
  return JSON.parse(line) as WireFrame;
}

const isClientToAgent = (frame: WireFrame): boolean =>
  frame.method === "initialize" || frame.method === "session/new";
const isSessionUpdate = (frame: WireFrame): boolean => frame.method === "session/update";

/** Client connection over a raw-text-injectable agent→client direction. */
type ReplayPair = {
  inject: WritableStream<Uint8Array>;
  conn: ClientConnection;
  received: unknown[];
};

function replayPair(): ReplayPair {
  const agentToClient = new TransformStream<Uint8Array, Uint8Array>();
  const clientToAgent = new TransformStream<Uint8Array, Uint8Array>();
  const inject = new TransformStream<Uint8Array, Uint8Array>();
  void inject.readable.pipeTo(agentToClient.writable).catch(() => {});
  void clientToAgent.readable.pipeTo(new WritableStream({ write() {} })).catch(() => {});
  const received: unknown[] = [];
  const conn = registerSessionUpdateListener(client({ name: "fixture-replay" }), {
    onUpdate: (params) => received.push(params),
  }).connect(ndJsonStream(clientToAgent.writable, agentToClient.readable));
  return { inject: inject.writable, conn, received };
}

/** Injects one committed corpus line VERBATIM (exact wire bytes). */
async function sendLine(to: WritableStream<Uint8Array>, line: string): Promise<void> {
  const writer = to.getWriter();
  try {
    await writer.write(new TextEncoder().encode(`${line}\n`));
  } finally {
    writer.releaseLock();
  }
}

async function closeConn(conn: ClientConnection): Promise<void> {
  conn.close();
  await conn.closed;
}

/** Replays every session/update line of a corpus; asserts handler ops. */
async function replayCorpus(name: string, expectedUpdates: unknown[]): Promise<void> {
  const lines = corpusLines(name);
  const updates = lines.map(parseFrame).filter(isSessionUpdate);
  assert.equal(
    updates.length,
    expectedUpdates.length,
    `${name}: committed update count must match the expected-ops table`,
  );
  const rp = replayPair();
  try {
    let sent = 0;
    for (const line of lines) {
      if (!isSessionUpdate(parseFrame(line))) continue;
      const before = rp.received.length;
      await sendLine(rp.inject, line);
      await waitFor(() => rp.received.length > before, `${name} frame ${sent} to reach the handler`);
      const params = rp.received[rp.received.length - 1] as { sessionId: string; update: unknown };
      assert.deepEqual(
        params.update,
        expectedUpdates[sent],
        `${name} frame ${sent}: handler ops must equal the committed expected ops`,
      );
      sent += 1;
    }
  } finally {
    await closeConn(rp.conn);
  }
}

// Committed expected ops (hand-written; `raw` references the committed frame
// literals — never parser output).

const SUBAGENT_DIRS_EXPECTED: unknown[] = [
  { childSessionId: "d1", title: UNCHANGED, description: UNCHANGED, capabilities: UNCHANGED, state: UNCHANGED, dirs: { cwd: UNCHANGED, additionalDirectories: UNCHANGED }, _meta: UNCHANGED, raw: SUBAGENT_DIR_UPDATES[0] },
  { childSessionId: "d2", title: UNCHANGED, description: UNCHANGED, capabilities: UNCHANGED, state: UNCHANGED, dirs: { cwd: CLEAR, additionalDirectories: UNCHANGED }, _meta: UNCHANGED, raw: SUBAGENT_DIR_UPDATES[1] },
  { childSessionId: "d3", title: UNCHANGED, description: UNCHANGED, capabilities: UNCHANGED, state: UNCHANGED, dirs: { cwd: { kind: "set", value: "/home/u/proj" }, additionalDirectories: UNCHANGED }, _meta: UNCHANGED, raw: SUBAGENT_DIR_UPDATES[2] },
  { childSessionId: "d4", title: UNCHANGED, description: UNCHANGED, capabilities: UNCHANGED, state: UNCHANGED, dirs: { cwd: { kind: "set", value: "C:\\work\\agent" }, additionalDirectories: UNCHANGED }, _meta: UNCHANGED, raw: SUBAGENT_DIR_UPDATES[3] },
  { childSessionId: "d5", title: UNCHANGED, description: UNCHANGED, capabilities: UNCHANGED, state: UNCHANGED, dirs: { cwd: { kind: "set", value: "\\\\srv\\share\\agent" }, additionalDirectories: UNCHANGED }, _meta: UNCHANGED, raw: SUBAGENT_DIR_UPDATES[4] },
  { childSessionId: "d6", title: UNCHANGED, description: UNCHANGED, capabilities: UNCHANGED, state: UNCHANGED, dirs: { cwd: UNCHANGED, additionalDirectories: CLEAR }, _meta: UNCHANGED, raw: SUBAGENT_DIR_UPDATES[5] },
  { childSessionId: "d7", title: UNCHANGED, description: UNCHANGED, capabilities: UNCHANGED, state: UNCHANGED, dirs: { cwd: UNCHANGED, additionalDirectories: { kind: "set", value: [] } }, _meta: UNCHANGED, raw: SUBAGENT_DIR_UPDATES[6] },
  { childSessionId: "d8", title: UNCHANGED, description: UNCHANGED, capabilities: UNCHANGED, state: UNCHANGED, dirs: { cwd: UNCHANGED, additionalDirectories: { kind: "set", value: ["/a", "/b"] } }, _meta: UNCHANGED, raw: SUBAGENT_DIR_UPDATES[7] },
  { childSessionId: "d9", title: UNCHANGED, description: UNCHANGED, capabilities: UNCHANGED, state: UNCHANGED, dirs: { cwd: UNCHANGED, additionalDirectories: { kind: "set", value: ["/only"] } }, _meta: UNCHANGED, raw: SUBAGENT_DIR_UPDATES[8] },
];

const MESSAGE_REFS_EXPECTED: unknown[] = [
  {
    messageId: "m1",
    senderSessionId: { kind: "set", value: "root" },
    recipientSessionId: { kind: "set", value: "child" },
    senderMessageId: { kind: "set", value: "rm-9" },
    recipientMessageId: { kind: "set", value: "pm-2" },
    content: UNCHANGED,
    _meta: UNCHANGED,
    raw: MESSAGE_REF_UPDATES[0],
  },
  // 19-06: session_message_chunk is adapted at the parser boundary into
  // chunk ops — one content block (fields intact), no participant/reference
  // fields, chunk _meta belongs to the chunk (MSG-01/T-19-14).
  {
    messageId: "m2",
    contentBlock: { type: "text", text: "ref reply" },
    _meta: { replyTo: "rm-9" },
    raw: MESSAGE_REF_UPDATES[1],
  },
];

const ROOT_UPDATES_EXPECTED: unknown[] = [
  ...ROOT_E10_UPDATES, // ordinary-root passthrough (E10 set)
  { childSessionId: "c-clear", title: UNCHANGED, description: UNCHANGED, capabilities: UNCHANGED, state: CLEAR, dirs: { cwd: UNCHANGED, additionalDirectories: UNCHANGED }, _meta: UNCHANGED, raw: ROOT_DRAFT_UPDATES[0] },
  { childSessionId: "c-spawn", title: UNCHANGED, description: UNCHANGED, capabilities: UNCHANGED, state: { kind: "set", value: { kind: "unknown-discriminator", tag: "spawning", payload: { progress: 0.5 } } }, dirs: { cwd: UNCHANGED, additionalDirectories: UNCHANGED }, _meta: UNCHANGED, raw: ROOT_DRAFT_UPDATES[1] },
];

const NEGATIVE_EXPECTED: unknown[] = [
  { childSessionId: "n1", title: UNCHANGED, description: UNCHANGED, capabilities: UNCHANGED, state: UNCHANGED, dirs: { cwd: { kind: "set", value: "rel/dir" }, additionalDirectories: UNCHANGED }, _meta: UNCHANGED, raw: NEGATIVE_UPDATES[0] },
  { childSessionId: "n2", title: UNCHANGED, description: UNCHANGED, capabilities: UNCHANGED, state: UNCHANGED, dirs: { cwd: UNCHANGED, additionalDirectories: { kind: "set", value: ["/a", "b"] } }, _meta: UNCHANGED, raw: NEGATIVE_UPDATES[1] },
  { childSessionId: "n3", title: UNCHANGED, description: UNCHANGED, capabilities: UNCHANGED, state: UNCHANGED, dirs: { cwd: UNCHANGED, additionalDirectories: { kind: "set", value: NEGATIVE_UPDATES[2].additionalDirectories } }, _meta: UNCHANGED, raw: NEGATIVE_UPDATES[2] },
];

describe("protocol draft boundary fixtures (18-03, PROT-02)", () => {
  it("Pitfall 1: the fixture path AND extension.ts register through registerSessionUpdateListener", () => {
    const own = readFileSync(path.join(ROOT, "test", "protocolDraftBoundary.test.ts"), "utf8");
    assert.match(own, /registerSessionUpdateListener\(/, "the replay suite itself must use the production seam");
    const extension = readFileSync(path.join(ROOT, "src", "extension.ts"), "utf8");
    assert.match(extension, /registerSessionUpdateListener\(/);
    assert.ok(
      !extension.includes("methods.client.session.update"),
      "src/extension.ts must contain no direct session/update registration",
    );
  });

  it("T-18-07: host-owned protocol sources contain no type casts on draft fields", () => {
    // Assembled at runtime so this file's own text is not a false positive.
    const cast = new RegExp("\\bas\\s+(unknown\\s+as\\s+)?[A-Za-z_{]");
    for (const file of ["sessionUpdateParser.ts", "subagentWire.ts", "sessionUpdateListener.ts"]) {
      const source = readFileSync(path.join(ROOT, "src", "protocol", file), "utf8");
      const offenders = source
        .split("\n")
        .filter((line) => !/^\s*(import\b|\/\/|\*|\/\*)/.test(line))
        .filter((line) => cast.test(line));
      assert.deepEqual(
        offenders,
        [],
        `${file} must not type-cast draft values (T-18-07); narrow with a schema.safeParse instead`,
      );
    }
  });

  it("byte-level: live handshake bytes equal the committed client→agent frames (SC-3 re-proof)", async () => {
    const pair = memoryStreamPair();
    const mock = createMockAgent();
    const conn = client({ name: "replay-baseline" }).connect(pair.clientStream);
    mock.app.connect(pair.agentStream);
    try {
      await initializeConnection(conn, { logLine: () => {} }, TEST_CLIENT_VERSION);
      await conn.agent.request(methods.agent.session.new, SESSION_NEW_PARAMS);
      const baseline = corpusLines("root-updates").filter((line) => isClientToAgent(parseFrame(line)));
      assert.ok(baseline.length >= 2, "root-updates must carry the initialize + session/new baseline");
      assert.deepEqual(
        pair.clientToAgentLines(),
        baseline,
        "the live root handshake must serialize to exactly the committed bytes",
      );
    } finally {
      await closeConn(conn);
      mock.connection?.close();
      await Promise.allSettled([conn.closed, mock.connection?.closed ?? Promise.resolve()]);
    }
  });

  it("ops-level: subagent-dirs corpus yields the committed directory patch ops", async () => {
    await replayCorpus("subagent-dirs", SUBAGENT_DIRS_EXPECTED);
  });

  it("ops-level: message-refs corpus preserves cross-view refs intact", async () => {
    await replayCorpus("message-refs", MESSAGE_REFS_EXPECTED);
  });

  it("ops-level: root-updates corpus passes E10 through and clears/keeps draft state", async () => {
    await replayCorpus("root-updates", ROOT_UPDATES_EXPECTED);
  });

  it("post-2.4.0: presentation-invalid directory payloads parse and deliver as set ops", async () => {
    // SDK 2.4.0 owns the cwd/additionalDirectories wire shape: these rows
    // used to be -32602 rejections, but now parse and reach the handler —
    // childNode.applyDirectories owns the RFD absolute-path rejection
    // (diagnosed, never presented; see test/subagents/childNode.test.ts).
    await replayCorpus("negative", NEGATIVE_EXPECTED);
  });
});
