// Finding and joining the server that already uses a state directory.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, mkdtemp, readFile, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { announceLocalServer } from "../src/server/localServerRecord.js";
import { createServerLink } from "../src/tui/nodePorts.js";
import { stopLocalServer } from "../src/tui/ownServer.js";
import { answerLocalSignIn, LOCAL_SERVER_FILE, LOCAL_SIGN_IN_PATH, newLocalKey, readLocalServer, signInLocally, type LocalServerRecord, type LocalSignInRequest } from "../src/util/localServer.js";
import { startIsolatedStandalone } from "./support/isolatedServer.js";

async function withStateDir(run: (stateDir: string) => Promise<void>): Promise<void> {
  const stateDir = await mkdtemp(join(tmpdir(), "schaltpult-local-"));
  try { await run(stateDir); } finally { await rm(stateDir, { recursive: true, force: true }); }
}

async function withHttp(listener: RequestListener, run: (origin: string) => Promise<void>): Promise<void> {
  const server = createServer(listener);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try { await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`); } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

describe("local server record", () => {
  it("joins the running server without a login and shares one session", async () => {
    const runtime = await startIsolatedStandalone({ port: 0, announceLocal: true });
    try {
      const path = join(runtime.stateDir, LOCAL_SERVER_FILE);
      assert.equal((await stat(path)).mode & 0o777, 0o600);
      const record = (await readLocalServer(runtime.stateDir))!;
      assert.equal(record.origin, new URL(runtime.url).origin);
      const cookies = new Set<string>();
      for (let i = 0; i < 20; i++) {
        const link = createServerLink(record.origin);
        assert.equal(await signInLocally(record, async (at, request) => {
          const response = await link.http(at, request);
          cookies.add((response as unknown as Response).headers.get("set-cookie")!);
          return response;
        }), "joined");
        assert.equal((await link.http("/api/projects")).status, 200);
      }
      assert.equal(cookies.size, 1); // twenty starts must not evict a browser
      // The one-time login link still works for a browser.
      const browser = createServerLink(record.origin);
      assert.equal((await browser.http("/api/session", { method: "POST", json: { token: new URL(runtime.url).hash.slice(1) } })).status, 200);
      // A logout ends the shared session too; proving the key again makes a new one.
      const joined = createServerLink(record.origin);
      await signInLocally(record, joined.http);
      assert.equal((await browser.http("/api/logout", { method: "POST" })).status, 200);
      assert.equal((await joined.http("/api/projects")).status, 401);
    } finally {
      await runtime.dispose();
    }
  });

  it("refuses a wrong key, and a server that announced nothing", async () => {
    const announced = await startIsolatedStandalone({ port: 0, announceLocal: true });
    const quiet = await startIsolatedStandalone({ port: 0 });
    try {
      for (const runtime of [announced, quiet]) {
        const record = { origin: new URL(runtime.url).origin, key: newLocalKey() };
        const link = createServerLink(record.origin);
        assert.equal(await signInLocally(record, link.http), "absent");
        assert.equal((await link.http("/api/projects")).status, 401);
      }
      assert.equal(await readLocalServer(quiet.stateDir), undefined);
    } finally {
      await announced.dispose();
      await quiet.dispose();
    }
  });

  it("does not trust, or give the key to, a program on the port of a dead server", async () => {
    let seen = "";
    await withHttp((req, res) => {
      req.on("data", chunk => { seen += String(chunk); });
      req.on("end", () => {
        res.setHeader("Set-Cookie", "schaltpult_session_0=forged");
        res.end(JSON.stringify({ ok: true, proof: (JSON.parse(seen) as LocalSignInRequest).proof }));
      });
    }, async origin => {
      const record = { origin, key: newLocalKey() };
      assert.equal(await signInLocally(record, createServerLink(origin).http), "absent");
      assert.ok(seen.length > 0 && !seen.includes(record.key));
      // What it collected proves nothing to a server at another address.
      const captured: unknown = JSON.parse(seen);
      assert.notEqual(answerLocalSignIn(record, captured), undefined);
      assert.equal(answerLocalSignIn({ ...record, origin: "http://127.0.0.1:1" }, captured), undefined);
    });
  });

  it("tells a silent server from an absent one", async () => {
    const record = { origin: "http://127.0.0.1:1", key: newLocalKey() };
    assert.equal(await signInLocally(record, createServerLink(record.origin).http), "absent");
    await withHttp(() => {}, async origin => {
      const { http } = createServerLink(origin);
      assert.equal(await signInLocally({ ...record, origin }, (path, request) => http(path, { ...request, timeoutMs: 50 })), "silent");
    });
  });

  it("a server that has ended since it answered counts as stopped", async () => {
    const child = spawn(process.execPath, ["-e", ""]);
    await once(child, "exit");
    const key = newLocalKey();
    let record: LocalServerRecord | undefined;
    await withHttp((req, res) => {
      let body = "";
      req.on("data", chunk => { body += String(chunk); });
      req.on("end", () => { res.end(JSON.stringify({ ok: true, proof: answerLocalSignIn(record!, JSON.parse(body)) })); });
    }, async origin => {
      record = { origin, key, pid: child.pid! };
      assert.equal(await stopLocalServer(async () => record, origin), undefined);
    });
  });

  it("reads the record only from a private regular file", async () => {
    await withStateDir(async stateDir => {
      const path = join(stateDir, LOCAL_SERVER_FILE);
      const record = { origin: "http://127.0.0.1:9", key: newLocalKey() };
      const write = (value: unknown): Promise<void> => writeFile(path, JSON.stringify(value), { mode: 0o600 });
      await write({ version: 1, ...record });
      assert.deepEqual(await readLocalServer(stateDir), record);
      await chmod(path, 0o644);
      assert.equal(await readLocalServer(stateDir), undefined);
      await chmod(path, 0o600);
      await rename(path, join(stateDir, "elsewhere"));
      await symlink(join(stateDir, "elsewhere"), path);
      assert.equal(await readLocalServer(stateDir), undefined);
      await rm(path);
      for (const bad of [null, { version: 2, ...record }, { version: 1, ...record, origin: "https://box" }, { version: 1, ...record, origin: "http://a@127.0.0.1:9" }, { version: 1, ...record, key: "short" }]) {
        await write(bad);
        assert.equal(await readLocalServer(stateDir), undefined, JSON.stringify(bad));
      }
    });
  });

  it("warns a second server and keeps the first one's record", async () => {
    const first = await startIsolatedStandalone({ port: 0, announceLocal: true });
    const before = await readFile(join(first.stateDir, LOCAL_SERVER_FILE), "utf8");
    const second = await announceLocalServer(first.stateDir, { origin: "http://127.0.0.1:9", key: newLocalKey() });
    try {
      assert.match(second.warning!, /already uses/);
      await second.withdraw();
      assert.equal(await readFile(join(first.stateDir, LOCAL_SERVER_FILE), "utf8"), before);
    } finally {
      await first.dispose();
    }
  });

  it("replaces the record a crashed server left, and removes its own", async () => {
    await withStateDir(async stateDir => {
      await announceLocalServer(stateDir, { origin: "http://127.0.0.1:1", key: newLocalKey() });
      const record = { origin: "http://127.0.0.1:2", key: newLocalKey() };
      const next = await announceLocalServer(stateDir, record);
      assert.equal(next.warning, undefined);
      assert.deepEqual(await readLocalServer(stateDir), record);
      await next.withdraw();
      assert.equal(await readLocalServer(stateDir), undefined);
    });
  });
});
