#!/usr/bin/env node
// 49.1 (WR-01): opt-in proof that the harness fixture drains a failed spec's
// server in the second spec file of a one-worker run. The second proof test
// writes { serverPid, dead: true } only after observing ESRCH for the pid the
// first (throwing) test recorded; this script requires that parsed state, then
// confirms the pid is gone and reaps the runner. Never wired into `npm test:*`.
import { alive, kill, runWithEvidence } from "./lib/evidenceRunner.mjs";

/** The first test writes { serverPid }; the second rewrites it with dead: true. */
function settled(document) {
  return document !== undefined
    && document.dead === true
    && typeof document.serverPid === "number";
}

let recordedPid;

process.exitCode = await runWithEvidence({
  label: "harness-cleanup",
  config: "config/playwright.harnessProof.config.ts",
  env: (evidencePath) => ({ HARNESS_CLEANUP_EVIDENCE: evidencePath }),
  predicate: (document) => {
    if (typeof document.serverPid === "number") recordedPid = document.serverPid;
    return settled(document);
  },
  check: (evidence, runner) => {
    if (evidence === undefined) {
      console.error("harness-cleanup: the second proof test never recorded { serverPid, dead: true }");
      console.error(`--- playwright runner output ---\n${runner.output}`);
      return 1;
    }
    const { serverPid } = evidence;
    if (alive(serverPid)) {
      console.error(`harness-cleanup: server pid ${serverPid} still answers signal 0 after the runner exited`);
      console.error(`--- playwright runner output ---\n${runner.output}`);
      return 1;
    }
    console.log(`harness-cleanup: second-file server disposed (pid ${serverPid} is ESRCH)`);
    return 0;
  },
  cleanup: [
    () => { if (recordedPid !== undefined && alive(recordedPid)) kill(recordedPid); },
  ],
});
