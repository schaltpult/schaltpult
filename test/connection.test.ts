// initialize handshake: version mismatch, malformed response, closed-before-
// response — all explicit errors, no silent hang.

import assert from "node:assert";
import { client } from "@agentclientprotocol/sdk/unstable";
import {
  initializeConnection,
  mapAgentCapabilities,
  parseAuthMethods,
  parsePermissionOptions,
  ProtocolVersionMismatchError,
  MalformedInitializeResponseError,
} from "../src/connection/connection.js";
import { parseUrlView } from "../src/protocol/elicitationRequest.js";
import { createMockAgent, DEFAULT_INITIALIZE_RESPONSE } from "./mocks/agent.js";
import { TEST_CLIENT_VERSION } from "./support/testInitialize.js";

function connect(mock = createMockAgent()) {
  const app = client({ name: "test" }).connect(mock.app);
  return { mock, conn: app };
}

describe("initializeConnection", () => {
  it("returns protocol info, capabilities, and logs one agentInfo line", async () => {
    const { conn, mock } = connect();
    const lines: string[] = [];
    const init = await initializeConnection(conn, { logLine: (l) => lines.push(l) }, TEST_CLIENT_VERSION);
    assert.strictEqual(init.protocolVersion, 1);
    assert.strictEqual(init.capabilities.loadSession, false);
    assert.deepStrictEqual(lines, ["mock 0"]);
    assert.strictEqual(mock.received.initialize[0].clientInfo?.version, "0.0.0-test");
    assert.strictEqual(mock.received.initialize[0].clientInfo?.name, "vscode-schaltpult");
    conn.close();
  });

  it("advertises auth.terminal without filesystem or terminal services (T-2-12)", async () => {
    const mock = createMockAgent();
    const app = client({ name: "test" }).connect(mock.app);
    await initializeConnection(app, { logLine: () => {} }, TEST_CLIENT_VERSION);
    // The SDK client normalizes absent capability fields to falsy defaults
    // (fs.*: false, terminal: false) — falsy means not advertised. What we
    // assert: service capabilities remain disabled.
    const caps = mock.received.initialize[0].clientCapabilities as Record<string, unknown>;
    assert.strictEqual((caps.auth as Record<string, unknown> | undefined)?.terminal, true);
    assert.deepStrictEqual(caps.subagents, {});
    assert.notStrictEqual(caps.terminal, true);
    const fsCaps = caps.fs as Record<string, unknown> | undefined;
    assert.ok(!fsCaps || (fsCaps.readTextFile !== true && fsCaps.writeTextFile !== true));
    app.close();
  });

  it("captures advertised authMethods from the initialize response", async () => {
    const mock = createMockAgent({
      initialize: {
        ...DEFAULT_INITIALIZE_RESPONSE,
        authMethods: [
          { id: "a", name: "Agent login" }, // missing type → agent
          { id: "t", name: "Terminal login", type: "terminal", args: ["--login"], env: { X: "1" } },
        ],
      },
    });
    const app = client({ name: "test" }).connect(mock.app);
    const init = await initializeConnection(app, { logLine: () => {} }, TEST_CLIENT_VERSION);
    assert.deepStrictEqual(init.authMethods, [
      { id: "a", name: "Agent login", type: "agent" },
      { id: "t", name: "Terminal login", type: "terminal", args: ["--login"], env: { X: "1" } },
    ]);
    app.close();
  });

  it("rejects and closes on protocolVersion mismatch", async () => {
    const { conn } = connect(
      createMockAgent({
        initialize: { ...DEFAULT_INITIALIZE_RESPONSE, protocolVersion: 2 },
      }),
    );
    await assert.rejects(
      initializeConnection(conn, { logLine: () => {} }, TEST_CLIENT_VERSION),
      ProtocolVersionMismatchError,
    );
    assert.ok(conn.signal.aborted, "connection closed after mismatch");
  });

  it("rejects on a malformed (non-number) protocolVersion", async () => {
    const { conn } = connect(
      createMockAgent({
        initialize: {
          ...DEFAULT_INITIALIZE_RESPONSE,
          protocolVersion: undefined as unknown as number,
        },
      }),
    );
    await assert.rejects(
      initializeConnection(conn, { logLine: () => {} }, TEST_CLIENT_VERSION),
      MalformedInitializeResponseError,
    );
    assert.ok(conn.signal.aborted);
  });

  it("accepts an absent or null agentInfo and rejects a malformed one", async () => {
    for (const agentInfo of [undefined, null]) {
      const { conn } = connect(createMockAgent({ initialize: { ...DEFAULT_INITIALIZE_RESPONSE, agentInfo } }));
      const init = await initializeConnection(conn, { logLine: () => {} }, TEST_CLIENT_VERSION);
      assert.equal(init.agentInfo, undefined);
      conn.close();
    }
    const { conn } = connect(createMockAgent({
      initialize: { ...DEFAULT_INITIALIZE_RESPONSE, agentInfo: { name: "x" } as unknown as { name: string; version: string } },
    }));
    await assert.rejects(initializeConnection(conn, { logLine: () => {} }, TEST_CLIENT_VERSION), Error);
  });

  it("rejects (no silent hang) when the connection closes before a response", async () => {
    const { conn } = connect();
    const pending = initializeConnection(conn, { logLine: () => {} }, TEST_CLIENT_VERSION);
    conn.close();
    await assert.rejects(pending);
  });

  it("maps capabilities per §2.4", () => {
    const rec = mapAgentCapabilities({
      loadSession: true,
      promptCapabilities: {},
      mcpCapabilities: null,
      sessionCapabilities: "garbage",
      auth: undefined,
      providers: { x: 1 },
      nes: false as unknown as object,
    });
    assert.deepStrictEqual(rec, {
      loadSession: true,
      prompt: true,
      mcp: false,
      session: false,
      sessionList: false,
      sessionResume: false,
      sessionClose: false,
      auth: false,
      providers: true,
      nes: false,
      promptImage: false,
      promptAudio: false,
      promptEmbeddedContext: false,
    });
  });

  it("parseAuthMethods ignores malformed entries", () => {
    assert.deepStrictEqual(
      parseAuthMethods([
        "nope",
        { id: "ok", name: "OK" },
        { id: 42, name: "bad id" },
        { name: "no id" },
        { id: "bad-terminal", name: "Bad terminal", type: "terminal", args: "--login" },
        { id: "bad-env", name: "Bad env", type: "terminal", env: { X: 1 } },
        { id: "unknown", name: "Unknown", type: "carrier-pigeon" },
        null,
      ]),
      [{ id: "ok", name: "OK", type: "agent" }],
    );
    assert.deepStrictEqual(parseAuthMethods(undefined), []);
    assert.deepStrictEqual(parseAuthMethods("garbage"), []);
  });
});

