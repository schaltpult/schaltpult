// V4 P: v2 AcpPeer method/param mapping. A recording fake ClientConnection
// keeps the assertions on the wire shape; the SDK's typing is exercised by
// the in-process chat lifecycle test.

import assert from "node:assert/strict";
import type { ClientConnection } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import { createV2Peer } from "../src/protocol/v2/peer.js";
import { mapV2Capabilities, v2ClientProfile } from "../src/protocol/v2/initialize.js";

type Call = {
  kind: "request" | "notify";
  method: string;
  params: unknown;
  options?: { cancellationSignal?: AbortSignal };
};

const initializeResponse = {
  protocolVersion: 2,
  info: { name: "v2-agent", version: "1" },
  capabilities: { session: { delete: {} } },
  authMethods: [],
};

function fakePeer(overrides: Record<string, (params: unknown) => unknown> = {}) {
  const calls: Call[] = [];
  const request = async (method: string, params: unknown, options?: Call["options"]) => {
    calls.push({ kind: "request", method, params, options });
    const override = overrides[method];
    if (override !== undefined) return override(params);
    if (method === "initialize") return initializeResponse;
    if (method === "session/new") return { sessionId: "s1", configOptions: [{ configId: "mode" }], availableCommands: [] };
    if (method === "session/prompt") return { messageId: "user-1" };
    if (method === "session/set_config_option") return { configOptions: [] };
    return {};
  };
  const notify = async (method: string, params: unknown, options?: Call["options"]) => {
    calls.push({ kind: "notify", method, params, options });
  };
  const conn = {
    agent: { request, notify },
    close: () => {},
    signal: new AbortController().signal,
    closed: Promise.resolve(),
  } as unknown as ClientConnection;
  return { conn, calls };
}

const profile = v2ClientProfile("test-client", "1");
const deps = { clientVersion: "1", logLine: () => {} };

