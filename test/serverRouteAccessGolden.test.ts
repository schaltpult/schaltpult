// Route access golden: every route the standalone server serves, its required
// access level and the response status for an anonymous request, a valid
// session cookie and a loopback-Host request. The table is the oracle for the
// single route table (with and without the password route enabled).

import { strict as assert } from "node:assert";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStandaloneServer } from "../src/server/server.js";
import { hashPassword, type AuthCredential } from "../src/server/authFile.js";

type Status = 200 | 201 | 400 | 401 | 403 | 404 | 405 | 409 | 500 | 204;

type RouteRow = {
  method: string;
  path: string;
  /** Required access level; null when the route does not exist (404 before authorize). */
  access: "public" | "bootstrap" | "session" | null;
  anonymous: Status;
  session: Status;
  loopback: Status;
};

type HttpResult = { status: number; body: string; headers: http.IncomingHttpHeaders };

function request(port: number, method: string, path: string, headers: Record<string, string>, body?: string): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path, method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      res.on("end", () => resolve({
        status: res.statusCode ?? 0,
        headers: res.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

async function fixtureDir(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "acp-route-golden-"));
  await mkdir(join(root, "fonts"), { recursive: true });
  await writeFile(join(root, "agents.json"), "{}");
  await writeFile(join(root, "main.js"), "console.log(1);\n");
  await writeFile(join(root, "favicon.svg"), "<svg/>");
  await writeFile(join(root, "fonts", "inter.woff2"), "font");
  await writeFile(join(root, "fonts", "mono.woff2"), "font");
  return root;
}

async function startServer(root: string, credential?: AuthCredential) {
  const server = createStandaloneServer({
    host: "127.0.0.1",
    config: { kind: "path", path: join(root, "agents.json") },
    stateDir: join(root, "state"),
    webappMainPath: join(root, "main.js"),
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

async function disposeServer(server: Awaited<ReturnType<typeof startServer>>["server"]): Promise<void> {
  server.disposeChannels();
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
}

async function redeemCookie(port: number, bootstrapToken: string): Promise<string> {
  const origin = `http://127.0.0.1:${port}`;
  const response = await request(port, "POST", "/api/session", {
    host: `127.0.0.1:${port}`,
    origin,
    "content-type": "application/json",
  }, JSON.stringify({ token: bootstrapToken }));
  assert.equal(response.status, 200, response.body);
  const setCookie = response.headers["set-cookie"]?.[0];
  assert.ok(setCookie !== undefined, "expected a session Set-Cookie header");
  return setCookie.split(";")[0]!;
}

const BASE_ROWS: RouteRow[] = [
  { method: "GET", path: "/", access: "public", anonymous: 200, session: 200, loopback: 200 },
  { method: "GET", path: "/main.js", access: "public", anonymous: 200, session: 200, loopback: 200 },
  { method: "GET", path: "/styles.css", access: "public", anonymous: 200, session: 200, loopback: 200 },
  { method: "GET", path: "/favicon.svg", access: "public", anonymous: 200, session: 200, loopback: 200 },
  { method: "GET", path: "/fonts/inter.woff2", access: "public", anonymous: 200, session: 200, loopback: 200 },
  { method: "GET", path: "/fonts/mono.woff2", access: "public", anonymous: 200, session: 200, loopback: 200 },
  { method: "GET", path: "/api/session", access: "bootstrap", anonymous: 401, session: 200, loopback: 401 },
  { method: "GET", path: "/api/session?x=1", access: "bootstrap", anonymous: 401, session: 200, loopback: 401 },
  { method: "POST", path: "/api/session", access: "bootstrap", anonymous: 400, session: 400, loopback: 400 },
  { method: "POST", path: "/api/session/link", access: "session", anonymous: 401, session: 200, loopback: 401 },
  { method: "GET", path: "/api/projects", access: "session", anonymous: 401, session: 200, loopback: 401 },
  { method: "POST", path: "/api/projects/select", access: "session", anonymous: 401, session: 400, loopback: 401 },
  { method: "POST", path: "/api/projects/open", access: "session", anonymous: 401, session: 400, loopback: 401 },
  { method: "POST", path: "/api/projects/forget", access: "session", anonymous: 401, session: 400, loopback: 401 },
  { method: "POST", path: "/api/tab/pagehide", access: "session", anonymous: 401, session: 400, loopback: 401 },
  { method: "GET", path: "/api/projects/p1/catalog", access: "session", anonymous: 401, session: 404, loopback: 401 },
  { method: "GET", path: "/api/projects/p1/configuration", access: "session", anonymous: 401, session: 404, loopback: 401 },
  { method: "POST", path: "/api/projects/p1/catalog", access: "session", anonymous: 401, session: 405, loopback: 401 },
  { method: "POST", path: "/api/projects/p1/configuration", access: "session", anonymous: 401, session: 405, loopback: 401 },
  { method: "POST", path: "/api/projects/p1/branch", access: "session", anonymous: 401, session: 405, loopback: 401 },
  { method: "GET", path: "/api/unknown", access: null, anonymous: 404, session: 404, loopback: 404 },
  { method: "POST", path: "/api/logout", access: "session", anonymous: 401, session: 200, loopback: 401 },
];

function rowsFor(passwordEnabled: boolean): RouteRow[] {
  const passwordRow: RouteRow = passwordEnabled
    ? { method: "POST", path: "/api/session/password", access: "bootstrap", anonymous: 400, session: 400, loopback: 400 }
    : { method: "POST", path: "/api/session/password", access: null, anonymous: 404, session: 404, loopback: 404 };
  return [
    ...BASE_ROWS.slice(0, 9),
    passwordRow,
    ...BASE_ROWS.slice(9),
  ];
}

async function assertGolden(root: string, passwordEnabled: boolean): Promise<void> {
  let credential: AuthCredential | undefined;
  if (passwordEnabled) {
    const passwordHash = await hashPassword("CorrectHorseBatteryStaple");
    credential = { username: "alice", passwordHash };
  }
  const { server, port } = await startServer(root, credential);
  try {
    const cookie = await redeemCookie(port, server.bootstrapToken);
    const origin = `http://127.0.0.1:${port}`;
    const rows = rowsFor(passwordEnabled);
    for (const row of rows) {
      const body = row.method === "POST" ? "" : undefined;
      const anonymous = await request(port, row.method, row.path, {
        host: `127.0.0.1:${port}`,
        origin,
      }, body);
      assert.equal(anonymous.status, row.anonymous, `${passwordEnabled ? "password" : "plain"} anonymous ${row.method} ${row.path} access=${String(row.access)}`);
      const withSession = await request(port, row.method, row.path, {
        host: `127.0.0.1:${port}`,
        origin,
        cookie,
      }, body);
      assert.equal(withSession.status, row.session, `${passwordEnabled ? "password" : "plain"} session ${row.method} ${row.path} access=${String(row.access)}`);
      const loopback = await request(port, row.method, row.path, {
        host: `localhost:${port}`,
        origin: `http://localhost:${port}`,
      }, body);
      assert.equal(loopback.status, row.loopback, `${passwordEnabled ? "password" : "plain"} loopback ${row.method} ${row.path} access=${String(row.access)}`);
    }
  } finally {
    await disposeServer(server);
  }
}

describe("standalone route access golden", () => {
  let root: string;

  before(async function () {
    this.timeout(30_000);
    root = await fixtureDir();
  });

  after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("every route without the password route keeps its access level and statuses", async function () {
    this.timeout(30_000);
    await assertGolden(root, false);
  });

  it("every route with the password route enabled keeps its access level and statuses", async function () {
    this.timeout(30_000);
    await assertGolden(root, true);
  });
});
