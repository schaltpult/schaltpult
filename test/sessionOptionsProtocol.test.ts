// Session options protocol surface: capability advertisement (v1/v2), the
// `session/options` wire call, and initial `configOptions` on `session/new`
// including each version's entry shape.

import assert from "node:assert/strict";
import { methods, type ClientConnection } from "@agentclientprotocol/sdk/unstable";
import { mapPeerCapabilities, type ClientProfile } from "../src/connection/connection.js";
import { mapV2Capabilities, v2ClientProfile } from "../src/protocol/v2/initialize.js";
import { createV1Peer } from "../src/protocol/v1/peer.js";
import { createV2Peer } from "../src/protocol/v2/peer.js";

type RecordedCall = {
  kind: "request" | "notify";
  method?: string;
  params?: unknown;
  options?: unknown;
};

function recordingConnection(response: (method: string) => unknown = () => ({})): {
  conn: ClientConnection;
  calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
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
    signal: new AbortController().signal,
    closed: Promise.resolve(),
    close: () => {},
  } as unknown as ClientConnection;
  return { conn, calls };
}

function recordingV2Connection(response: (method: string) => unknown = () => ({})): {
  conn: Parameters<typeof createV2Peer>[0];
  calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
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
    signal: new AbortController().signal,
    closed: Promise.resolve(),
    close: () => {},
  } as unknown as Parameters<typeof createV2Peer>[0];
  return { conn, calls };
}

const PROFILE: ClientProfile = {
  clientInfo: { name: "port-test", version: "1.2.3" },
  clientCapabilities: { auth: { terminal: true } },
};

describe("session options capability mapping", () => {
  it("v1 advertises sessionOptions only when sessionCapabilities.options is an object", () => {
    assert.equal(mapPeerCapabilities({ sessionCapabilities: { options: {} } }).sessionOptions, true);
    for (const bad of [undefined, null, false, true, "yes", [], 0]) {
      assert.equal(
        mapPeerCapabilities({ sessionCapabilities: { options: bad } }).sessionOptions,
        false,
        `sessionCapabilities.options=${JSON.stringify(bad)}`,
      );
    }
    assert.equal(mapPeerCapabilities({ sessionCapabilities: null }).sessionOptions, false);
    assert.equal(mapPeerCapabilities(undefined).sessionOptions, false);
  });

  it("v2 advertises sessionOptions only when session.options is an object", () => {
    assert.equal(mapV2Capabilities({ session: { options: {} } }).sessionOptions, true);
    for (const bad of [undefined, null, false, true, "yes", [], 0]) {
      assert.equal(
        mapV2Capabilities({ session: { options: bad } }).sessionOptions,
        false,
        `session.options=${JSON.stringify(bad)}`,
      );
    }
    assert.equal(mapV2Capabilities({ session: null }).sessionOptions, false);
    assert.equal(mapV2Capabilities({}).sessionOptions, false);
  });
});

describe("session options peer wire shape", () => {
  it("v1 session/options sends cwd only with the cancellation signal", async () => {
    const { conn, calls } = recordingConnection(() => ({
      modes: { currentModeId: "m1", availableModes: [{ id: "m1", name: "Plan" }] },
      configOptions: [],
    }));
    const peer = createV1Peer(conn, PROFILE, { clientVersion: "9.9.9", logLine: () => {} });
    const signal = new AbortController().signal;
    const response = await peer.sessionOptions({ cwd: "/ws", signal });
    assert.deepEqual(response, {
      modes: { currentModeId: "m1", availableModes: [{ id: "m1", name: "Plan" }] },
      configOptions: [],
    });
    assert.deepEqual(calls, [{
      kind: "request",
      method: methods.agent.session.options,
      params: { cwd: "/ws" },
      options: { cancellationSignal: signal },
    }]);
  });

  it("v1 session/new initial configOptions omit type and keep entry order", async () => {
    const { conn, calls } = recordingConnection(() => ({ sessionId: "s1" }));
    const peer = createV1Peer(conn, PROFILE, { clientVersion: "9.9.9", logLine: () => {} });
    await peer.newSession({
      cwd: "/ws",
      signal: undefined,
      configOptions: [
        { configId: "model", value: "large" },
        { configId: "thought", value: "high" },
      ],
    });
    assert.deepEqual(calls, [{
      kind: "request",
      method: methods.agent.session.new,
      params: {
        cwd: "/ws",
        mcpServers: [],
        configOptions: [
          { configId: "model", value: "large" },
          { configId: "thought", value: "high" },
        ],
      },
      options: { cancellationSignal: undefined },
    }]);
  });

  it("v1 session/new without initial values stays byte-identical", async () => {
    const { conn, calls } = recordingConnection(() => ({ sessionId: "s1" }));
    const peer = createV1Peer(conn, PROFILE, { clientVersion: "9.9.9", logLine: () => {} });
    await peer.newSession({ cwd: "/ws" });
    assert.deepEqual(calls, [{
      kind: "request",
      method: methods.agent.session.new,
      params: { cwd: "/ws", mcpServers: [] },
      options: { cancellationSignal: undefined },
    }]);
  });

  it("v2 session/options sends cwd only with the cancellation signal", async () => {
    const { conn, calls } = recordingV2Connection(() => ({
      configOptions: [],
      availableCommands: [{ type: "command", name: "review", description: "Review" }],
    }));
    const peer = createV2Peer(conn, v2ClientProfile("test-client", "1"), { clientVersion: "1", logLine: () => {} });
    const signal = new AbortController().signal;
    const response = await peer.sessionOptions({ cwd: "/ws", signal });
    assert.deepEqual(response, {
      configOptions: [],
      availableCommands: [{ type: "command", name: "review", description: "Review" }],
    });
    assert.deepEqual(calls, [{
      kind: "request",
      method: "session/options",
      params: { cwd: "/ws" },
      options: { cancellationSignal: signal },
    }]);
  });

  it("v2 session/new initial configOptions carry type id and keep entry order", async () => {
    const { conn, calls } = recordingV2Connection(() => ({ sessionId: "s1" }));
    const peer = createV2Peer(conn, v2ClientProfile("test-client", "1"), { clientVersion: "1", logLine: () => {} });
    await peer.newSession({
      cwd: "/ws",
      configOptions: [
        { configId: "model", value: "large" },
        { configId: "thought", value: "high" },
      ],
    });
    const call = calls.find((entry) => entry.method === "session/new");
    assert.deepEqual(call?.params, {
      cwd: "/ws",
      configOptions: [
        { configId: "model", type: "id", value: "large" },
        { configId: "thought", type: "id", value: "high" },
      ],
    });
    assert.equal(Object.hasOwn(call?.params as object, "mcpServers"), false);
  });

  it("v2 session/new without initial values stays byte-identical", async () => {
    const { conn, calls } = recordingV2Connection(() => ({ sessionId: "s1" }));
    const peer = createV2Peer(conn, v2ClientProfile("test-client", "1"), { clientVersion: "1", logLine: () => {} });
    await peer.newSession({ cwd: "/ws" });
    const call = calls.find((entry) => entry.method === "session/new");
    assert.deepEqual(call?.params, { cwd: "/ws" });
  });
});
