#!/usr/bin/env node
// 49.1 (WR-01): opt-in proof that the harness fixture drains a failed spec's
// server in the second spec file of a one-worker run. The second proof test
// writes { serverPid, dead: true } only after observing ESRCH for the pid the
// first (throwing) test recorded; this script requires that parsed state, then
// confirms the pid is gone and reaps the runner. Never wired into `npm test:*`.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const RUNNER = join(ROOT, "node_modules", "playwright", "cli.js");
const EVIDENCE_WAIT_MS = 120_000;
const POLL_MS = 250;

const sleep = ms => new Promise(done => setTimeout(done, ms));

/** A live pid answers signal 0; ESRCH means it is gone (EPERM still means alive). */
function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code !== "ESRCH"; }
}

/** SIGKILL a pid, ignoring a process that is already gone. */
function kill(pid) {
  try { process.kill(pid, "SIGKILL"); } catch (error) { if (error.code !== "ESRCH") throw error; }
}

const evidenceDir = mkdtempSync(join(tmpdir(), "acp-harness-cleanup-"));
const evidencePath = join(evidenceDir, "evidence.json");
let runner;
let runnerExited = false;
let output = "";
let recordedPid;

/** The first test writes { serverPid }; the second rewrites it with dead: true. */
function settled(document) {
  return document !== undefined
    && document.dead === true
    && typeof document.serverPid === "number";
}

async function readSettledEvidence() {
  for (let waited = 0; waited <= EVIDENCE_WAIT_MS; waited += POLL_MS) {
    if (existsSync(evidencePath)) {
      try {
        const document = JSON.parse(readFileSync(evidencePath, "utf8"));
        if (typeof document.serverPid === "number") recordedPid = document.serverPid;
        if (settled(document)) return document;
      } catch { /* mid-write; poll again */ }
    }
    if (runnerExited) return undefined;
    await sleep(POLL_MS);
  }
  return undefined;
}

async function main() {
  runner = spawn(process.execPath, [
    RUNNER, "test", "--config", "config/playwright.harnessProof.config.ts",
  ], {
    cwd: ROOT,
    env: { ...process.env, HARNESS_CLEANUP_EVIDENCE: evidencePath },
    stdio: ["ignore", "pipe", "pipe"],
  });
  runner.stdout.on("data", chunk => { output += chunk; });
  runner.stderr.on("data", chunk => { output += chunk; });
  runner.once("exit", () => { runnerExited = true; });

  const evidence = await readSettledEvidence();
  if (evidence === undefined) {
    console.error("harness-cleanup: the second proof test never recorded { serverPid, dead: true }");
    console.error(`--- playwright runner output ---\n${output}`);
    return 1;
  }

  const { serverPid } = evidence;
  if (alive(serverPid)) {
    console.error(`harness-cleanup: server pid ${serverPid} still answers signal 0 after the runner exited`);
    console.error(`--- playwright runner output ---\n${output}`);
    return 1;
  }

  console.log(`harness-cleanup: second-file server disposed (pid ${serverPid} is ESRCH)`);
  return 0;
}

let exitCode = 1;
try {
  exitCode = await main();
} catch (error) {
  console.error(`harness-cleanup: ${error instanceof Error ? error.message : String(error)}`);
} finally {
  // The injected throw makes the runner exit non-zero by design; its exit code
  // is never the gate, only the process cleanup and the drained pid are.
  if (runner !== undefined && !runnerExited) kill(runner.pid);
  if (recordedPid !== undefined && alive(recordedPid)) kill(recordedPid);
  await sleep(100);
  rmSync(evidenceDir, { recursive: true, force: true });
}
process.exitCode = exitCode;
