// The printed login URL must be openable for an IPv6 bind, and a closed
// terminal (SIGHUP) must run the same retirement as SIGINT/SIGTERM.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startIsolatedStandalone } from "./support/isolatedServer.js";

describe("standalone bind address and signals", () => {
  for (const host of ["[::1]"]) {
    it(`prints an openable login URL for --host ${host}`, async () => {
      const runtime = await startIsolatedStandalone({ port: 0, host, config: { kind: "default" } });
      try {
        const url = new URL(runtime.url);
        assert.equal(url.hostname, "[::1]");
        assert.equal((await fetch(url.origin)).status, 200);
      } finally { await runtime.dispose(); }
    });
  }

  it("retires and reports on SIGHUP", async function () {
    if (process.platform === "win32") this.skip();
    const root = await mkdtemp(join(tmpdir(), "acp-sighup-"));
    const child = spawn(process.execPath, [join(__dirname, "..", "src", "server", "main.js")], {
      env: { ...process.env, SCHALTPULT_STATE_DIR: root },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const exited = once(child, "exit");
    try {
      let stderr = "";
      child.stderr.on("data", (chunk) => { stderr += String(chunk); });
      await once(child.stdout, "data");
      child.kill("SIGHUP");
      const [code, signal] = await exited;
      assert.equal(signal, null, stderr);
      assert.equal(code, 0, stderr);
      assert.match(stderr, /shutdown: /);
    } finally {
      child.kill("SIGKILL");
      await rm(root, { recursive: true, force: true });
    }
  });

  it("warns on stderr when bound to a non-loopback host", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-network-warning-"));
    const child = spawn(process.execPath, [join(__dirname, "..", "src", "server", "main.js"), "--host", "0.0.0.0", "--port", "0"], {
      env: { ...process.env, SCHALTPULT_STATE_DIR: root },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const exited = once(child, "exit");
    try {
      let stderr = "";
      child.stderr.on("data", (chunk) => { stderr += String(chunk); });
      await once(child.stdout, "data");
      child.kill("SIGTERM");
      const [code, signal] = await exited;
      assert.equal(code, 0, stderr);
      assert.equal(signal, null, stderr);
      assert.match(stderr, /warning: listening on non-loopback address 0\.0\.0\.0;/);
    } finally {
      child.kill("SIGKILL");
      await rm(root, { recursive: true, force: true });
    }
  });
});
