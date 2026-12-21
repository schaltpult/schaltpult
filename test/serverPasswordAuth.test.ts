import { strict as assert } from "node:assert";
import http from "node:http";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import WebSocket from "ws";
import { hashPassword, type AuthCredential } from "../src/server/authFile.js";
import { startIsolatedStandalone, type IsolatedServer } from "./support/isolatedServer.js";

const PASSWORD = "CorrectHorseBatteryStaple";

let passwordHash: string;
before(async function () {
  this.timeout(30_000);
  passwordHash = await hashPassword(PASSWORD);
});

function baseCredential(): AuthCredential {
  return { username: "alice", passwordHash };
}

type HttpResult = { status: number; headers: http.IncomingHttpHeaders; body: string };
type RequestOptions = { method?: string; headers?: Record<string, string>; body?: string | Buffer; localAddress?: string };

function requestOn(port: number, path: string, options: RequestOptions = {}): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: "127.0.0.1",
      port,
      path,
      method: options.method ?? "GET",
      headers: options.headers,
      ...(options.localAddress === undefined ? {} : { localAddress: options.localAddress }),
    }, res => {
      const chunks: Buffer[] = [];
      res.on("data", chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      res.on("end", () => resolve({
        status: res.statusCode ?? 0,
        headers: res.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      }));
    });
    req.on("error", reject);
    req.end(options.body);
  });
}

const originOf = (runtime: IsolatedServer): string => `http://127.0.0.1:${new URL(runtime.url).port}`;
const portOf = (runtime: IsolatedServer): number => Number(new URL(runtime.url).port);
const tokenOf = (runtime: IsolatedServer): string => new URL(runtime.url).hash.slice(1);
const parsed = (result: HttpResult): Record<string, unknown> => JSON.parse(result.body) as Record<string, unknown>;

function setCookieOf(result: HttpResult): string {
  const header = result.headers["set-cookie"];
  assert.ok(header !== undefined && header.length > 0, "expected a Set-Cookie header");
  return header[0]!;
}

function cookiePair(setCookie: string): string {
  return setCookie.split(";")[0]!;
}

function cookieAttributes(setCookie: string): string {
  return setCookie.split(";").slice(1).map(part => part.trim()).join("; ");
}

function fastClock(): () => number {
  let current = 0;
  return () => (current += 1_000_000);
}

async function allocateFreePort(host = "127.0.0.1"): Promise<number> {
  const probe = createNetServer();
  await new Promise<void>((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(0, host, () => resolve());
  });
  try {
    return (probe.address() as AddressInfo).port;
  } finally {
    await new Promise<void>(resolve => probe.close(() => resolve()));
  }
}

function upgradeStatus(port: number, headers: Record<string, string>, timeoutMs = 5000): Promise<number> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/stream`, { headers });
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      ws.terminate();
      reject(new Error("upgrade status timeout"));
    }, timeoutMs);
    ws.once("unexpected-response", (req, res) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      res.resume();
      req.destroy();
      resolve(res.statusCode ?? 0);
    });
    ws.once("open", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ws.terminate();
      reject(new Error("upgrade was admitted"));
    });
    ws.once("error", error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
  });
}

async function firstWsFrame(port: number, headers: Record<string, string>): Promise<Record<string, unknown>> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/api/stream`, { headers });
  try {
    const message = await new Promise<string>((resolve, reject) => {
      ws.once("message", data => resolve(data.toString()));
      ws.once("error", reject);
      ws.once("unexpected-response", (req, res) => {
        res.resume();
        req.destroy();
        reject(new Error(`upgrade refused: ${res.statusCode}`));
      });
    });
    return JSON.parse(message) as Record<string, unknown>;
  } finally {
    ws.terminate();
  }
}

