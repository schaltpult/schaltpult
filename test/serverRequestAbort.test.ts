// CR-03: Node ignores the promise an async request listener returns. A client
// that aborts a request body mid-read must not reject that promise unhandled
// and terminate the process — the same server holds every project and turn.

import assert from "node:assert/strict";
import net from "node:net";
import { startIsolatedStandalone } from "./support/isolatedServer.js";

describe("aborted request bodies", () => {
  it("keep the server serving after a client aborts a declared body", async () => {
    const runtime = await startIsolatedStandalone({ port: 0, config: { kind: "default" } });
    const url = new URL(runtime.url);
    const port = Number(url.port);
    const origin = url.origin;
    try {
      await new Promise<void>((resolve, reject) => {
        const socket = net.connect(port, "127.0.0.1", () => {
          socket.write(
            `POST /api/session HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: ${origin}\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{"token":"`,
          );
          // Let the server enter the body read, then abort it.
          setTimeout(() => { socket.destroy(); resolve(); }, 50);
        });
        socket.on("error", () => { /* the abort is the point of the test */ resolve(); });
        socket.on("close", () => resolve());
        socket.setTimeout(5_000, () => { socket.destroy(); reject(new Error("abort socket timed out")); });
      });

      // The process is still alive and serving: the public shell answers.
      const response = await fetch(origin);
      assert.equal(response.status, 200);
      assert.match(await response.text(), /<main id="app">/);
    } finally {
      await runtime.dispose();
    }
  });
});
