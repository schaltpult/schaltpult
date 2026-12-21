// Session cookie contract: the exact Set-Cookie strings for token redemption,
// logout and password sign-in, and the cookie-reader rules (duplicate/garbage
// handling) shared by authorize and GET /api/session.

import { strict as assert } from "node:assert";
import http from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IncomingMessage } from "node:http";
import { createStandaloneServer } from "../src/server/server.js";
import { authorize } from "../src/server/authorize.js";
import { createRuntimeAuthorization } from "../src/server/auth.js";
import { hashPassword, type AuthCredential } from "../src/server/authFile.js";

type HttpResult = { status: number; headers: http.IncomingHttpHeaders; body: string };

function request(port: number, method: string, path: string, headers: Record<string, string>, body?: string): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path, method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

async function startServer(root: string, credential?: AuthCredential) {
  const server = createStandaloneServer({
    host: "127.0.0.1",
    config: { kind: "path", path: join(root, "agents.json") },
    stateDir: join(root, "state"),
    ...(credential === undefined ? {} : { credential }),
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); });
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return { server, port: address.port };
}

async function dispose(server: Awaited<ReturnType<typeof startServer>>["server"]): Promise<void> {
  server.disposeChannels();
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
}

function fakeRequest(cookie: string | undefined, method = "GET", path = "/api/session"): IncomingMessage {
  const rawHeaders = ["host", "127.0.0.1:41921"];
  if (cookie !== undefined) rawHeaders.push("cookie", cookie);
  if (method !== "GET") rawHeaders.push("origin", "http://127.0.0.1:41921");
  return { rawHeaders, url: path, method } as unknown as IncomingMessage;
}

describe("server session cookie contract", () => {
  let root: string;
  let passwordHash: string;

  before(async function () {
    this.timeout(30_000);
    root = await mkdtemp(join(tmpdir(), "acp-cookie-"));
    await writeFile(join(root, "agents.json"), "{}");
    passwordHash = await hashPassword("CorrectHorseBatteryStaple");
  });

  after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("pins the exact Set-Cookie strings for token redemption, logout and password sign-in", async function () {
    this.timeout(30_000);
    const { server, port } = await startServer(root, { username: "alice", passwordHash });
    try {
      const origin = `http://127.0.0.1:${port}`;
      const headers = { host: `127.0.0.1:${port}`, origin };
      const redeemed = await request(port, "POST", "/api/session", { ...headers, "content-type": "application/json" }, JSON.stringify({ token: server.bootstrapToken }));
      assert.equal(redeemed.status, 200);
      const setCookie = redeemed.headers["set-cookie"]?.[0];
      assert.ok(setCookie !== undefined);
      assert.match(setCookie, /^schaltpult_session=[A-Za-z0-9_-]{43}; HttpOnly; SameSite=Strict; Path=\/$/);
      const secret = setCookie.split(";")[0]!.slice("schaltpult_session=".length);
      assert.equal(setCookie, `schaltpult_session=${secret}; HttpOnly; SameSite=Strict; Path=/`);
      const cookie = `schaltpult_session=${secret}`;

      const loggedOut = await request(port, "POST", "/api/logout", { ...headers, cookie });
      assert.equal(loggedOut.status, 200);
      assert.equal(loggedOut.headers["set-cookie"]?.[0], "schaltpult_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0");

      const signedIn = await request(port, "POST", "/api/session/password", { ...headers, "content-type": "application/json" }, JSON.stringify({ username: "alice", password: "CorrectHorseBatteryStaple" }));
      assert.equal(signedIn.status, 200);
      const passwordSetCookie = signedIn.headers["set-cookie"]?.[0];
      assert.ok(passwordSetCookie !== undefined);
      assert.match(passwordSetCookie, /^schaltpult_session=[A-Za-z0-9_-]{43}; HttpOnly; SameSite=Strict; Path=\/$/);
      const passwordSecret = passwordSetCookie.split(";")[0]!.slice("schaltpult_session=".length);
      assert.equal(passwordSetCookie, `schaltpult_session=${passwordSecret}; HttpOnly; SameSite=Strict; Path=/`);
    } finally {
      await dispose(server);
    }
  });

  it("pins the cookie reader rules for authorize and GET /api/session", async function () {
    const { server, port } = await startServer(root);
    try {
      const auth = createRuntimeAuthorization();
      const session = auth.mintSession();
      const origin = `http://127.0.0.1:${port}`;
      const redeemed = await request(port, "POST", "/api/session", {
        host: `127.0.0.1:${port}`,
        origin,
        "content-type": "application/json",
      }, JSON.stringify({ token: server.bootstrapToken }));
      assert.equal(redeemed.status, 200);
      const serverCookie = redeemed.headers["set-cookie"]![0]!.split(";")[0]!;
      const cases: Array<{ label: string; local: string | undefined; server: string | undefined; authorizeSession: 200 | 401 | 403; getSession: 200 | 401 | 403 }> = [
        { label: "none", local: undefined, server: undefined, authorizeSession: 401, getSession: 401 },
        { label: "valid", local: `schaltpult_session=${session}`, server: serverCookie, authorizeSession: 200, getSession: 200 },
        { label: "two valid", local: `schaltpult_session=${session}; schaltpult_session=${session}`, server: `${serverCookie}; ${serverCookie}`, authorizeSession: 403, getSession: 403 },
        { label: "valid and invalid", local: `schaltpult_session=${session}; schaltpult_session=bad`, server: `${serverCookie}; schaltpult_session=bad`, authorizeSession: 403, getSession: 403 },
        { label: "empty value", local: "schaltpult_session=", server: "schaltpult_session=", authorizeSession: 401, getSession: 401 },
        { label: "prefix trap", local: `schaltpult_session_x=${session}`, server: `schaltpult_session_x=${serverCookie.slice("schaltpult_session=".length)}`, authorizeSession: 401, getSession: 401 },
        { label: "other cookie plus valid", local: `theme=dark; schaltpult_session=${session}`, server: `theme=dark; ${serverCookie}`, authorizeSession: 200, getSession: 200 },
      ];
      for (const entry of cases) {
        assert.equal(authorize(fakeRequest(entry.local), 41921, "session", auth), entry.authorizeSession, `authorize ${entry.label}`);
        const headers: Record<string, string> = { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` };
        if (entry.server !== undefined) headers.cookie = entry.server;
        const response = await request(port, "GET", "/api/session", headers);
        assert.equal(response.status, entry.getSession, `GET /api/session ${entry.label}`);
      }
    } finally {
      await dispose(server);
    }
  });
});
