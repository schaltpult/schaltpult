// V1 protocol port: every AcpPeer method is the same SDK call the call sites
// made before the seam, and PeerCapabilities maps the v1 markers.

import assert from "node:assert/strict";
import { methods, type ClientConnection } from "@agentclientprotocol/sdk/unstable";
import { createV1Peer } from "../src/protocol/v1/peer.js";
import { mapPeerCapabilities, type ClientProfile } from "../src/connection/connection.js";

type RecordedCall = {
  kind: "request" | "notify" | "close";
  method?: string;
  params?: unknown;
  options?: unknown;
};

function recordingConnection(
  response: (method: string) => unknown = () => ({}),
): { conn: ClientConnection; calls: RecordedCall[]; signal: AbortSignal; closed: Promise<void> } {
  const calls: RecordedCall[] = [];
  const controller = new AbortController();
  const closed = Promise.resolve();
  const conn = {
    agent: {
      request: async (method: string, params: unknown, options?: unknown) => {
        calls.push({ kind: "request", method, params, options });
        return response(method);
      },
      notify: async (method: string, params: unknown) => {
        calls.push({ kind: "notify", method, params });
      },
    },
    signal: controller.signal,
    closed,
    close: () => {
      calls.push({ kind: "close" });
    },
  } as unknown as ClientConnection;
  return { conn, calls, signal: controller.signal, closed };
}

const PROFILE: ClientProfile = {
  clientInfo: { name: "port-test", version: "1.2.3" },
  clientCapabilities: { auth: { terminal: true } },
};

const INIT_RESPONSE = {
  protocolVersion: 1,
  agentInfo: { name: "mock", version: "1" },
  agentCapabilities: {},
  authMethods: [],
};

function makePeer(
  conn: ClientConnection,
  profile: ClientProfile | undefined = PROFILE,
) {
  return createV1Peer(conn, profile, { clientVersion: "9.9.9", logLine: () => {} });
}