describe("password auth HTTP surface", () => {
  it("without a credential: loginMethods is [] on GET /api/session, other routes keep the plain 401, password route 404", async () => {
    const runtime = await startIsolatedStandalone({ port: 0, config: { kind: "default" } });
    try {
      const port = portOf(runtime);
      const origin = originOf(runtime);
      const token = tokenOf(runtime);

      const unauthorized = await requestOn(port, "/api/session");
      assert.equal(unauthorized.status, 401);
      assert.deepEqual(parsed(unauthorized), { error: "unauthorized", loginMethods: [] });

      const generic = await requestOn(port, "/api/projects");
      assert.equal(generic.status, 401);
      assert.deepEqual(parsed(generic), { error: "unauthorized" });

      const logout = await requestOn(port, "/api/logout", { method: "POST", headers: { origin } });
      assert.equal(logout.status, 401);
      assert.deepEqual(parsed(logout), { error: "unauthorized" });

      const redeem = await requestOn(port, "/api/session", {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ token }),
      });
      assert.equal(redeem.status, 200);
      const cookie = cookiePair(setCookieOf(redeem));
      const authorized = await requestOn(port, "/api/session", { headers: { cookie } });
      assert.equal(authorized.status, 200);
      assert.deepEqual(parsed(authorized), { ok: true, loginMethods: [] });

      const body = JSON.stringify({ username: "alice", password: PASSWORD });
      const headerSets: Array<Record<string, string>> = [
        { origin, "content-type": "application/json" },
        { origin, "content-type": "application/json", cookie },
      ];
      for (const headers of headerSets) {
        const passwordRoute = await requestOn(port, "/api/session/password", { method: "POST", headers, body });
        assert.equal(passwordRoute.status, 404);
        assert.deepEqual(parsed(passwordRoute), { error: "not found" });
      }
    } finally {
      await runtime.dispose();
    }
  });

  it("advertises password sign-in, returns uniform 401s, and sets the same cookie attributes as token redemption", async () => {
    const runtime = await startIsolatedStandalone({ port: 0, config: { kind: "default" }, credential: baseCredential(), now: fastClock() });
    try {
      const port = portOf(runtime);
      const origin = originOf(runtime);
      const token = tokenOf(runtime);
      const postPassword = (username: string, password: string) => requestOn(port, "/api/session/password", {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      const postToken = (value: string) => requestOn(port, "/api/session", {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ token: value }),
      });

      const unauthenticated = await requestOn(port, "/api/session");
      assert.equal(unauthenticated.status, 401);
      assert.deepEqual(parsed(unauthenticated), { error: "unauthorized", loginMethods: ["password"] });

      const wrongUsername = await postPassword("bob", PASSWORD);
      assert.equal(wrongUsername.status, 401);
      assert.deepEqual(parsed(wrongUsername), { error: "unauthorized" });
      const wrongPassword = await postPassword("alice", "wrong-password");
      assert.equal(wrongPassword.status, 401);
      assert.deepEqual(parsed(wrongPassword), { error: "unauthorized" });
      const wrongToken = await postToken("A".repeat(43));
      assert.equal(wrongToken.status, 401);
      assert.deepEqual(parsed(wrongToken), { error: "unauthorized" });

      const signedIn = await postPassword("alice", PASSWORD);
      assert.equal(signedIn.status, 200);
      assert.deepEqual(parsed(signedIn), { ok: true });
      const cookieHeader = setCookieOf(signedIn);
      assert.match(cookieHeader, /^schaltpult_session=[A-Za-z0-9_-]{43}; /);
      assert.equal(cookieAttributes(cookieHeader), "HttpOnly; SameSite=Strict; Path=/");
      assert.doesNotMatch(cookieHeader, /Domain=/i);
      const cookie = cookiePair(cookieHeader);

      const authorized = await requestOn(port, "/api/session", { headers: { cookie } });
      assert.equal(authorized.status, 200);
      assert.deepEqual(parsed(authorized), { ok: true, loginMethods: ["password"] });

      // The one-time token still redeems once alongside password sign-in.
      const redeemed = await postToken(token);
      assert.equal(redeemed.status, 200);
      assert.equal(cookieAttributes(setCookieOf(redeemed)), cookieAttributes(cookieHeader));
      assert.equal((await postToken(token)).status, 401);
      assert.equal((await requestOn(port, "/api/session", { headers: { cookie } })).status, 200);
    } finally {
      await runtime.dispose();
    }
  });

  it("supports multiple independent sessions and logout revokes them all plus the token", async () => {
    const runtime = await startIsolatedStandalone({ port: 0, config: { kind: "default" }, credential: baseCredential(), now: fastClock() });
    try {
      const port = portOf(runtime);
      const origin = originOf(runtime);
      const token = tokenOf(runtime);
      const signIn = () => requestOn(port, "/api/session/password", {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ username: "alice", password: PASSWORD }),
      });
      const session = (cookie: string) => requestOn(port, "/api/session", { headers: { cookie } });

      const first = await signIn();
      const second = await signIn();
      assert.equal(first.status, 200);
      assert.equal(second.status, 200);
      const cookieOne = cookiePair(setCookieOf(first));
      const cookieTwo = cookiePair(setCookieOf(second));
      assert.notEqual(cookieOne, cookieTwo);
      assert.equal((await session(cookieOne)).status, 200);
      assert.equal((await session(cookieTwo)).status, 200, "a second sign-in must not invalidate the first");

      const logout = await requestOn(port, "/api/logout", { method: "POST", headers: { origin, cookie: cookieOne } });
      assert.equal(logout.status, 200);
      const cleared = setCookieOf(logout);
      assert.match(cleared, /^schaltpult_session=; /);
      assert.match(cleared, /Max-Age=0/);
      assert.match(cleared, /HttpOnly/);
      assert.match(cleared, /SameSite=Strict/);
      assert.match(cleared, /Path=\//);

      for (const cookie of [cookieOne, cookieTwo]) {
        const afterLogout = await session(cookie);
        assert.equal(afterLogout.status, 401);
        assert.deepEqual(parsed(afterLogout), { error: "unauthorized", loginMethods: ["password"] });
      }
      const deadToken = await requestOn(port, "/api/session", {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ token }),
      });
      assert.equal(deadToken.status, 401);

      const again = await signIn();
      assert.equal(again.status, 200, "password sign-in works again after logout");
      const cookieThree = cookiePair(setCookieOf(again));
      assert.equal((await session(cookieThree)).status, 200);
      assert.equal((await session(cookieOne)).status, 401, "old sessions stay dead");

      const stillDeadToken = await requestOn(port, "/api/session", {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ token }),
      });
      assert.equal(stillDeadToken.status, 401, "the token stays dead until restart");
      assert.equal((await session(cookieThree)).status, 200);
    } finally {
      await runtime.dispose();
    }
  });

  it("rejects malformed bodies with 400 and wrong Origin/Host with 403 without touching the throttle", async () => {
    const runtime = await startIsolatedStandalone({ port: 0, config: { kind: "default" }, credential: baseCredential(), now: () => 0 });
    try {
      const port = portOf(runtime);
      const origin = originOf(runtime);
      const post = (body: string | Buffer, headers: Record<string, string> = { origin, "content-type": "application/json" }) =>
        requestOn(port, "/api/session/password", { method: "POST", headers, body });

      const malformed: Array<{ label: string; body: string | Buffer; headers?: Record<string, string> }> = [
        { label: "wrong content-type", body: JSON.stringify({ username: "alice", password: PASSWORD }), headers: { origin, "content-type": "text/plain" } },
        { label: "missing content-type", body: JSON.stringify({ username: "alice", password: PASSWORD }), headers: { origin } },
        { label: "invalid utf8", body: Buffer.from([0x7b, 0xff, 0xfe, 0x7d]) },
        { label: "invalid utf8 sequence", body: Buffer.from([0xc3, 0x28]) },
        { label: "malformed json", body: "{not json" },
        { label: "null", body: "null" },
        { label: "array", body: "[]" },
        { label: "number", body: "42" },
        { label: "string", body: '"value"' },
        { label: "missing password", body: JSON.stringify({ username: "alice" }) },
        { label: "extra key", body: JSON.stringify({ username: "alice", password: PASSWORD, extra: true }) },
        { label: "non-string username", body: JSON.stringify({ username: 1, password: PASSWORD }) },
        { label: "non-string password", body: JSON.stringify({ username: "alice", password: ["x"] }) },
        { label: "empty username", body: JSON.stringify({ username: "", password: PASSWORD }) },
        { label: "empty password", body: JSON.stringify({ username: "alice", password: "" }) },
        { label: "over-long username", body: JSON.stringify({ username: "a".repeat(257), password: PASSWORD }) },
        { label: "over-long password", body: JSON.stringify({ username: "alice", password: "p".repeat(1025) }) },
        { label: "body over 4 KiB", body: JSON.stringify({ username: "alice", password: "p".repeat(5000) }) },
      ];
      for (const entry of malformed) {
        const result = await post(entry.body, entry.headers ?? { origin, "content-type": "application/json" });
        assert.equal(result.status, 400, entry.label);
        assert.deepEqual(parsed(result), { error: "invalid request" }, entry.label);
      }

      const forbidden: Array<{ label: string; path: string; options: RequestOptions }> = [
        {
          label: "wrong origin",
          path: "/api/session/password",
          options: { method: "POST", headers: { origin: `http://evil.example:${port}`, "content-type": "application/json" }, body: JSON.stringify({ username: "alice", password: PASSWORD }) },
        },
        {
          label: "evil host with matching origin",
          path: "/api/session/password",
          options: { method: "POST", headers: { host: `evil.example:${port}`, origin: `http://evil.example:${port}`, "content-type": "application/json" }, body: JSON.stringify({ username: "alice", password: PASSWORD }) },
        },
        {
          label: "missing origin on mutation",
          path: "/api/session/password",
          options: { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "alice", password: PASSWORD }) },
        },
        { label: "evil host on static", path: "/", options: { headers: { host: `evil.example:${port}` } } },
      ];
      for (const entry of forbidden) {
        const result = await requestOn(port, entry.path, entry.options);
        assert.equal(result.status, 403, entry.label);
        assert.deepEqual(parsed(result), { error: "forbidden" }, entry.label);
      }

      // With the clock frozen at 0, any counted malformed/forbidden failure
      // would leave the next attempt rate-limited instead of reaching a 401.
      const wrong = await post(JSON.stringify({ username: "alice", password: "wrong-password" }));
      assert.equal(wrong.status, 401, "malformed and forbidden requests must not advance the throttle");
      assert.deepEqual(parsed(wrong), { error: "unauthorized" });

      const correct = await post(JSON.stringify({ username: "alice", password: PASSWORD }));
      assert.equal(correct.status, 200, "the first failure delay is 0, so a correct sign-in succeeds immediately");
      assert.deepEqual(parsed(correct), { ok: true });
    } finally {
      await runtime.dispose();
    }
  });

  it("throttles failures with retryAfterMs, validates bodies before throttling, and resets on success", async () => {
    let clock = 1_000_000;
    const runtime = await startIsolatedStandalone({
      port: 0,
      config: { kind: "default" },
      credential: baseCredential(),
      now: () => clock,
    });
    try {
      const port = portOf(runtime);
      const origin = originOf(runtime);
      const post = (body: string, headers: Record<string, string> = { origin, "content-type": "application/json" }) =>
        requestOn(port, "/api/session/password", { method: "POST", headers, body });
      const wrong = () => post(JSON.stringify({ username: "alice", password: "wrong-password" }));
      const right = () => post(JSON.stringify({ username: "alice", password: PASSWORD }));

      assert.equal((await wrong()).status, 401, "first failure has delay 0");
      assert.equal((await wrong()).status, 401, "second failure arms the 1s delay");

      const limited = await wrong();
      assert.equal(limited.status, 429);
      assert.deepEqual(parsed(limited), { error: "rate-limited", retryAfterMs: 1000 });

      // Body validation runs before the throttle, so a malformed body is 400 even while limited.
      const malformedWhileLimited = await post(JSON.stringify({ username: "alice" }));
      assert.equal(malformedWhileLimited.status, 400);
      assert.deepEqual(parsed(malformedWhileLimited), { error: "invalid request" });
      const stillLimited = await wrong();
      assert.equal(stillLimited.status, 429);
      assert.deepEqual(parsed(stillLimited), { error: "rate-limited", retryAfterMs: 1000 });

      clock += 1000;
      const success = await right();
      assert.equal(success.status, 200);
      assert.deepEqual(parsed(success), { ok: true });

      // Success reset the counter and delay: the next failure is a plain 401 again.
      assert.equal((await wrong()).status, 401, "after success the next failure is not throttled");
      assert.equal((await wrong()).status, 401);
      const limitedAgain = await wrong();
      assert.equal(limitedAgain.status, 429);
      assert.deepEqual(parsed(limitedAgain), { error: "rate-limited", retryAfterMs: 1000 });
    } finally {
      await runtime.dispose();
    }
  });

  it("throttles failures per remote client address so one client's failures do not lock out another", async () => {
    const runtime = await startIsolatedStandalone({
      port: 0,
      host: "0.0.0.0",
      config: { kind: "default" },
      credential: baseCredential(),
      now: () => 1_000_000,
    });
    try {
      const port = portOf(runtime);
      const origin = originOf(runtime);
      const post = (localAddress: string, password: string) => requestOn(port, "/api/session/password", {
        method: "POST",
        localAddress,
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ username: "alice", password }),
      });

      assert.equal((await post("127.0.0.1", "wrong-password-1")).status, 401);
      assert.equal((await post("127.0.0.1", "wrong-password-2")).status, 401);
      const limitedA = await post("127.0.0.1", "wrong-password-3");
      assert.equal(limitedA.status, 429);
      assert.deepEqual(parsed(limitedA), { error: "rate-limited", retryAfterMs: 1000 });

      const wrongB = await post("127.0.0.2", "wrong-password-1");
      assert.equal(wrongB.status, 401, "client B is not throttled by client A");
      const rightB = await post("127.0.0.2", PASSWORD);
      assert.equal(rightB.status, 200, "client B can still sign in");
      assert.deepEqual(parsed(rightB), { ok: true });

      const stillLimitedA = await post("127.0.0.1", PASSWORD);
      assert.equal(stillLimitedA.status, 429, "client A remains throttled");
    } finally {
      await runtime.dispose();
    }
  });

  it("normalizes login usernames: trailing whitespace and NFD spellings match the stored credential", async () => {
    const aliceRuntime = await startIsolatedStandalone({
      port: 0,
      config: { kind: "default" },
      credential: baseCredential(),
      now: () => 1_000_000,
    });
    try {
      const post = (username: string) => requestOn(portOf(aliceRuntime), "/api/session/password", {
        method: "POST",
        headers: { origin: originOf(aliceRuntime), "content-type": "application/json" },
        body: JSON.stringify({ username, password: PASSWORD }),
      });
      assert.equal((await post("alice ")).status, 200);
    } finally {
      await aliceRuntime.dispose();
    }

    const unicodeRuntime = await startIsolatedStandalone({
      port: 0,
      config: { kind: "default" },
      credential: { username: "Caf\u00e9", passwordHash },
      now: () => 1_000_000,
    });
    try {
      const post = (username: string) => requestOn(portOf(unicodeRuntime), "/api/session/password", {
        method: "POST",
        headers: { origin: originOf(unicodeRuntime), "content-type": "application/json" },
        body: JSON.stringify({ username, password: PASSWORD }),
      });
      assert.equal((await post("Cafe\u0301")).status, 200);
    } finally {
      await unicodeRuntime.dispose();
    }
  });

  it("answers a concurrent in-flight sign-in with 429 without counting it as a failure", async function () {
    this.timeout(30_000);
    const runtime = await startIsolatedStandalone({ port: 0, config: { kind: "default" }, credential: baseCredential(), now: () => 0 });
    try {
      const port = portOf(runtime);
      const origin = originOf(runtime);
      const signIn = () => requestOn(port, "/api/session/password", {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ username: "alice", password: PASSWORD }),
      });
      const [first, second] = await Promise.all([signIn(), signIn()]);
      const statuses = [first.status, second.status].sort((a, b) => a - b);
      assert.deepEqual(statuses, [200, 429]);
      const limited = first.status === 429 ? first : second;
      const body = parsed(limited);
      assert.equal(body.error, "rate-limited");
      assert.equal(typeof body.retryAfterMs, "number");
      assert.ok((body.retryAfterMs as number) > 0);
      assert.ok((body.retryAfterMs as number) <= 30_000);
      const admitted = first.status === 200 ? first : second;
      assert.deepEqual(parsed(admitted), { ok: true });
      // The in-flight state cleared with the success; a following sign-in is not stuck.
      const third = await signIn();
      assert.equal(third.status, 200);
    } finally {
      await runtime.dispose();
    }
  });

  it("enforces allowedHosts on a network bind for every route before verification or the throttle", async function () {
    this.timeout(30_000);
    const port = await allocateFreePort("0.0.0.0");
    const allowedHost = `10.8.0.2:${port}`;
    const allowedOrigin = `http://${allowedHost}`;
    const evilHost = `evil.example:${port}`;
    const evilOrigin = `http://${evilHost}`;
    const runtime = await startIsolatedStandalone({
      port,
      host: "0.0.0.0",
      config: { kind: "default" },
      credential: { ...baseCredential(), allowedHosts: [allowedHost] },
      now: () => 0,
    });
    try {
      const token = tokenOf(runtime);
      const validLogin = JSON.stringify({ username: "alice", password: PASSWORD });
      const wrongLogin = JSON.stringify({ username: "alice", password: "wrong-password" });

      const evilRequests: Array<{ label: string; promise: Promise<HttpResult> }> = [
        { label: "static", promise: requestOn(port, "/", { headers: { host: evilHost, origin: evilOrigin } }) },
        { label: "static without origin", promise: requestOn(port, "/", { headers: { host: evilHost } }) },
        {
          label: "token exchange",
          promise: requestOn(port, "/api/session", { method: "POST", headers: { host: evilHost, origin: evilOrigin, "content-type": "application/json" }, body: JSON.stringify({ token }) }),
        },
        { label: "GET session", promise: requestOn(port, "/api/session", { headers: { host: evilHost } }) },
        {
          label: "password sign-in",
          promise: requestOn(port, "/api/session/password", { method: "POST", headers: { host: evilHost, origin: evilOrigin, "content-type": "application/json" }, body: validLogin }),
        },
        {
          label: "second password sign-in",
          promise: requestOn(port, "/api/session/password", { method: "POST", headers: { host: evilHost, origin: evilOrigin, "content-type": "application/json" }, body: validLogin }),
        },
        { label: "project route", promise: requestOn(port, "/api/projects", { headers: { host: evilHost } }) },
      ];
      for (const entry of evilRequests) {
        const result = await entry.promise;
        assert.equal(result.status, 403, entry.label);
        assert.deepEqual(parsed(result), { error: "forbidden" }, entry.label);
      }
      assert.equal(
        await upgradeStatus(port, { host: evilHost, origin: evilOrigin, cookie: `schaltpult_session=${"A".repeat(43)}` }),
        403,
        "WS upgrade",
      );

      // Allowed Host and matching Origin work.
      assert.equal((await requestOn(port, "/", { headers: { host: allowedHost } })).status, 200);
      const noCookie = await requestOn(port, "/api/session", { headers: { host: allowedHost } });
      assert.equal(noCookie.status, 401);
      assert.deepEqual(parsed(noCookie), { error: "unauthorized", loginMethods: ["password"] });

      // Origin mismatch is still forbidden on an allowed Host.
      const mismatch = await requestOn(port, "/api/session/password", {
        method: "POST",
        headers: { host: allowedHost, origin: evilOrigin, "content-type": "application/json" },
        body: validLogin,
      });
      assert.equal(mismatch.status, 403);

      // The evil attempts did not advance the throttle (frozen clock): a wrong
      // credential on the allowed Host answers 401, not 429.
      const wrong = await requestOn(port, "/api/session/password", {
        method: "POST",
        headers: { host: allowedHost, origin: allowedOrigin, "content-type": "application/json" },
        body: wrongLogin,
      });
      assert.equal(wrong.status, 401);
      assert.deepEqual(parsed(wrong), { error: "unauthorized" });

      const signedIn = await requestOn(port, "/api/session/password", {
        method: "POST",
        headers: { host: allowedHost, origin: allowedOrigin, "content-type": "application/json" },
        body: validLogin,
      });
      assert.equal(signedIn.status, 200);
      assert.deepEqual(parsed(signedIn), { ok: true });
      const cookie = cookiePair(setCookieOf(signedIn));

      const session = await requestOn(port, "/api/session", { headers: { host: allowedHost, cookie } });
      assert.equal(session.status, 200);
      assert.deepEqual(parsed(session), { ok: true, loginMethods: ["password"] });

      const project = await requestOn(port, "/api/projects", { headers: { host: allowedHost, cookie } });
      assert.equal(project.status, 200);

      const redeemed = await requestOn(port, "/api/session", {
        method: "POST",
        headers: { host: allowedHost, origin: allowedOrigin, "content-type": "application/json" },
        body: JSON.stringify({ token }),
      });
      assert.equal(redeemed.status, 200, "the evil token request must not have consumed the token");

      for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]) {
        assert.equal((await requestOn(port, "/", { headers: { host } })).status, 200, `loopback host ${host}`);
      }
      assert.equal((await requestOn(port, "/", { headers: { host: `127.0.0.1:${port + 1}` } })).status, 403);

      // A valid cookie does not rescue a rebound Host.
      const evilSession = await requestOn(port, "/api/session", { headers: { host: evilHost, cookie } });
      assert.equal(evilSession.status, 403);
      assert.equal(await upgradeStatus(port, { host: evilHost, origin: evilOrigin, cookie }), 403);

      const frame = await firstWsFrame(port, { host: allowedHost, origin: allowedOrigin, cookie });
      assert.equal(frame.type, "session/status");
      assert.equal(frame.status, "authorized");
    } finally {
      await runtime.dispose();
    }
  });

  it("without allowedHosts a network bind still accepts a rebound Host on the password route (documented residual risk)", async () => {
    const runtime = await startIsolatedStandalone({ port: 0, host: "0.0.0.0", config: { kind: "default" }, credential: baseCredential() });
    try {
      const port = portOf(runtime);
      const evilHost = `evil.example:${port}`;
      const result = await requestOn(port, "/api/session/password", {
        method: "POST",
        headers: { host: evilHost, origin: `http://${evilHost}`, "content-type": "application/json" },
        body: JSON.stringify({ username: "alice", password: "wrong-password" }),
      });
      assert.equal(result.status, 401);
      assert.deepEqual(parsed(result), { error: "unauthorized" });
    } finally {
      await runtime.dispose();
    }
  });
});

