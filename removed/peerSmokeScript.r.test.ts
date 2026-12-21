// Extracted from ./peerSmokeScript.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// V8 E: scripts/acp-peer-smoke.mjs against the two fake agents. The script
// itself drives the compiled app modules (dist-test, produced by the suite's
// tsc-test step): v1-only with auto → 1, v2 with v2 → 2, v2 with auto → 2.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const SCRIPT = join(process.cwd(), "scripts/acp-peer-smoke.mjs");

async function smoke(args: string[]): Promise<{ stdout: string; stderr: string }> {
  const cwd = await mkdtemp(join(tmpdir(), "acp-smoke-"));
  try {
    return await run(process.execPath, [SCRIPT, ...args, "--cwd", cwd], {
      cwd: process.cwd(),
      timeout: 240_000,
      maxBuffer: 4 * 1024 * 1024,
    });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

describe("acp-peer-smoke script (V8)", function () {
  this.timeout(300_000);

  it("v1-only agent with auto negotiates v1 through the one fallback", async () => {
    const { stdout } = await smoke([
      "--agent", "test/support/v1OnlyAgent.ts",
      "--protocol", "auto",
      "--expect-version", "1",
    ]);
    assert.match(stdout, /step negotiate: ok \(ACP v1, fell back from v2\)/);
    assert.match(stdout, /step prompt: ok/);
    assert.match(stdout, /SMOKE OK/);
  });

  it("v2 agent with auto stays on v2 without a fallback", async () => {
    const { stdout } = await smoke([
      "--agent", "test/support/v2Agent.ts",
      "--env", "ACP_V2_AGENT_CHILD=1",
      "--protocol", "auto",
      "--expect-version", "2",
    ]);
    assert.doesNotMatch(stdout, /step fallback/);
    assert.match(stdout, /SMOKE OK/);
  });
});
