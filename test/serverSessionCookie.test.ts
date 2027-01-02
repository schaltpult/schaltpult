// Session cookie contract: the exact Set-Cookie strings for token redemption,
// logout and password sign-in, and the cookie-reader rules (duplicate/garbage
// handling) shared by authorize and GET /api/session.

import { strict as assert } from "node:assert";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IncomingMessage } from "node:http";
import { authorize } from "../src/server/authorize.js";
import { createRuntimeAuthorization } from "../src/server/auth.js";
import { disposeHttpServer, request, startHttpServer } from "./support/httpServer.js";

function fakeRequest(cookie: string | undefined, method = "GET", path = "/api/session"): IncomingMessage {
  const rawHeaders = ["host", "127.0.0.1:41921"];
  if (cookie !== undefined) rawHeaders.push("cookie", cookie);
  if (method !== "GET") rawHeaders.push("origin", "http://127.0.0.1:41921");
  return { rawHeaders, url: path, method } as unknown as IncomingMessage;
}

describe("server session cookie contract", () => {
  let root: string;

  before(async function () {
    this.timeout(30_000);
    root = await mkdtemp(join(tmpdir(), "acp-cookie-"));
    await writeFile(join(root, "agents.json"), "{}");
  });

  after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("pins the cookie reader rules for authorize and GET /api/session", async function () {
    const { server, port } = await startHttpServer({ root });
    try {
      const auth = createRuntimeAuthorization();
      const session = auth.mintSession();
      const origin = `http://127.0.0.1:${port}`;
      const redeemed = await request(port, {
        method: "POST",
        path: "/api/session",
        headers: { host: `127.0.0.1:${port}`, origin, "content-type": "application/json" },
        body: JSON.stringify({ token: server.bootstrapToken }),
      });
      assert.equal(redeemed.status, 200);
      const serverCookie = redeemed.headers["set-cookie"]![0]!.split(";")[0]!;
      const [serverName, serverSecret] = serverCookie.split("=") as [string, string];
      assert.match(serverName, /^schaltpult_session_[0-9a-f]{12}$/);
      const cases: Array<{ label: string; local: string | undefined; server: string | undefined; authorizeSession: 200 | 401 | 403; getSession: 200 | 401 | 403 }> = [
        { label: "none", local: undefined, server: undefined, authorizeSession: 401, getSession: 401 },
        { label: "valid", local: `schaltpult_session=${session}`, server: serverCookie, authorizeSession: 200, getSession: 200 },
        { label: "two valid", local: `schaltpult_session=${session}; schaltpult_session=${session}`, server: `${serverCookie}; ${serverCookie}`, authorizeSession: 403, getSession: 403 },
        { label: "valid and invalid", local: `schaltpult_session=${session}; schaltpult_session=bad`, server: `${serverCookie}; ${serverName}=bad`, authorizeSession: 403, getSession: 403 },
        { label: "empty value", local: "schaltpult_session=", server: `${serverName}=`, authorizeSession: 401, getSession: 401 },
        { label: "prefix trap", local: `schaltpult_session_x=${session}`, server: `${serverName}x=${serverSecret}`, authorizeSession: 401, getSession: 401 },
        { label: "another server's cookie plus valid", local: `schaltpult_session_0=bad; schaltpult_session=${session}`, server: `schaltpult_session=bad; schaltpult_session_0=bad; ${serverCookie}`, authorizeSession: 200, getSession: 200 },
        { label: "other cookie plus valid", local: `theme=dark; schaltpult_session=${session}`, server: `theme=dark; ${serverCookie}`, authorizeSession: 200, getSession: 200 },
      ];
      for (const entry of cases) {
        assert.equal(authorize(fakeRequest(entry.local), 41921, "session", auth), entry.authorizeSession, `authorize ${entry.label}`);
        const headers: Record<string, string> = { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` };
        if (entry.server !== undefined) headers.cookie = entry.server;
        const response = await request(port, { path: "/api/session", headers });
        assert.equal(response.status, entry.getSession, `GET /api/session ${entry.label}`);
      }
    } finally {
      await disposeHttpServer(server);
    }
  });
});
