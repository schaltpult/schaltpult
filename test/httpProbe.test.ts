// Focused tests for the shared HTTP/WS probe helpers and the isolated-server
// wrapper: status/body, refused and admitted upgrades, timeouts and disposal.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer } from "ws";
import { httpRequest, wsConnectionStatus, wsUpgradeStatus } from "./support/httpProbe.js";
import { withIsolatedStandalone } from "./support/isolatedServer.js";

async function startProbeServer(): Promise<{ port: number; close(): Promise<void> }> {
  const server = createServer((req, res) => {
    if (req.url === "/slow") return; // never answers; exercises the timeout
    res.setHeader("content-type", "text/plain");
    res.end(`${req.method} ${req.url} ${req.headers.host ?? ""}`);
  });
  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    if (req.headers["x-allow"] !== "yes") {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, ws => {
      wss.emit("connection", ws, req);
    });
  });
  wss.on("connection", ws => {
    ws.send(JSON.stringify({ type: "session/status", status: "authorized" }));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as AddressInfo).port,
    close: async () => {
      wss.close();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

describe("support/httpProbe", () => {
  it("httpRequest reports status, headers and body, and times out a silent route", async () => {
    const server = await startProbeServer();
    try {
      const result = await httpRequest(server.port, "/hello", { headers: { host: "example.test" } });
      assert.equal(result.status, 200);
      assert.equal(result.body, "GET /hello example.test");
      await assert.rejects(
        httpRequest(server.port, "/slow", { timeoutMs: 50 }),
        /timed out after 50ms: GET \/slow/,
      );
    } finally {
      await server.close();
    }
  });

  it("wsUpgradeStatus reports the refusal status and rejects an admitted upgrade", async () => {
    const server = await startProbeServer();
    try {
      assert.equal(await wsUpgradeStatus(server.port, { host: `127.0.0.1:${server.port}` }), 403);
      await assert.rejects(
        wsUpgradeStatus(server.port, { host: `127.0.0.1:${server.port}`, "x-allow": "yes" }, 1000),
        /upgrade was admitted/,
      );
    } finally {
      await server.close();
    }
  });

  it("wsConnectionStatus returns a refusal status or the first admitted frame", async () => {
    const server = await startProbeServer();
    try {
      assert.deepEqual(await wsConnectionStatus(server.port, { host: `127.0.0.1:${server.port}` }), { status: 403 });
      const admitted = await wsConnectionStatus(server.port, { host: `127.0.0.1:${server.port}`, "x-allow": "yes" });
      assert.equal(admitted.status, 101);
      assert.equal(admitted.frame?.status, "authorized");
    } finally {
      await server.close();
    }
  });

  it("withIsolatedStandalone runs the body against a live server and always disposes it", async () => {
    let root = "";
    const value = await withIsolatedStandalone({ port: 0, config: { kind: "default" } }, async (runtime) => {
      root = runtime.root;
      assert.equal(existsSync(runtime.root), true);
      const response = await httpRequest(Number(new URL(runtime.url).port), "/");
      assert.ok(response.status === 200 || response.status === 401);
      return "body-result";
    });
    assert.equal(value, "body-result");
    assert.equal(existsSync(root), false, "the private root is removed on dispose");
    await assert.rejects(
      withIsolatedStandalone({ port: 0, config: { kind: "default" } }, async () => {
        throw new Error("body failed");
      }),
      /body failed/,
    );
  });
});
