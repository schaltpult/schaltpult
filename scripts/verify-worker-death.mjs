#!/usr/bin/env node
// 49.1 (WS3/WS4): opt-in proof that a SIGKILLed Playwright worker orphans
// nothing. The spec writes { worker, serverPid, agentPid, stateDir } to an
// evidence file and then sleeps; this script kills that worker and asserts the
// server and its agent are gone 10 s later. Never wired into `npm test:*`.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const RUNNER = join(ROOT, "node_modules", "playwright", "cli.js");
const SPEC = "test/browser/webapp/teardown.spec.ts";
const EVIDENCE_WAIT_MS = 120_000;
const POLL_MS = 250;
const DEATH_WAIT_MS = 10_000;

const sleep = ms => new Promise(done => setTimeout(done, ms));

/** A live pid answers signal 0; ESRCH means it is gone (EPERM still means alive). */
function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code !== "ESRCH"; }
}

/** SIGKILL a pid, ignoring a process that is already gone. */
function kill(pid) {
  try { process.kill(pid, "SIGKILL"); } catch (error) { if (error.code !== "ESRCH") throw error; }
}

const evidenceDir = mkdtempSync(join(tmpdir(), "acp-worker-death-"));
const evidencePath = join(evidenceDir, "evidence.json");
let runner;
let runnerExited = false;
let output = "";

async function readEvidence() {
  for (let waited = 0; waited <= EVIDENCE_WAIT_MS; waited += POLL_MS) {
    if (existsSync(evidencePath)) {
      try { return JSON.parse(readFileSync(evidencePath, "utf8")); } catch { /* mid-write; poll again */ }
    }
    if (runnerExited) return undefined;
    await sleep(POLL_MS);
  }
  return undefined;
}

async function main() {
  runner = spawn(process.execPath, [
    RUNNER, "test", "--config", "config/playwright.webapp.config.ts", "--grep", "worker death", SPEC,
  ], {
    cwd: ROOT,
    env: { ...process.env, WEBAPP_WORKER_DEATH: "1", WEBAPP_EVIDENCE_FILE: evidencePath },
    stdio: ["ignore", "pipe", "pipe"],
  });
  runner.stdout.on("data", chunk => { output += chunk; });
  runner.stderr.on("data", chunk => { output += chunk; });
  runner.once("exit", () => { runnerExited = true; });

  const evidence = await readEvidence();
  if (evidence === undefined) {
    console.error("worker-death: the spec never wrote its evidence file");
    console.error(`--- playwright runner output ---\n${output}`);
    return 1;
  }

  const { worker, serverPid, agentPid } = evidence;
  if (!alive(worker)) {
    console.error(`worker-death: worker pid ${worker} was already gone before the kill`);
    console.error(`--- playwright runner output ---\n${output}`);
    return 1;
  }

  kill(worker);
  await sleep(DEATH_WAIT_MS);

  const survivors = [serverPid, agentPid].filter(pid => alive(pid));
  if (survivors.length > 0) {
    console.error(`worker-death: pid ${survivors.join(", ")} survived 10 s after the worker was killed`);
    console.error(`--- playwright runner output ---\n${output}`);
    return 1;
  }

  console.log(`worker-death: worker ${worker} killed; server ${serverPid} and agent ${agentPid} are ESRCH after 10 s`);
  return 0;
}

let exitCode = 1;
try {
  exitCode = await main();
} catch (error) {
  console.error(`worker-death: ${error instanceof Error ? error.message : String(error)}`);
} finally {
  // The runner exits non-zero by design once its worker is killed; only its
  // cleanup matters here, so its exit code is never the gate.
  if (runner !== undefined && !runnerExited) kill(runner.pid);
  await sleep(100);
  rmSync(evidenceDir, { recursive: true, force: true });
}
process.exitCode = exitCode;
