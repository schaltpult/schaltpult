// V4 P: v2 initialize request shape, capability/auth-method mapping, and the
// three failure modes the v2 SDK cannot distinguish by itself.

import assert from "node:assert/strict";
import {
  RequestError,
  type ClientConnection,
} from "@agentclientprotocol/sdk/experimental/v2/unstable";
import {
  mapV2InitializeError,
  mapV2Capabilities,
  observeInitializeExchange,
  parseV2AuthMethods,
  v2ClientProfile,
  v2InitializeRequest,
  initializeConnectionV2,
} from "../src/protocol/v2/initialize.js";
import {
  MalformedInitializeResponseError,
  ProtocolVersionMismatchError,
} from "../src/connection/connection.js";

const profile = v2ClientProfile("test-client", "9.9.9");

function fakeConnection(
  request: (method: string, params: unknown) => Promise<unknown>,
): { conn: ClientConnection; closedWith: unknown[] } {
  const closedWith: unknown[] = [];
  const conn = {
    agent: { request },
    close: (error?: unknown) => closedWith.push(error),
    signal: new AbortController().signal,
    closed: Promise.resolve(),
  } as unknown as ClientConnection;
  return { conn, closedWith };
}

const validResponse = {
  protocolVersion: 2,
  info: { name: "v2-agent", version: "1" },
  capabilities: {
    session: {
      prompt: { image: {}, audio: {}, embeddedContext: {} },
      mcp: { stdio: {}, http: {} },
      delete: {},
      additionalDirectories: {},
    },
    auth: {},
    providers: {},
  },
  authMethods: [],
};

