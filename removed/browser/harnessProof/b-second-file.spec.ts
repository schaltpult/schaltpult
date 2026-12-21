// 49.1 (WR-01): second spec file in the same worker. The first test starts a
// real server and throws before its own `dispose()`, so only the harness fixture
// can retire it. The second test (a fresh worker: Playwright restarts the worker
// after a failure) checks the two marks only `dispose()` leaves: the pid answers
// ESRCH and the owned state dir is gone. The worker-exit IPC lease stops the
// server too, but never removes the dir, so the pid alone would pass vacuously.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { expect } from "@playwright/test";
import { startServerWith, test } from "../webapp/support/serverHarness";

const evidencePath = process.env.HARNESS_CLEANUP_EVIDENCE;
if (evidencePath === undefined) throw new Error("HARNESS_CLEANUP_EVIDENCE is required for the harness proof");

type Evidence = { serverPid: number; stateDir?: string; dead?: boolean };

function writeEvidence(evidence: Evidence): void {
  writeFileSync(evidencePath!, JSON.stringify(evidence));
}

/** A live pid answers signal 0; ESRCH means it is gone (EPERM still means alive). */
function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
}

test("first test leaves a live server behind", async () => {
  const server = await startServerWith({ onSpawn: pid => writeEvidence({ serverPid: pid }) });
  writeEvidence({ serverPid: server.pid, stateDir: server.stateDir });
  throw new Error("injected failure: this spec never reaches its own dispose()");
});

test("second test sees the recorded server disposed", async () => {
  const { serverPid, stateDir } = JSON.parse(readFileSync(evidencePath!, "utf8")) as Evidence;
  const deadline = Date.now() + 10_000;
  while ((alive(serverPid) || !recordedStateDirGone(stateDir)) && Date.now() < deadline) await new Promise(done => setTimeout(done, 100));
  expect(alive(serverPid), `server pid ${serverPid} was not drained by the harness`).toBe(false);
  expect(existsSync(stateDir!), `state dir ${stateDir} survived: dispose() never ran`).toBe(false);
  writeEvidence({ serverPid, dead: true });
});

function recordedStateDirGone(stateDir: string | undefined): boolean {
  return stateDir !== undefined && !existsSync(stateDir);
}
