// SUP-F1: every child-mode fixture agent must end itself when its transport
// closes, and the shared lifetime guard must actually abort on stdin close.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOTS = ["test/support", "test/browser/webapp/support", "test/soak/support"];
// Raw readline agents that manage their own stdin end/close handling.
const ALLOW_LIST = new Set([
  "test/support/echoAgent.ts",
  "test/support/v1OnlyAgent.ts",
  "test/browser/webapp/support/steeringAgent.ts",
]);

function fixtureAgentFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (full.endsWith(".ts")) out.push(full);
    }
  };
  for (const root of ROOTS) walk(root);
  return out;
}

function childAgentViolations(): string[] {
  const violations: string[] = [];
  for (const full of fixtureAgentFiles()) {
    const source = readFileSync(full, "utf8");
    const childAgent = /ndJsonStream\s*\(/.test(source) || /process\.stdin\.resume\s*\(/.test(source);
    if (!childAgent) continue;
    if (/installTransportLifetime\s*\(/.test(source)) continue;
    if (ALLOW_LIST.has(full)) continue;
    violations.push(full);
  }
  return violations;
}

function waitForMarker(child: ChildProcess, timeoutMs: number): Promise<void> {
  return new Promise((resolveReady, reject) => {
    let stdout = "";
    const timer = setTimeout(() => reject(new Error(`fixture did not become ready: ${stdout}`)), timeoutMs);
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
      if (stdout.includes("ready:")) {
        clearTimeout(timer);
        resolveReady();
      }
    });
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
  });
}

function waitForExit(child: ChildProcess, timeoutMs: number): Promise<number | null> {
  return new Promise((resolveExit, reject) => {
    const timer = setTimeout(() => reject(new Error("fixture did not exit after stdin close")), timeoutMs);
    child.once("exit", (code) => { clearTimeout(timer); resolveExit(code); });
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
  });
}

describe("fixture agent transport lifetime (SUP-F1)", () => {
  it("every child-mode fixture agent installs the transport lifetime guard or is allow-listed", () => {
    assert.deepEqual(childAgentViolations(), []);
  });

  it("installTransportLifetime exits 0 and marks transport-closed when stdin closes", async function () {
    this.timeout(10_000);
    const modulePath = require.resolve("./support/fixtureLifetime.js");
    const script = [
      `const { installTransportLifetime } = require(${JSON.stringify(modulePath)});`,
      "const signal = installTransportLifetime(line => process.stdout.write(`mark:${line}\\n`));",
      "process.stdout.write(`ready:${signal instanceof AbortSignal}\\n`);",
      "process.stdin.resume();",
    ].join("\n");
    const child = spawn(process.execPath, ["-e", script], { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    child.stdout?.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
    try {
      await waitForMarker(child, 5000);
      assert.match(stdout, /ready:true/);
      child.stdin?.end();
      const code = await waitForExit(child, 5000);
      assert.equal(code, 0, `exit code was ${String(code)}`);
      assert.match(stdout, /mark:transport-closed/);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      child.stdout?.destroy();
      child.stderr?.destroy();
      child.stdin?.destroy();
    }
  });
});
