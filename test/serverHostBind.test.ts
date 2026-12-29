// --host: a non-loopback bind exposes the server to the network and swaps the
// loopback Host allowlist for a port match (both the HTTP routes and the WS
// upgrade). The default bind keeps the exact loopback allowlist.

import assert from "node:assert/strict";
import { join } from "node:path";
import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { authorize } from "../src/server/authorize.js";
import { createRuntimeAuthorization } from "../src/server/auth.js";
import { startStandalone } from "../src/server/server.js";
import { httpRequest, wsConnectionStatus } from "./support/httpProbe.js";
import { tempDirs } from "./support/tempDir.js";

const dirs = tempDirs();
afterEach(() => dirs.cleanup());

describe("authorize host policy", () => {
  const auth = createRuntimeAuthorization();
  // authorize's full request surface: rawHeaders, url, method.
  const req = (headers: Record<string, string>): IncomingMessage => {
    const rawHeaders: string[] = [];
    for (const [key, value] of Object.entries(headers)) rawHeaders.push(key, value);
    const request = new IncomingMessage(new Socket());
    request.rawHeaders = rawHeaders;
    request.url = "/";
    request.method = "GET";
    return request;
  };

  it("default keeps the exact loopback allowlist", () => {
    assert.equal(authorize(req({ host: "127.0.0.1:41921" }), 41921, "public", auth), 200);
    assert.equal(authorize(req({ host: "192.0.2.10:41921" }), 41921, "public", auth), 403);
  });

  it("a network-exposed bind matches the port, any address", () => {
    assert.equal(authorize(req({ host: "192.0.2.10:41921" }), 41921, "public", auth, true), 200);
    assert.equal(authorize(req({ host: "[2001:db8::1]:41921" }), 41921, "public", auth, true), 200);
    assert.equal(authorize(req({ host: "192.0.2.10:41920" }), 41921, "public", auth, true), 403);
    assert.equal(authorize(req({}), 41921, "public", auth, true), 403);
  });
});

describe("startStandalone --host", () => {
  it("a wildcard bind serves forged external Host headers on routes and the WS upgrade", async () => {
    const stateDir = await dirs.dir("acp-host-bind-");
    const runtime = await startStandalone({ port: 0, host: "0.0.0.0", config: { kind: "path", path: join(stateDir, "agents.json") }, stateDir });
    const port = (runtime.server.address() as { port: number }).port;
    const external = `192.0.2.10:${port}`;
    try {
      assert.equal((await httpRequest(port, "/", { headers: { host: external } })).status, 200);
      assert.equal((await httpRequest(port, "/", { headers: { host: `192.0.2.10:${port + 1}` } })).status, 403);
      
      const token = new URL(runtime.url).hash.slice(1);
      const session = await httpRequest(port, "/api/session", { method: "POST", headers: { host: external, origin: `http://${external}`, "content-type": "application/json" }, body: JSON.stringify({ token }) });
      assert.equal(session.status, 200);
      const cookie = (session.headers["set-cookie"] ?? []).join("").split(";")[0];
      const probe = await wsConnectionStatus(port, { host: external, origin: `http://${external}`, cookie });
      assert.equal(probe.status, 101);
      assert.equal(probe.frame?.status, "authorized");
    } finally {
      await runtime.dispose();
    }
  });

  it("the default bind still refuses an external Host header", async () => {
    const stateDir = await dirs.dir("acp-host-bind-");
    const runtime = await startStandalone({ port: 0, config: { kind: "path", path: join(stateDir, "agents.json") }, stateDir });
    const port = (runtime.server.address() as { port: number }).port;
    try {
      assert.equal((await httpRequest(port, "/", { headers: { host: `192.0.2.10:${port}` } })).status, 403);
    } finally {
      await runtime.dispose();
    }
  });
});