describe("parseUrlView (WR-03 over-cap fallback)", () => {
  it("an over-cap URL yields a truncated display string with the opener disabled — never undefined/empty", () => {
    const view = parseUrlView(`https://x.example/${"a".repeat(2100)}`);
    assert.ok(view, "over-cap URLs still produce a card view");
    assert.equal(view.url.length, 2049); // 2048 chars + ellipsis
    assert.ok(view.url.endsWith("…"));
    assert.equal(view.urlOpenable, false);
  });
});

describe("parsePermissionOptions", () => {
  const cases: { label: string; input: unknown; expected: unknown[] }[] = [
    { label: "non-array string", input: "junk", expected: [] },
    { label: "undefined", input: undefined, expected: [] },
    { label: "null", input: null, expected: [] },
    { label: "plain object", input: { optionId: "a", name: "A" }, expected: [] },
    { label: "empty array", input: [], expected: [] },
    {
      label: "mixed malformed and valid entries",
      input: [
        null,
        "nope",
        [],
        { name: "no id" },
        { optionId: "no-name" },
        { optionId: 7, name: "bad id" },
        { optionId: "allow", name: "Allow" },
        { optionId: "deny", name: "Deny", kind: "reject_once" },
      ],
      expected: [
        { optionId: "allow", name: "Allow", kind: "other" },
        { optionId: "deny", name: "Deny", kind: "reject_once" },
      ],
    },
  ];

  it("keeps only entries with string optionId/name and defaults kind to other", () => {
    for (const c of cases) {
      assert.deepStrictEqual(parsePermissionOptions(c.input), c.expected, c.label);
    }
  });
});
