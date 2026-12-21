import { strict as assert } from "node:assert";
import { request } from "node:http";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startIsolatedStandalone, type IsolatedServer } from "./support/isolatedServer.js";

describe("local request policy", () => {
  it("permits only public top-level document navigation with fetch-site none", async () => {
    const runtime = await startIsolatedStandalone({ port: 0, config: { kind: "default" } });
    try {
      const url = new URL(runtime.url);
      const probe = (path: string, headers: Record<string, string | string[]>, method = "GET") => new Promise<number>((resolve, reject) => {
        const req = request(`${url.origin}${path}`, { method, headers }, res => { res.resume(); res.on("end", () => resolve(res.statusCode!)); });
        req.on("error", reject); req.end();
      });
      const navigation = { "sec-fetch-site": "none", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" };
      assert.equal(await probe("/", navigation), 200);
      for (const headers of [
        { "sec-fetch-site": "none" },
        { ...navigation, "sec-fetch-mode": "cors" },
        { ...navigation, "sec-fetch-dest": "empty" },
        { ...navigation, "sec-fetch-mode": ["navigate", "navigate"] },
        { ...navigation, "sec-fetch-dest": ["document", "document"] },
        { ...navigation, "sec-fetch-site": ["none", "none"] },
        { ...navigation, "sec-fetch-site": "cross-site" },
        { ...navigation, "sec-fetch-site": "same-site" },
        { ...navigation, host: "evil.example" },
        { ...navigation, origin: "http://evil.example" },
      ]) assert.equal(await probe("/", headers), 403);
      assert.equal(await probe("/", { "sec-fetch-site": "same-origin" }), 200);
      assert.equal(await probe("/", {}), 200);
      const response = await fetch(`${url.origin}/api/session`, { method: "POST", headers: { origin: url.origin }, body: JSON.stringify({ token: url.hash.slice(1) }) });
      const cookie = response.headers.get("set-cookie")!.split(";")[0];
      assert.equal(await probe("/api/session", { ...navigation, cookie }), 403);
      assert.equal(await probe("/api/session", { ...navigation, origin: url.origin }, "POST"), 403);
    } finally { await runtime.dispose(); }
  });
  it("rejects invalid host and origin before session access", async () => {
    const runtime = await startIsolatedStandalone({ port: 0, config: { kind: "default" } });
    try {
      const url = new URL(runtime.url);
      const probe = (path: string, headers: Record<string, string>, method = "GET") => new Promise<number>((resolve, reject) => {
        const req = request(`${url.origin}${path}`, { method, headers }, res => { res.resume(); res.on("end", () => resolve(res.statusCode!)); });
        req.on("error", reject); req.end();
      });
      assert.equal(await probe("/missing", { host: "evil.example" }), 404);
      assert.equal(await probe("/api/session", { host: "evil.example" }), 403);
      assert.equal(await probe("/api/session", { origin: "null" }), 403);
      assert.equal(await probe("/api/session", { "sec-fetch-site": "cross-site" }), 403);
      assert.equal(await probe("/api/session", {}), 401);
      assert.equal(await probe("/api/session", {}, "POST"), 403);
      assert.equal(await probe("/api/session", { cookie: "schaltpult_session=a; schaltpult_session=b" }), 403);
    } finally { await runtime.dispose(); }
  });
  it("serves the shell for a project-specific address-bar navigation", async () => {
    const runtime = await startIsolatedStandalone({ port: 0, config: { kind: "default" } });
    try {
      const url = new URL(runtime.url);
      const probe = (path: string, headers: Record<string, string | string[]>, method = "GET") => new Promise<number>((resolve, reject) => {
        const req = request(`${url.origin}${path}`, { method, headers }, res => { res.resume(); res.on("end", () => resolve(res.statusCode!)); });
        req.on("error", reject); req.end();
      });
      const navigation = { "sec-fetch-site": "none", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" };
      const shell = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = request(`${url.origin}/?project=abc`, { headers: navigation }, res => {
          let body = ""; res.on("data", chunk => { body += chunk.toString(); });
          res.on("end", () => resolve({ status: res.statusCode!, body }));
        });
        req.on("error", reject); req.end();
      });
      assert.equal(shell.status, 200);
      assert.match(shell.body, /id="app"/);
      assert.equal(await probe("/?project=abc", {}), 200);
      assert.equal(await probe("/?project=abc", { "sec-fetch-site": "same-origin" }), 200);
      assert.equal(await probe("/missing?project=abc", navigation), 404);
      assert.equal(await probe("/missing?project=abc", {}), 404);
      for (const headers of [
        { "sec-fetch-site": "none" },
        { ...navigation, "sec-fetch-mode": "cors" },
        { ...navigation, "sec-fetch-dest": "empty" },
        { ...navigation, "sec-fetch-mode": ["navigate", "navigate"] },
        { ...navigation, "sec-fetch-dest": ["document", "document"] },
        { ...navigation, "sec-fetch-site": ["none", "none"] },
        { ...navigation, "sec-fetch-site": "cross-site" },
        { ...navigation, "sec-fetch-site": "same-site" },
        { ...navigation, host: "evil.example" },
        { ...navigation, origin: "http://evil.example" },
      ]) assert.equal(await probe("/?project=x", headers), 403);
    } finally { await runtime.dispose(); }
  });
  it("refuses duplicate token fields without consuming the token", async () => {
    const runtime = await startIsolatedStandalone({ port: 0, config: { kind: "default" } });
    try {
      const url = new URL(runtime.url); const token = url.hash.slice(1);
      const status = await new Promise<number>((resolve, reject) => {
        const req = request(`${url.origin}/api/session`, { method: "POST", headers: { origin: url.origin, "content-type": "application/json" } }, res => { res.resume(); res.on("end", () => resolve(res.statusCode!)); });
        req.on("error", reject); req.end(`{"token":"bad","token":"${token}"}`);
      });
      assert.equal(status, 400);
      const result = await fetch(`${url.origin}/api/session`, { method: "POST", headers: { origin: url.origin }, body: JSON.stringify({ token }) });
      assert.equal(result.status, 200);
    } finally { await runtime.dispose(); }
  });
});

