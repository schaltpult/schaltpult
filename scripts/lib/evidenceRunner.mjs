// Shared runner/evidence harness for the opt-in Playwright proof scripts and
// the tier manifest's `playwright --list` calls.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

export const EVIDENCE_WAIT_MS = 120_000;
export const POLL_MS = 250;

export function sleep(ms) {
  return new Promise((done) => setTimeout(done, ms));
}

/** A live pid answers signal 0; ESRCH means it is gone (EPERM still means alive). */
export function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== "ESRCH";
  }
}

/** SIGKILL a pid, ignoring a process that is already gone. */
export function kill(pid) {
  try {
    process.kill(pid, "SIGKILL");
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}

/**
 * Spawn the repo's Playwright CLI with stdout/stderr captured (and combined in
 * `output`), plus wait-for-evidence and cleanup helpers.
 */
export function spawnPlaywright(args, { env = process.env, cwd = DEFAULT_ROOT } = {}) {
  const cli = join(cwd, "node_modules", "playwright", "cli.js");
  const child = spawn(process.execPath, [cli, ...args], {
    cwd,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  let exited = false;
  // Decode as UTF-8 across chunk boundaries; concatenating raw Buffers breaks
  // multibyte characters that straddle two chunks.
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  child.once("exit", () => { exited = true; });
  const done = new Promise((resolveDone) => {
    child.on("error", (error) => resolveDone({ status: -1, stdout: "", stderr: String(error) }));
    child.on("close", (status) => resolveDone({ status, stdout, stderr }));
  });
  const waitForEvidence = async (path, predicate, { timeout = EVIDENCE_WAIT_MS, pollMs = POLL_MS } = {}) => {
    for (let waited = 0; waited <= timeout; waited += pollMs) {
      if (existsSync(path)) {
        try {
          const document = JSON.parse(readFileSync(path, "utf8"));
          if (predicate === undefined || predicate(document)) return document;
        } catch {
          // mid-write; poll again
        }
      }
      if (exited) return undefined;
      await sleep(pollMs);
    }
    return undefined;
  };
  return {
    child,
    done,
    get stdout() { return stdout; },
    get stderr() { return stderr; },
    get output() { return `${stdout}${stderr}`; },
    get exited() { return exited; },
    waitForEvidence,
    stop() {
      if (!exited) kill(child.pid);
    },
  };
}

/**
 * Spawn a Playwright run with an evidence directory, wait for the evidence
 * predicate, then call `check(evidence, runner)`. The runner's exit code is
 * never the gate; cleanup and the check's result are.
 */
export async function runWithEvidence({
  label,
  config,
  args = [],
  env = {},
  predicate,
  check,
  timeout = EVIDENCE_WAIT_MS,
  pollMs = POLL_MS,
  cleanup = [],
}) {
  const evidenceDir = mkdtempSync(join(tmpdir(), `acp-${label}-`));
  const evidencePath = join(evidenceDir, "evidence.json");
  const resolvedEnv = typeof env === "function" ? env(evidencePath) : env;
  const runner = spawnPlaywright(["test", "--config", config, ...args], {
    cwd: DEFAULT_ROOT,
    env: { ...process.env, ...resolvedEnv },
  });
  let exitCode = 1;
  try {
    const evidence = await runner.waitForEvidence(evidencePath, predicate, { timeout, pollMs });
    exitCode = await check(evidence, runner);
  } catch (error) {
    console.error(`${label}: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    // The runner exits non-zero by design when the check kills or injects a
    // failure; only the process cleanup matters here.
    runner.stop();
    for (const step of cleanup) await step();
    await sleep(100);
    rmSync(evidenceDir, { recursive: true, force: true });
  }
  return exitCode;
}
