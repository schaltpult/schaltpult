// Reset-all process restart with REAL child processes: the wrapper forks a child,
// the port and auth state travel over IPC, a later reset exits the child with
// RESET_RESTART and the wrapper respawns it (no second wrapper), a failed
// restart stops with RESET_STOPPED, and a signal reaches the child.

import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { RESET_PHRASE } from "../src/application/resetAll.js";
import { RESET_STOPPED_EXIT_CODE } from "../src/server/resetAll.js";
import { connectClient } from "./support/wsClient.js";

type Running = {
  child: ChildProcess;
  url: string;
  port: number;
  token: string;
  stderr: string[];
  exited: Promise<number | null>;
};

const live = new Set<ChildProcess>();

async function startServerProcess(root: string, extraEnv: Record<string, string> = {}): Promise<Running> {
  const child = spawn(process.execPath, ["dist-test/src/server/main.js", "--port", "0", "--config", join(root, "cfg", "agents.json")], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, SCHALTPULT_STATE_DIR: join(root, "state"), ...extraEnv },
  });
  live.add(child);
  const stderr: string[] = [];
  createInterface({ input: child.stderr! }).on("line", (line) => stderr.push(line));
  const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
  try {
    const lines = createInterface({ input: child.stdout! });
    const url = await new Promise<string>((resolve, reject) => {
      lines.once("line", resolve);
      child.once("error", reject);
      child.once("exit", () => reject(new Error(`server exited before readiness: ${stderr.join("\n")}`)));
    });
    const parsed = new URL(url);
    return { child, url, port: Number(parsed.port), token: parsed.hash.slice(1), stderr, exited };
  } catch (error) {
    child.kill("SIGKILL");
    throw error;
  }
}

function post(port: number, path: string, body: string, cookie?: string): Promise<{ status: number; cookie?: string }> {
  return new Promise((resolve, reject) => {
    const origin = `http://127.0.0.1:${port}`;
    const headers: Record<string, string> = { origin, host: `127.0.0.1:${port}`, "content-type": "application/json" };
    if (cookie !== undefined) headers.cookie = cookie;
    const req = http.request({ host: "127.0.0.1", port, path, method: "POST", headers }, (res) => {
      res.resume();
      res.on("end", () => resolve({ status: res.statusCode ?? 0, cookie: res.headers["set-cookie"]?.[0]?.split(";")[0] }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

function get(port: number, path: string, cookie?: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { host: `127.0.0.1:${port}` };
    if (cookie !== undefined) headers.cookie = cookie;
    const req = http.request({ host: "127.0.0.1", port, path, method: "GET", headers }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
    req.on("error", reject);
    req.end();
  });
}

async function waitUntil(label: string, probe: () => Promise<boolean>, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try { if (await probe()) return; } catch { /* not yet */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`timed out: ${label}`);
}

async function resetOnce(server: Running, cookie: string): Promise<void> {
  const origin = `http://127.0.0.1:${server.port}`;
  const client = await connectClient(origin, cookie);
  try {
    client.send({ command: "app/reset-all", phrase: RESET_PHRASE });
    const done = await client.waitFor((f) => f.t === "app/reset-done", "reset-done");
    assert.equal(done.ok, true);
  } finally {
    client.ws.terminate();
  }
}

describe("reset-all process restart (real processes)", function () {
  this.timeout(90_000);
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "acp-reset-proc-"));
    await mkdir(join(root, "cfg"));
    await mkdir(join(root, "state"));
  });
  afterEach(async () => {
    for (const child of live) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    live.clear();
    await rm(root, { recursive: true, force: true });
  });

  it("restarts on the same port with the same token and session; a second reset does not nest a wrapper; SIGTERM stops everything", async () => {
    await writeFile(join(root, "cfg", "agents.json"), "{}");
    await writeFile(join(root, "state", "history.json"), "{}");
    await writeFile(join(root, "state", "projects.json"), '{"version":1,"projects":[]}');
    const server = await startServerProcess(root);
    const redeemed = await post(server.port, "/api/session", JSON.stringify({ token: server.token }));
    assert.equal(redeemed.status, 200);
    const cookie = redeemed.cookie!;

    await resetOnce(server, cookie);
    // Same port, same session: the restarted server accepts the old cookie.
    await waitUntil("restarted server answers", async () => (await get(server.port, "/api/session", cookie)) === 200);
    assert.ok(!existsSync(join(root, "cfg", "agents.json")));
    assert.ok(!existsSync(join(root, "state", "history.json")));
    assert.ok(existsSync(join(root, "state", "projects.json")));
    await waitUntil("child logged the restart", async () => server.stderr.some((l) => l.includes("restarted after reset")));
    assert.equal(server.child.exitCode, null, "the original PID stays alive as the wrapper");

    // Second reset in the child: exits RESET_RESTART, the wrapper respawns.
    await writeFile(join(root, "state", "history.json"), "{}");
    await resetOnce(server, cookie);
    await waitUntil("second restart answers", async () => !existsSync(join(root, "state", "history.json")) && (await get(server.port, "/api/session", cookie)) === 200);
    await waitUntil("second restart logged", async () => server.stderr.filter((l) => l.includes("restarted after reset")).length >= 2);
    assert.equal(server.child.exitCode, null);

    server.child.kill("SIGTERM");
    assert.equal(await server.exited, 0);
    await waitUntil("port released", async () => new Promise<boolean>((resolve) => {
      const socket = net.connect(server.port, "127.0.0.1");
      socket.once("connect", () => { socket.destroy(); resolve(false); });
      socket.once("error", () => resolve(true));
    }));
  });

  it("stops with RESET_STOPPED when the port is taken during the restart window", async () => {
    const server = await startServerProcess(root);
    const redeemed = await post(server.port, "/api/session", JSON.stringify({ token: server.token }));
    const blocker = net.createServer();
    try {
      const origin = `http://127.0.0.1:${server.port}`;
      const client = await connectClient(origin, redeemed.cookie!);
      // Steal the port as soon as the wrapper releases it.
      const steal = (async () => {
        const deadline = Date.now() + 20_000;
        while (Date.now() < deadline) {
          try {
            await new Promise<void>((resolve, reject) => { blocker.once("error", reject); blocker.listen(server.port, "127.0.0.1", () => resolve()); });
            return;
          } catch { await new Promise((r) => setTimeout(r, 5)); blocker.removeAllListeners("error"); }
        }
      })();
      client.send({ command: "app/reset-all", phrase: RESET_PHRASE });
      await client.waitFor((f) => f.t === "app/reset-done", "reset-done");
      client.ws.terminate();
      await steal;
      assert.equal(await server.exited, RESET_STOPPED_EXIT_CODE);
      assert.ok(server.stderr.some((l) => l.includes("restart failed") && l.includes("start the server again")));
    } finally {
      blocker.close();
    }
  });
});