describe("pagehide beacon (49 D-01)", () => {
  type Probe = (path: string, headers: Record<string, string>, method?: string, body?: string) => Promise<number>;
  const probe: Probe = (path, headers, method = "GET", body) => new Promise((resolve, reject) => {
    const req = request(path, { method, headers }, res => { res.resume(); res.on("end", () => resolve(res.statusCode!)); });
    req.on("error", reject);
    req.end(body);
  });

  async function beaconServer(): Promise<{ runtime: IsolatedServer; origin: string; cookie: string; projectId: string; directory: string }> {
    const directory = await realpath(await mkdtemp(join(tmpdir(), "acp-beacon-")));
    // Every later setup step must release the server and directory on failure (AGENTS.md: never leak a child).
    const release = async (runtime: IsolatedServer | undefined): Promise<void> => {
      if (runtime) await runtime.dispose();
      await rm(directory, { recursive: true, force: true });
    };
    let runtime: IsolatedServer | undefined;
    try {
      runtime = await startIsolatedStandalone({ port: 0, config: { kind: "default" } });
      const url = new URL(runtime.url);
      const session = await fetch(`${url.origin}/api/session`, { method: "POST", headers: { origin: url.origin }, body: JSON.stringify({ token: url.hash.slice(1) }) });
      const cookie = session.headers.get("set-cookie")!.split(";")[0];
      const select = await fetch(`${url.origin}/api/projects/select`, {
        method: "POST",
        headers: { origin: url.origin, cookie, "content-type": "application/json" },
        body: JSON.stringify({ directory }),
      });
      const projectId = (JSON.parse(await select.text()) as { projectId: string }).projectId;
      return { runtime, origin: url.origin, cookie, projectId, directory };
    } catch (error) {
      await release(runtime);
      throw error;
    }
  }

  it("answers only a same-origin session request", async function () {
    this.timeout(30_000);
    const { runtime, origin, cookie, projectId, directory } = await beaconServer();
    try {
      const body = JSON.stringify({ projectId, token: "A".repeat(22) });
      const post = (headers: Record<string, string>, payload?: string): Promise<number> =>
        probe(`${origin}/api/tab/pagehide`, { "content-type": "application/json", ...headers }, "POST", payload ?? body);
      assert.equal(await post({ origin }, body), 401, "a beacon without the session cookie is unauthorized");
      assert.equal(await post({ cookie }), 403, "a beacon without Origin is forbidden");
      assert.equal(await post({ cookie, origin: "http://evil.example" }), 403, "a cross-site beacon is forbidden");
      assert.equal(await post({ cookie, origin, host: "evil.example" }), 403, "a forged Host is forbidden");
      assert.equal(await probe(`${origin}/api/tab/pagehide`, { cookie }, "GET"), 404, "the beacon is POST-only");
      assert.equal(await post({ cookie, origin }), 204, "a well-formed beacon for an unknown token answers 204");
      assert.equal(runtime.server.projects.get(projectId)?.tabContexts().get("A".repeat(22)), undefined, "no context is created");
    } finally {
      await runtime.dispose();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("refuses malformed and oversized bodies without revealing the token", async function () {
    this.timeout(30_000);
    const captured: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => { captured.push(args.map(part => String(part)).join(" ")); };
    const { runtime, origin, cookie, projectId, directory } = await beaconServer();
    try {
      const token = "B".repeat(22);
      const url = `${origin}/api/tab/pagehide`;
      const post = (payload: string): Promise<number> =>
        probe(url, { origin, cookie, "content-type": "application/json" }, "POST", payload);
      assert.equal(await post(JSON.stringify({ projectId, token, pad: "x".repeat(400) })), 400, "an oversized body is refused");
      assert.equal(await post("not json"), 400, "a non-JSON body is refused");
      assert.equal(await post(JSON.stringify({ projectId, token: "B".repeat(21) })), 400, "a token of the wrong shape is refused");
      assert.equal(await post(JSON.stringify({ token })), 400, "a body without a project is refused");
      assert.equal(await post(JSON.stringify({ projectId, token, extra: true })), 400, "an unknown key is refused");
      assert.equal(await post(JSON.stringify({ projectId, token })), 204, "the well-formed beacon is accepted");
      assert.equal(captured.some(line => line.includes(token)), false, "the token never reaches the log");
    } finally {
      console.error = original;
      await runtime.dispose();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