describe("password auth across a reset restart handoff", () => {
  it("carries the credential and sessions to a server started with only the handoff", async () => {
    const first = await startIsolatedStandalone({ port: 0, config: { kind: "default" }, credential: baseCredential(), now: fastClock() });
    let handoff: ReturnType<IsolatedServer["server"]["authHandoff"]>;
    let cookie: string;
    const firstOrigin = originOf(first);
    try {
      const signedIn = await requestOn(portOf(first), "/api/session/password", {
        method: "POST",
        headers: { origin: firstOrigin, "content-type": "application/json" },
        body: JSON.stringify({ username: "alice", password: PASSWORD }),
      });
      assert.equal(signedIn.status, 200);
      const setCookie = setCookieOf(signedIn);
      cookie = cookiePair(setCookie);
      handoff = first.server.authHandoff();
      assert.deepEqual(handoff.credential, baseCredential());
      assert.equal(handoff.sessions?.includes(cookie.slice("schaltpult_session=".length)), true);
    } finally {
      await first.dispose();
    }

    const second = await startIsolatedStandalone({ port: 0, config: { kind: "default" }, authHandoff: handoff });
    try {
      const port = portOf(second);
      const origin = originOf(second);
      const unauthenticated = await requestOn(port, "/api/session");
      assert.equal(unauthenticated.status, 401);
      assert.deepEqual(parsed(unauthenticated), { error: "unauthorized", loginMethods: ["password"] });

      const oldSession = await requestOn(port, "/api/session", { headers: { cookie } });
      assert.equal(oldSession.status, 200);
      assert.deepEqual(parsed(oldSession), { ok: true, loginMethods: ["password"] });

      const tokenRedemption = await requestOn(port, "/api/session", {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ token: tokenOf(second) }),
      });
      assert.equal(tokenRedemption.status, 200, "password sessions do not consume the unused token across a handoff");

      const signedIn = await requestOn(port, "/api/session/password", {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ username: "alice", password: PASSWORD }),
      });
      assert.equal(signedIn.status, 200);
      const newCookie = cookiePair(setCookieOf(signedIn));
      assert.notEqual(newCookie, cookie);
      assert.equal((await requestOn(port, "/api/session", { headers: { cookie: newCookie } })).status, 200);
      assert.equal((await requestOn(port, "/api/session", { headers: { cookie } })).status, 200);
    } finally {
      await second.dispose();
    }
  });

  it("preserves a revoked token and dead sessions across restart while password sign-in still works", async () => {
    const first = await startIsolatedStandalone({ port: 0, config: { kind: "default" }, credential: baseCredential(), now: fastClock() });
    let handoff: ReturnType<IsolatedServer["server"]["authHandoff"]>;
    let cookie: string;
    const token = tokenOf(first);
    const firstPort = portOf(first);
    const firstOrigin = originOf(first);
    try {
      const signedIn = await requestOn(firstPort, "/api/session/password", {
        method: "POST",
        headers: { origin: firstOrigin, "content-type": "application/json" },
        body: JSON.stringify({ username: "alice", password: PASSWORD }),
      });
      assert.equal(signedIn.status, 200);
      cookie = cookiePair(setCookieOf(signedIn));
      const logout = await requestOn(firstPort, "/api/logout", { method: "POST", headers: { origin: firstOrigin, cookie } });
      assert.equal(logout.status, 200);
      handoff = first.server.authHandoff();
      assert.equal(handoff.revoked, true);
      assert.deepEqual(handoff.credential, baseCredential());
    } finally {
      await first.dispose();
    }

    const second = await startIsolatedStandalone({ port: 0, config: { kind: "default" }, authHandoff: handoff });
    try {
      const port = portOf(second);
      const origin = originOf(second);
      const deadToken = await requestOn(port, "/api/session", {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ token }),
      });
      assert.equal(deadToken.status, 401, "the revoked token stays dead after restart");
      assert.equal((await requestOn(port, "/api/session", { headers: { cookie } })).status, 401, "old sessions stay dead after restart");

      const unauthenticated = await requestOn(port, "/api/session");
      assert.equal(unauthenticated.status, 401);
      assert.deepEqual(parsed(unauthenticated), { error: "unauthorized", loginMethods: ["password"] });

      const signedIn = await requestOn(port, "/api/session/password", {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ username: "alice", password: PASSWORD }),
      });
      assert.equal(signedIn.status, 200);
      const newCookie = cookiePair(setCookieOf(signedIn));
      assert.equal((await requestOn(port, "/api/session", { headers: { cookie: newCookie } })).status, 200);
    } finally {
      await second.dispose();
    }
  });
});
