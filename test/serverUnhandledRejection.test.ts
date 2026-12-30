// F35: the standalone server process entry keeps running after an unhandled
// rejection, logging the redacted error.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { waitFor } from "./support/waitFor.js";

describe("standalone server unhandledRejection handling", () => {
  it("logs the redacted error and keeps serving", async function () {
    this.timeout(15_000);
    const root = await mkdtemp(join(tmpdir(), "acp-unhandled-"));
    const secret = "s3cr3t-env-value";
    const preload = join(root, "preload.cjs");
    await writeFile(preload, [
      "const original = process.stdout.write.bind(process.stdout);",
      "const originalLog = console.log;",
      "let fired = false;",
      "const trigger = (text) => {",
      "  if (fired || !String(text).includes('http://')) return;",
      "  fired = true;",
      `  setImmediate(() => { Promise.reject(new Error('boom-unhandled ${secret}')); });`,
      "};",
      "process.stdout.write = (...args) => {",
      "  const result = original(...args);",
      "  trigger(args[0]);",
      "  return result;",
      "};",
      "console.log = (...args) => {",
      "  const result = originalLog(...args);",
      "  trigger(args[0]);",
      "  return result;",
      "};",
    ].join("\n"));
    const child = spawn(process.execPath, [
      "-r", preload,
      join(__dirname, "..", "src", "server", "main.js"),
      "--port", "0",
      "--config", join(root, "cfg", "agents.json"),
    ], {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, SCHALTPULT_STATE_DIR: join(root, "state"), TEST_UNHANDLED_SECRET: secret },
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += String(chunk); });
    const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
    try {
      const lines = createInterface({ input: child.stdout });
      const url = await new Promise<string>((resolve, reject) => {
        lines.once("line", resolve);
        child.once("error", reject);
        child.once("exit", () => reject(new Error(`server exited before readiness: ${stderr}`)));
      });
      await waitFor(() => /boom-unhandled/.test(stderr), "the unhandled rejection log", 5_000);
      assert.equal(child.exitCode, null, `the server process stays alive; stderr: ${stderr}`);
      assert.match(stderr, /unhandledRejection/);
      assert.match(stderr, /boom-unhandled/);
      assert.match(stderr, /\[redacted\]/);
      assert.ok(!stderr.includes(secret), `no secret in stderr; got: ${stderr}`);
      const response = await fetch(new URL(url).origin);
      assert.equal(response.status, 200, "the server still serves requests");
      child.kill("SIGTERM");
      const code = await exited;
      assert.equal(code, 0, stderr);
    } finally {
      if (child.exitCode === null) child.kill("SIGKILL");
      await exited.catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });
});
