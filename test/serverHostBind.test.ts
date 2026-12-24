// --host: a non-loopback bind exposes the server to the network and swaps the
// loopback Host allowlist for a port match (both the HTTP routes and the WS
// upgrade). The default bind keeps the exact loopback allowlist.

import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import http from "node:http";
import WebSocket from "ws";
import { authorize } from "../src/server/authorize.js";
import { createRuntimeAuthorization } from "../src/server/auth.js";
import { startStandalone } from "../src/server/server.js";

function request(port: number, path: string, method: string, headers: Record<string, string>, body = ""): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path, method, headers }, res => {
      let body = "";
      res.on("data", chunk => { body += chunk; });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

describe("authorize host policy", () => {
  const auth = createRuntimeAuthorization();
  // authorize's full request surface: rawHeaders, url, method.
  const req = (headers: Record<string, string>): http.IncomingMessage => {
    const rawHeaders: string[] = [];
    for (const [key, value] of Object.entries(headers)) rawHeaders.push(key, value);
    return { rawHeaders, url: "/", method: "GET" } as unknown as http.IncomingMessage;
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
    const stateDir = await mkdtemp(join(tmpdir(), "acp-host-bind-"));
    const runtime = await startStandalone({ port: 0, host: "0.0.0.0", config: { kind: "path", path: join(stateDir, "agents.json") }, stateDir });
    const port = (runtime.server.address() as { port: number }).port;
    const external = `192.0.2.10:${port}`;
    try {
      assert.equal((await request(port, "/", "GET", { host: external })).status, 200);
      assert.equal((await request(port, "/", "GET", { host: `192.0.2.10:${port + 1}` })).status, 403);
      
      const token = new URL(runtime.url).hash.slice(1);
      const session = await request(port, "/api/session", "POST", { host: external, origin: `http://${external}`, "content-type": "application/json" }, JSON.stringify({ token }));
      assert.equal(session.status, 200);
      const cookie = (session.headers["set-cookie"] ?? []).join("").split(";")[0];
      const firstMessage = new Promise<string>(resolve => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/api/stream`, { headers: { host: external, origin: `http://${external}`, cookie } });
        ws.on("message", (data: WebSocket.RawData) => { resolve(String(data)); ws.close(); });
      });
      assert.equal(JSON.parse(await firstMessage).status, "authorized");
    } finally {
      await runtime.dispose();
    }
  });

  it("the default bind still refuses an external Host header", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-host-bind-"));
    const runtime = await startStandalone({ port: 0, config: { kind: "path", path: join(stateDir, "agents.json") }, stateDir });
    const port = (runtime.server.address() as { port: number }).port;
    try {
      assert.equal((await request(port, "/", "GET", { host: `192.0.2.10:${port}` })).status, 403);
    } finally {
      await runtime.dispose();
    }
  });
});