describe("v2 AcpPeer (V4)", () => {
  it("reports protocol 2 and has no modes path", () => {
    const { conn } = fakePeer();
    const peer = createV2Peer(conn, profile, deps);
    assert.equal(peer.protocolVersion, 2);
    assert.equal(peer.setMode, undefined);
  });

  it("setTitle sends session/set_title and returns the stored title", async () => {
    const { conn, calls } = fakePeer({ "session/set_title": () => ({ title: "Stored" }) });
    const signal = new AbortController().signal;
    assert.equal(await createV2Peer(conn, profile, deps).setTitle("s1", " Stored ", signal), "Stored");
    assert.equal(calls[0]?.method, "session/set_title");
    assert.deepEqual(calls[0]?.params, { sessionId: "s1", title: " Stored " });
    assert.deepEqual(calls[0]?.options, { cancellationSignal: signal });
  });

  it("rewindSession sends session/rewind with the cursor", async () => {
    const { conn, calls } = fakePeer({ "session/rewind": () => ({}) });
    await createV2Peer(conn, profile, deps).rewindSession!({ sessionId: "s1", cursorId: "cur" });
    assert.deepEqual(calls.map((call) => [call.method, call.params]), [["session/rewind", { sessionId: "s1", cursorId: "cur" }]]);
  });

  it("forkSession sends session/fork without mcpServers", async () => {
    const { conn, calls } = fakePeer({ "session/fork": () => ({ sessionId: "s2" }) });
    assert.equal(await createV2Peer(conn, profile, deps).forkSession({ sessionId: "s1", cwd: "/ws", cursorId: "cur" }), "s2");
    assert.equal(calls[0]?.method, "session/fork");
    assert.deepEqual(calls[0]?.params, { sessionId: "s1", cwd: "/ws", cursorId: "cur" });
  });

  it("maps session.title only when it is an object", () => {
    assert.equal(mapV2Capabilities({ session: { title: {} } }).sessionTitle, true);
    for (const bad of [undefined, null, false, true, "yes", [], 0]) {
      assert.equal(
        mapV2Capabilities({ session: { title: bad } }).sessionTitle,
        false,
        `session.title=${JSON.stringify(bad)}`,
      );
    }
    assert.equal(mapV2Capabilities({ session: null }).sessionTitle, false);
    assert.equal(mapV2Capabilities({}).sessionTitle, false);
  });

  it("session/new sends only cwd (D12: no mcpServers)", async () => {
    const { conn, calls } = fakePeer();
    const peer = createV2Peer(conn, profile, deps);
    const result = await peer.newSession({ cwd: "/ws" });
    const call = calls.find((entry) => entry.method === "session/new");
    assert.deepEqual(call?.params, { cwd: "/ws" });
    assert.equal(Object.hasOwn(call?.params as object, "mcpServers"), false);
    assert.equal(result.sessionId, "s1");
    assert.deepEqual(result.availableCommands, []);
  });

  it("openSession maps resume to a plain resume and load to replayFrom start", async () => {
    const { conn, calls } = fakePeer();
    const peer = createV2Peer(conn, profile, deps);
    await peer.openSession({ mode: "resume", sessionId: "s1", cwd: "/ws" });
    assert.deepEqual(calls.at(-1)?.params, { sessionId: "s1", cwd: "/ws" });
    await peer.openSession({ mode: "load", sessionId: "s1", cwd: "/ws" });
    assert.deepEqual(calls.at(-1)?.params, { sessionId: "s1", cwd: "/ws", replayFrom: { type: "start" } });
  });

  it("lists with an optional cursor and closes sessions", async () => {
    const { conn, calls } = fakePeer();
    const peer = createV2Peer(conn, profile, deps);
    await peer.listSessions({ cwd: "/ws" });
    assert.deepEqual(calls.at(-1)?.params, { cwd: "/ws" });
    await peer.listSessions({ cwd: "/ws", cursor: "c2" });
    assert.deepEqual(calls.at(-1)?.params, { cwd: "/ws", cursor: "c2" });
    await peer.closeSession("s1");
    assert.deepEqual(calls.at(-1), { kind: "request", method: "session/close", params: { sessionId: "s1" }, options: undefined });
  });

  it("prompt resolves at insertion with completion state, never waiting for idle", async () => {
    const { conn, calls } = fakePeer();
    const peer = createV2Peer(conn, profile, deps);
    const result = await peer.prompt({ sessionId: "s1", prompt: [{ type: "text", text: "hi" }] });
    assert.deepEqual(result, { accepted: { messageId: "user-1" }, completion: "state" });
    assert.deepEqual(calls.at(-1)?.params, { sessionId: "s1", prompt: [{ type: "text", text: "hi" }] });
  });

  it("cancel is a session/cancel notification", async () => {
    const { conn, calls } = fakePeer();
    const peer = createV2Peer(conn, profile, deps);
    await peer.cancel("s1");
    assert.deepEqual(calls.at(-1), { kind: "notify", method: "session/cancel", params: { sessionId: "s1" }, options: undefined });
  });

  it("set_config_option carries the option's table discriminator", async () => {
    const { conn, calls } = fakePeer();
    const peer = createV2Peer(conn, profile, deps);
    const signal = new AbortController().signal;
    await peer.setConfigOption({ sessionId: "s1", configId: "mode", value: "code", valueType: "id", signal });
    assert.deepEqual(calls.at(-1)?.params, { sessionId: "s1", configId: "mode", type: "id", value: "code" });
    await peer.setConfigOption({ sessionId: "s1", configId: "verbose", value: true, valueType: "boolean", signal });
    assert.deepEqual(calls.at(-1)?.params, { sessionId: "s1", configId: "verbose", type: "boolean", value: true });
  });

  it("authenticate and logout use the auth/ methods", async () => {
    const { conn, calls } = fakePeer();
    const peer = createV2Peer(conn, profile, deps);
    await peer.authenticate("agent-login");
    assert.deepEqual(calls.at(-1)?.method, "auth/login");
    assert.deepEqual(calls.at(-1)?.params, { methodId: "agent-login" });
    await peer.logout?.();
    assert.deepEqual(calls.at(-1)?.method, "auth/logout");
  });

  it("offers session/delete only after the agent advertises it", async () => {
    const { conn, calls } = fakePeer();
    const peer = createV2Peer(conn, profile, deps);
    await assert.rejects(peer.deleteSession?.("s1") ?? Promise.reject(new Error("absent")), /not advertised/);
    await peer.initialize();
    await peer.deleteSession?.("s1");
    assert.deepEqual(calls.at(-1)?.method, "session/delete");
    assert.deepEqual(calls.at(-1)?.params, { sessionId: "s1" });
  });
});
