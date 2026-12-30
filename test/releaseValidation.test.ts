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

function job(text: string, id: string): string {
  const start = text.indexOf(`  ${id}:`);
  assert.ok(start >= 0, `workflow must define job ${id}`);
  const headers = /\n  [A-Za-z0-9_-]+:\r?\n/g;
  headers.lastIndex = start + 1;
  const next = headers.exec(text);
  return text.slice(start, next ? next.index : undefined);
}

function stepOrder(jobText: string, needle: string): number {
  const idx = jobText.indexOf(needle);
  assert.ok(idx >= 0, `job must contain "${needle}"`);
  return idx;
}

describe("release validation workflow (T04)", () => {

  it("both jobs use lockfile installs and development Node 24", () => {
    const text = workflow();
    for (const id of ["release-linux", "release-windows"]) {
      const j = job(text, id);
      assert.match(j, /node-version:\s*["']?24/);
      assert.ok(j.includes("npm ci"), `${id} must install from the lockfile`);
    }
  });

  it("both jobs build before unit tests and package before the freshness gate", () => {
    const text = workflow();
    for (const id of ["release-linux", "release-windows"]) {
      const j = job(text, id);
      assert.ok(stepOrder(j, "npm ci") < stepOrder(j, "npm run typecheck"));
      assert.ok(stepOrder(j, "npm run build:vscode") < stepOrder(j, "npm run test:unit:all"));
      assert.ok(stepOrder(j, "npm run package") < stepOrder(j, "ACP_VERIFY_PACKAGE"), `${id}: package before freshness`);
    }
  });

  it("Linux job runs the audited Chromium browser specs and installer suite", () => {
    const j = job(workflow(), "release-linux");
    assert.ok(j.includes("npx playwright install chromium"));
    assert.match(j, /npm run test:vscode(?:\s|$)/);
    assert.ok(!j.includes("npm run test:vscode-webview"), "obsolete test:vscode-webview script must not return");
    assert.match(j, /--grep\s+"?[^"\n]*installer/);
    assert.ok(stepOrder(j, "npx playwright install chromium") < stepOrder(j, "npm run test:webapp"));
    assert.ok(stepOrder(j, "npm run build:webapp") < stepOrder(j, "npm run test:webapp"));
  });

  it("the Linux Bun job runs only the server and terminal client unit tests under Bun", () => {
    const j = job(workflow(), "release-linux-bun");
    assert.match(j, /oven-sh\/setup-bun@v2/);
    assert.match(j, /bun-version:\s*["']?1\.5/);
    assert.ok(stepOrder(j, "npm ci") < stepOrder(j, "bun --bun run test:unit:bun"));
    assert.ok(!j.includes("test:webapp"), "the web app browser specs run on Node");
  });

  it("Windows job assigns ACP_VERIFY_PACKAGE natively, never POSIX-style", () => {
    const j = job(workflow(), "release-windows");
    assert.match(j, /\$env:ACP_VERIFY_PACKAGE\s*=\s*['"]1['"]/);
    assert.ok(!j.includes("ACP_VERIFY_PACKAGE=1 "), "POSIX env assignment must not appear in the Windows job");
    assert.match(j, /shell:\s*powershell/, "env assignment must run in PowerShell");
  });

  it("Windows job runs the full unit suite so native ownership assertions cannot be skipped", () => {
    const j = job(workflow(), "release-windows");
    const verify = j.slice(j.indexOf("ACP_VERIFY_PACKAGE"));
    const unitRun = verify.slice(verify.indexOf("npm run test:unit:all"));
    assert.ok(!/--grep/.test(unitRun), "Windows unit run must not grep-exclude native suites");
  });
});