describe("V1 AcpPeer wire calls", () => {
  it("initialize sends protocolVersion 1 with the configured client profile", async () => {
    const { conn, calls } = recordingConnection(() => INIT_RESPONSE);
    const peer = makePeer(conn);
    const init = await peer.initialize();
    assert.equal(peer.protocolVersion, 1);
    assert.deepEqual(calls, [{
      kind: "request",
      method: methods.agent.initialize,
      params: {
        protocolVersion: 1,
        clientCapabilities: PROFILE.clientCapabilities,
        clientInfo: PROFILE.clientInfo,
      },
      options: undefined,
    }]);
    assert.equal(init.protocolVersion, 1);
    assert.deepEqual(init.agentInfo, { name: "mock", version: "1" });
  });

  it("newSession sends session/new with cwd and an empty mcpServers list", async () => {
    const { conn, calls } = recordingConnection(() => ({ sessionId: "s1" }));
    const peer = makePeer(conn);
    const signal = new AbortController().signal;
    const session = await peer.newSession({ cwd: "/ws", signal });
    assert.equal(session.sessionId, "s1");
    assert.deepEqual(calls, [{
      kind: "request",
      method: methods.agent.session.new,
      params: { cwd: "/ws", mcpServers: [] },
      options: { cancellationSignal: signal },
    }]);
  });

  it("openSession(load) sends session/load with mcpServers: []", async () => {
    const first = recordingConnection();
    await makePeer(first.conn).openSession({ mode: "load", sessionId: "s1", cwd: "/ws" });
    assert.deepEqual(first.calls, [{
      kind: "request",
      method: methods.agent.session.load,
      params: { sessionId: "s1", cwd: "/ws", mcpServers: [] },
      options: { cancellationSignal: undefined },
    }]);
  });

  it("openSession(resume) sends session/resume with mcpServers: []", async () => {
    const second = recordingConnection();
    await makePeer(second.conn).openSession({ mode: "resume", sessionId: "s1", cwd: "/ws" });
    assert.deepEqual(second.calls, [{
      kind: "request",
      method: methods.agent.session.resume,
      params: { sessionId: "s1", cwd: "/ws", mcpServers: [] },
      options: { cancellationSignal: undefined },
    }]);
  });

  it("listSessions sends cwd plus the cursor only when present", async () => {
    const { conn, calls } = recordingConnection(() => ({ sessions: [] }));
    const peer = makePeer(conn);
    await peer.listSessions({ cwd: "/ws" });
    await peer.listSessions({ cwd: "/ws", cursor: "next" });
    assert.deepEqual(calls, [
      {
        kind: "request",
        method: methods.agent.session.list,
        params: { cwd: "/ws" },
        options: { cancellationSignal: undefined },
      },
      {
        kind: "request",
        method: methods.agent.session.list,
        params: { cwd: "/ws", cursor: "next" },
        options: { cancellationSignal: undefined },
      },
    ]);
  });

  it("prompt sends session/prompt with the blocks and the cancellation signal", async () => {
    const { conn, calls } = recordingConnection(() => ({ stopReason: "end_turn" }));
    const peer = makePeer(conn);
    const signal = new AbortController().signal;
    const blocks = [{ type: "text" as const, text: "hi" }];
    const response = await peer.prompt({ sessionId: "s1", prompt: blocks, signal });
    assert.equal(response.stopReason, "end_turn");
    assert.deepEqual(calls, [{
      kind: "request",
      method: methods.agent.session.prompt,
      params: { sessionId: "s1", prompt: blocks },
      options: { cancellationSignal: signal },
    }]);
  });

  it("setTitle sends session/set_title and returns the stored title", async () => {
    const { conn, calls } = recordingConnection(() => ({ title: "Stored" }));
    const signal = new AbortController().signal;
    assert.equal(await makePeer(conn).setTitle("s1", " Stored ", signal), "Stored");
    assert.deepEqual(calls, [{
      kind: "request",
      method: methods.agent.session.setTitle,
      params: { sessionId: "s1", title: " Stored " },
      options: { cancellationSignal: signal },
    }]);
  });

  it("has no rewindSession: session/rewind is v2 only", () => {
    const { conn } = recordingConnection(() => ({}));
    assert.equal(makePeer(conn).rewindSession, undefined);
  });

  it("forkSession sends session/fork, with a cursor only when one is given", async () => {
    const { conn, calls } = recordingConnection(() => ({ sessionId: "s2" }));
    assert.equal(await makePeer(conn).forkSession({ sessionId: "s1", cwd: "/ws", cursorId: "cur" }), "s2");
    await makePeer(conn).forkSession({ sessionId: "s1", cwd: "/ws" });
    assert.deepEqual(calls.map((call) => [call.method, call.params]), [
      ["session/fork", { sessionId: "s1", cwd: "/ws", mcpServers: [], cursorId: "cur" }],
      ["session/fork", { sessionId: "s1", cwd: "/ws", mcpServers: [] }],
    ]);
  });

  it("cancel is a session/cancel notification", async () => {
    const { conn, calls } = recordingConnection();
    await makePeer(conn).cancel("s1");
    assert.deepEqual(calls, [{
      kind: "notify",
      method: methods.agent.session.cancel,
      params: { sessionId: "s1" },
    }]);
  });

  it("closeSession sends session/close", async () => {
    const { conn, calls } = recordingConnection();
    await makePeer(conn).closeSession("s1");
    assert.deepEqual(calls, [{
      kind: "request",
      method: methods.agent.session.close,
      params: { sessionId: "s1" },
      options: undefined,
    }]);
  });

  it("setMode sends the legacy session/set_mode params", async () => {
    const { conn, calls } = recordingConnection();
    const signal = new AbortController().signal;
    await makePeer(conn).setMode!("s1", "code", signal);
    assert.deepEqual(calls, [{
      kind: "request",
      method: methods.agent.session.setMode,
      params: { sessionId: "s1", modeId: "code" },
      options: { cancellationSignal: signal },
    }]);
  });

  it("setConfigOption sends configId/value with the cancellation signal", async () => {
    const { conn, calls } = recordingConnection(() => ({ configOptions: [] }));
    const signal = new AbortController().signal;
    const response = await makePeer(conn).setConfigOption({
      sessionId: "s1",
      configId: "model",
      value: "fast",
      signal,
    });
    assert.deepEqual(response, { configOptions: [] });
    assert.deepEqual(calls, [{
      kind: "request",
      method: methods.agent.session.setConfigOption,
      params: { sessionId: "s1", configId: "model", value: "fast" },
      options: { cancellationSignal: signal },
    }]);
  });

  it("sends an on/off value with its type, also for a new session", async () => {
    const { conn, calls } = recordingConnection(() => ({ sessionId: "s1", configOptions: [] }));
    const peer = makePeer(conn);
    const signal = new AbortController().signal;
    await peer.setConfigOption({ sessionId: "s1", configId: "fast", value: false, valueType: "boolean", signal });
    await peer.newSession({ cwd: "/w", signal, configOptions: [{ configId: "fast", value: true }, { configId: "model", value: "x" }] });
    assert.deepEqual(calls.map((call) => call.params), [
      { sessionId: "s1", configId: "fast", type: "boolean", value: false },
      { cwd: "/w", mcpServers: [], configOptions: [{ configId: "fast", type: "boolean", value: true }, { configId: "model", value: "x" }] },
    ]);
  });

  it("authenticate sends the methodId", async () => {
    const { conn, calls } = recordingConnection();
    const signal = new AbortController().signal;
    await makePeer(conn).authenticate("agent-login", signal);
    assert.deepEqual(calls, [{
      kind: "request",
      method: methods.agent.authenticate,
      params: { methodId: "agent-login" },
      options: { cancellationSignal: signal },
    }]);
  });
});

