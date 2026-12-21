// Extracted from ./releaseValidation.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "mocha";

/**
 * Release workflow contract (06.2-29 T04).
 *
 * The origin is NOT GitHub-hosted, so these workflows only execute once a
 * runner (GitHub Actions or a compatible self-hosted/act runner) is actually
 * configured against this repository. This contract test pins the command
 * matrix so the YAML cannot silently drift from the release gates:
 *   - build before unit/renderer tests, package before freshness
 *   - Linux: audited Chromium specs + installer preservation suite
 *   - Windows: native PowerShell env assignment (no POSIX `VAR=1 npm`), full
 *     unit suite so the native windowsProcessTree assertions cannot be
 *     grep-skipped.
 */

const WORKFLOW = join(__dirname, "..", "..", ".github", "workflows", "release-validation.yml");

function workflow(): string {
  return readFileSync(WORKFLOW, "utf8");
}

describe("release validation workflow (T04)", () => {

  it("documents that execution requires a configured runner (non-GitHub origin)", () => {
    assert.match(workflow(), /runner/i);
  });
});