describe("v2 initialize (V4)", () => {
  it("sends protocolVersion 2, info and the handled client capabilities only", () => {
    const request = v2InitializeRequest(profile);
    assert.equal(request.protocolVersion, 2);
    assert.deepEqual(request.info, { name: "test-client", version: "9.9.9", title: "Schaltpult" });
    assert.deepEqual(request.capabilities, {
      auth: { terminal: {} }, session: { rewind: {} },
      elicitation: { form: {}, url: {} },
    });
    assert.equal(JSON.stringify(request).includes("subagents"), false);
  });

  it("advertises only the elicitation modes the host handles", () => {
    const request = v2InitializeRequest(v2ClientProfile("browser", "1", { form: true, url: false }));
    assert.deepEqual(request.capabilities?.elicitation, { form: {} });
    const none = v2InitializeRequest(v2ClientProfile("browser", "1", { form: false, url: false }));
    assert.deepEqual(none.capabilities, { auth: { terminal: {} }, session: { rewind: {} } });
  });

  it("maps capabilities by presence, with the session baseline implied", () => {
    const caps = mapV2Capabilities(validResponse.capabilities);
    assert.equal(caps.session, true);
    assert.equal(caps.sessionList, true);
    assert.equal(caps.sessionResume, true);
    assert.equal(caps.sessionClose, true);
    assert.equal(caps.loadSession, true, "v2 resume + replayFrom is the replay-capable reopen");
    assert.equal(caps.prompt, true);
    assert.equal(caps.promptImage, true);
    assert.equal(caps.promptAudio, true);
    assert.equal(caps.promptEmbeddedContext, true);
    assert.equal(caps.sessionDelete, true);
    assert.equal(caps.additionalDirectories, true);
    assert.equal(caps.mcpStdio, true);
    assert.equal(caps.mcpHttp, true);
    assert.equal(caps.auth, true);
    assert.equal(caps.providers, true);
  });

  it("treats omitted/null session and prompt groups as unsupported", () => {
    const caps = mapV2Capabilities({ session: null, auth: null });
    assert.equal(caps.session, false);
    assert.equal(caps.loadSession, false);
    assert.equal(caps.sessionList, false);
    assert.equal(caps.sessionResume, false);
    assert.equal(caps.prompt, false);
    assert.equal(caps.promptImage, false);
    assert.equal(caps.sessionDelete, false);
    assert.equal(caps.mcpStdio, false);
    assert.equal(caps.auth, false);
  });

  it("maps the held-prompt cancel extension by object presence", () => {
    const withMeta = (meta: unknown) => mapV2Capabilities({ session: { prompt: { _meta: meta } } });
    assert.equal(withMeta({ "dev.schaltpult/heldPromptCancel": {} }).heldPromptCancel, true);
    assert.equal(withMeta({ "dev.schaltpult/heldPromptCancel": null }).heldPromptCancel, false);
    assert.equal(withMeta({ "dev.schaltpult/heldPromptCancel": "yes" }).heldPromptCancel, false);
    assert.equal(withMeta({}).heldPromptCancel, false);
    assert.equal(mapV2Capabilities({ session: { prompt: { _meta: null } } }).heldPromptCancel, false,
      "a null _meta is unsupported");
    assert.equal(mapV2Capabilities({ session: { prompt: {} } }).heldPromptCancel, false,
      "an absent _meta is unsupported");
  });

  it("parses v2 auth methods: methodId, required type, terminal env as a record", () => {
    const methods = parseV2AuthMethods([
      { methodId: "agent-login", type: "agent", name: "Agent login", description: "d" },
      {
        methodId: "terminal-login",
        type: "terminal",
        name: "Terminal login",
        args: ["--login"],
        env: [{ name: "TOKEN", value: "secret" }, { name: "MODE", value: "1" }],
      },
      { methodId: "no-type", name: "Bad" },
      { methodId: "unknown", type: "future", name: "Unknown" },
      { methodId: "malformed-env", type: "terminal", name: "Bad env", env: { TOKEN: "x" } },
    ]);
    assert.deepEqual(methods, [
      { id: "agent-login", name: "Agent login", type: "agent", description: "d" },
      {
        id: "terminal-login",
        name: "Terminal login",
        type: "terminal",
        args: ["--login"],
        env: { TOKEN: "secret", MODE: "1" },
      },
    ]);
  });

  it("drops a terminal auth method with a duplicate env name", () => {
    const methods = parseV2AuthMethods([{
      methodId: "terminal-login",
      type: "terminal",
      name: "Terminal login",
      env: [{ name: "TOKEN", value: "a" }, { name: "TOKEN", value: "b" }],
    }]);
    assert.deepEqual(methods, []);
  });

  it("maps a -32022 to an error naming the agent's supported versions", () => {
    const mapped = mapV2InitializeError(
      new RequestError(-32022, "Unsupported protocol version", { requested: 2, supported: [1] }),
      undefined,
    );
    assert.equal(mapped instanceof ProtocolVersionMismatchError, false);
    assert.match(mapped.message, /supports protocol version\(s\) 1/);
  });

  it("maps the SDK's v1-reply rejection to ProtocolVersionMismatchError(received: 1)", () => {
    const mapped = mapV2InitializeError(
      new RequestError(-32600, "Invalid request", { expectedProtocolVersion: 2, receivedProtocolVersion: 1 }),
      undefined,
    );
    assert.ok(mapped instanceof ProtocolVersionMismatchError);
    assert.equal(mapped.received, 1);
  });

  it("uses the raw initialize frame when the SDK's parse error hides the version", () => {
    const parseError = new Error("invalid"); parseError.name = "ZodError";
    const mapped = mapV2InitializeError(parseError, 1);
    assert.ok(mapped instanceof ProtocolVersionMismatchError);
    assert.equal(mapped.received, 1);
    const malformed = mapV2InitializeError(parseError, 2);
    assert.ok(malformed instanceof MalformedInitializeResponseError);
  });

  it("observes a v1 reply's protocolVersion before the SDK parses it", async () => {
    const incoming = [
      { jsonrpc: "2.0", id: 1, result: { protocolVersion: 1, agentInfo: { name: "old", version: "1" } } },
      { jsonrpc: "2.0", method: "session/update", params: { sessionId: "s", update: { sessionUpdate: "state_update", state: "idle" } } },
    ];
    const readable = new ReadableStream<unknown>({
      start(controller) {
        for (const message of incoming) controller.enqueue(message);
        controller.close();
      },
    });
    const observed = observeInitializeExchange({
      readable,
      writable: new WritableStream(),
    } as never);
    assert.equal(observed.protocolVersion(), undefined);
    const seen: unknown[] = [];
    const reader = observed.stream.readable.getReader();
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      seen.push(next.value);
    }
    assert.deepEqual(seen, incoming);
    assert.equal(observed.protocolVersion(), 1);
  });

  it("returns the mapped InitializeResult and logs the greeting", async () => {
    const { conn } = fakeConnection(async (method) => {
      assert.equal(method, "initialize");
      return validResponse;
    });
    const lines: string[] = [];
    const result = await initializeConnectionV2(conn, { logLine: (line) => lines.push(line) }, profile);
    assert.equal(result.protocolVersion, 2);
    assert.deepEqual(result.agentInfo, { name: "v2-agent", version: "1" });
    assert.equal(result.capabilities.sessionResume, true);
    assert.deepEqual(result.authMethods, []);
    assert.deepEqual(lines, ["v2-agent 1"]);
  });

  it("closes the connection and throws on a v1 reply", async () => {
    const parseError = new Error("invalid"); parseError.name = "ZodError";
    const { conn, closedWith } = fakeConnection(async () => { throw parseError; });
    let observed = 1;
    await assert.rejects(
      initializeConnectionV2(conn, { logLine: () => {}, observedProtocolVersion: () => observed }, profile),
      (error: unknown) => error instanceof ProtocolVersionMismatchError && error.received === 1,
    );
    observed = 2;
    assert.equal(closedWith.length, 1);
  });

  it("classifies a malformed v2 reply as MalformedInitializeResponseError", async () => {
    const { conn } = fakeConnection(async () => ({
      protocolVersion: 2,
      info: { name: "x" },
      capabilities: {},
    }));
    await assert.rejects(
      initializeConnectionV2(conn, { logLine: () => {} }, profile),
      MalformedInitializeResponseError,
    );
  });
});