describe("PeerCapabilities mapping", () => {
  it("maps the four added v1 markers", () => {
    const caps = mapPeerCapabilities({
      sessionCapabilities: { delete: {}, additionalDirectories: {} },
      mcpCapabilities: { http: true },
    });
    assert.equal(caps.sessionDelete, true);
    assert.equal(caps.additionalDirectories, true);
    assert.equal(caps.mcpStdio, true);
    assert.equal(caps.mcpHttp, true);
  });

  it("treats malformed or absent markers as unsupported; mcpStdio stays implicit", () => {
    const caps = mapPeerCapabilities({
      sessionCapabilities: { delete: true, additionalDirectories: "yes" },
      mcpCapabilities: { http: "true" },
    });
    assert.equal(caps.sessionDelete, false);
    assert.equal(caps.additionalDirectories, false);
    assert.equal(caps.mcpStdio, true);
    assert.equal(caps.mcpHttp, false);
    assert.equal(caps.heldPromptCancel, false, "the v2-only extension is never advertised on v1");
    assert.equal(mapPeerCapabilities(undefined).mcpStdio, true);
  });

  it("maps sessionCapabilities.title only when it is an object", () => {
    assert.equal(mapPeerCapabilities({ sessionCapabilities: { title: {} } }).sessionTitle, true);
    for (const bad of [undefined, null, false, true, "yes", [], 0]) {
      assert.equal(
        mapPeerCapabilities({ sessionCapabilities: { title: bad } }).sessionTitle,
        false,
        `sessionCapabilities.title=${JSON.stringify(bad)}`,
      );
    }
    assert.equal(mapPeerCapabilities({ sessionCapabilities: null }).sessionTitle, false);
  });

  it("keeps every existing CapabilityRecord field's meaning", () => {
    const caps = mapPeerCapabilities({
      loadSession: true,
      promptCapabilities: { image: true, audio: false, embeddedContext: true },
      mcpCapabilities: {},
      sessionCapabilities: { list: {}, resume: {} },
      auth: {},
      providers: {},
      nes: {},
    });
    assert.equal(caps.loadSession, true);
    assert.equal(caps.prompt, true);
    assert.equal(caps.mcp, true);
    assert.equal(caps.session, true);
    assert.equal(caps.sessionList, true);
    assert.equal(caps.sessionResume, true);
    assert.equal(caps.sessionClose, false);
    assert.equal(caps.auth, true);
    assert.equal(caps.providers, true);
    assert.equal(caps.nes, true);
    assert.equal(caps.promptImage, true);
    assert.equal(caps.promptAudio, false);
    assert.equal(caps.promptEmbeddedContext, true);
  });
});
