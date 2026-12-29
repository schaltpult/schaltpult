// The printed login URL must be openable for an IPv6 bind, and a closed
// terminal (SIGHUP) must run the same retirement as SIGINT/SIGTERM.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runStandalone, startIsolatedStandalone } from "./support/isolatedServer.js";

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

  it("refuses an empty bracketed --host before binding", () => {
    const root = mkdtempSync(join(tmpdir(), "acp-empty-host-"));
    try {
      const result = spawnSync(process.execPath, [join(__dirname, "..", "src", "server", "main.js"), "--host", "[]"], {
        env: { ...process.env, SCHALTPULT_STATE_DIR: root },
        encoding: "utf8",
        timeout: 5_000,
      });
      assert.equal(result.signal, null, result.stderr);
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /Invalid host/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("retires and reports on SIGHUP", async function () {
    if (process.platform === "win32") this.skip();
    const { code, signal, stderr } = await runStandalone([], "SIGHUP", { tmpPrefix: "acp-sighup-" });
    assert.equal(signal, null, stderr);
    assert.equal(code, 0, stderr);
    assert.match(stderr, /shutdown: /);
  });

  it("warns on stderr when bound to a non-loopback host", async () => {
    const { code, signal, stderr } = await runStandalone(["--host", "0.0.0.0", "--port", "0"], "SIGTERM", {
      tmpPrefix: "acp-network-warning-",
    });
    assert.equal(code, 0, stderr);
    assert.equal(signal, null, stderr);
    assert.match(stderr, /warning: listening on non-loopback address 0\.0\.0\.0;/);
  });
});
