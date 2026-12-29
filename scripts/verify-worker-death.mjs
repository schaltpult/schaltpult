#!/usr/bin/env node
// 49.1 (WS3/WS4): opt-in proof that a SIGKILLed Playwright worker orphans
// nothing. The spec writes { worker, serverPid, agentPid, stateDir } to an
// evidence file and then sleeps; this script kills that worker and asserts the
// server and its agent are gone 10 s later. Never wired into `npm test:*`.
import { alive, kill, runWithEvidence, sleep } from "./lib/evidenceRunner.mjs";

const SPEC = "test/browser/webapp/teardown.spec.ts";
const DEATH_WAIT_MS = 10_000;

process.exitCode = await runWithEvidence({
  label: "worker-death",
  config: "config/playwright.webapp.config.ts",
  args: ["--grep", "worker death", SPEC],
  env: (evidencePath) => ({ WEBAPP_WORKER_DEATH: "1", WEBAPP_EVIDENCE_FILE: evidencePath }),
  predicate: () => true,
  check: async (evidence, runner) => {
    if (evidence === undefined) {
      console.error("worker-death: the spec never wrote its evidence file");
      console.error(`--- playwright runner output ---\n${runner.output}`);
      return 1;
    }

    const { worker, serverPid, agentPid } = evidence;
    if (!alive(worker)) {
      console.error(`worker-death: worker pid ${worker} was already gone before the kill`);
      console.error(`--- playwright runner output ---\n${runner.output}`);
      return 1;
    }

    kill(worker);
    await sleep(DEATH_WAIT_MS);

    const survivors = [serverPid, agentPid].filter(pid => alive(pid));
    if (survivors.length > 0) {
      console.error(`worker-death: pid ${survivors.join(", ")} survived 10 s after the worker was killed`);
      console.error(`--- playwright runner output ---\n${runner.output}`);
      return 1;
    }

    console.log(`worker-death: worker ${worker} killed; server ${serverPid} and agent ${agentPid} are ESRCH after 10 s`);
    return 0;
  },
});
