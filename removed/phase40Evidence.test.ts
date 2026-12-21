// 40-16-02 (T-40-35): the final evidence runner must fail closed. These tests
// drive the real runner through an injected command/fixture report — no
// feature-suite execution happens here — and pin every false-green path:
// subprocess failure, zero executed cases, a skipped package suite, a missing
// browser report and a revision change. The reporter contract is tested
// directly, including the absence of a forced Mocha exit.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";

const ROOT = process.cwd();
const RUNNER = join(ROOT, "scripts/verify-phase40.mjs");
const REPORTER = join(ROOT, "test/support/phase40Reporter.cjs");

type Fixture = Record<string, unknown>;

type RunnerResult = { status: number; evidence: Record<string, unknown>; stdout: string };

function runFixture(fixture: Fixture): RunnerResult {
  const dir = mkdtempSync(join(tmpdir(), "phase40-evidence-"));
  const fixturePath = join(dir, "fixture.json");
  const evidencePath = join(dir, "evidence.json");
  writeFileSync(fixturePath, JSON.stringify(fixture));
  let status = 0;
  let stdout = "";
  try {
    stdout = execFileSync(process.execPath, [RUNNER, "--fixture", fixturePath, "--evidence", evidencePath], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    const e = error as { status?: number; stdout?: string };
    status = e.status ?? 1;
    stdout = e.stdout ?? "";
  }
  return { status, evidence: JSON.parse(readFileSync(evidencePath, "utf8")), stdout };
}

const greenFixture = (): Fixture => ({
  commands: [
    { name: "typecheck", exit: 0, output: "ok" },
    { name: "unit", exit: 0, output: "ok" },
    { name: "build", exit: 0, output: "ok" },
    { name: "build:web", exit: 0, output: "ok" },
    { name: "browser", exit: 0, output: "ok" },
    { name: "package", exit: 0, output: "ok" },
    { name: "package-units", exit: 0, output: "ok" },
  ],
  units: { total: 3600, passed: 3600, failed: 0, pending: 26, packageAssertions: 0 },
  package: { total: 6, passed: 6, failed: 0, pending: 0, packageAssertions: 6 },
  browser: { stats: { expected: 2, unexpected: 0, skipped: 0 } },
  revisionBefore: "1111111",
  revisionAfter: "1111111",
});

describe("phase40 evidence runner (40-16-02)", () => {
  it("records counts, version identity and all nine gates on a genuinely green run", () => {
    const result = runFixture(greenFixture());
    assert.equal(result.status, 0, result.stdout);
    assert.equal(result.evidence.ok, true);
    assert.equal(result.evidence.revision, "1111111");
    const gates = result.evidence.gates as Record<string, { planned: string[]; executed: string[]; unperformed: string[] }>;
    assert.deepEqual(Object.keys(gates).sort(), [
      "G-BROWSER", "G-CLOSEOUT", "G-LOCAL", "G-NORMATIVE", "G-OWNERSHIP", "G-PARITY", "G-SHARED", "G-VSIX", "G-WORKFLOW",
    ]);
    for (const gate of Object.values(gates)) {
      assert.ok(Array.isArray(gate.planned) && Array.isArray(gate.executed) && Array.isArray(gate.unperformed));
    }
    // Native/platform obligations are never inferred from Linux/Chromium.
    assert.ok(gates["G-VSIX"]!.unperformed.length > 0);
  });

  it("fails closed on a nonzero subprocess status", () => {
    const fixture = greenFixture();
    (fixture.commands as { exit: number }[])[2]!.exit = 1;
    const result = runFixture(fixture);
    assert.equal(result.status, 1);
    assert.equal(result.evidence.ok, false);
    assert.ok((result.evidence.errors as string[]).some((error) => error.includes("build")));
  });

  it("fails closed on zero executed cases", () => {
    const fixture = greenFixture();
    fixture.units = { total: 0, passed: 0, failed: 0, pending: 0, packageAssertions: 0 };
    const result = runFixture(fixture);
    assert.equal(result.status, 1);
    assert.ok((result.evidence.errors as string[]).some((error) => /zero|empty/i.test(error)));
  });

  it("fails closed when the package suite was skipped or asserted nothing", () => {
    const fixture = greenFixture();
    fixture.package = { total: 0, passed: 0, failed: 0, pending: 6, packageAssertions: 0 };
    const result = runFixture(fixture);
    assert.equal(result.status, 1);
    assert.ok((result.evidence.errors as string[]).some((error) => /package/i.test(error)));
  });

  it("fails closed when the browser report is missing", () => {
    const fixture = greenFixture();
    delete fixture.browser;
    const result = runFixture(fixture);
    assert.equal(result.status, 1);
    assert.ok((result.evidence.errors as string[]).some((error) => /browser/i.test(error)));
  });

  it("fails closed when the revision changed during the run", () => {
    const fixture = greenFixture();
    fixture.revisionAfter = "2222222";
    const result = runFixture(fixture);
    assert.equal(result.status, 1);
    assert.ok((result.evidence.errors as string[]).some((error) => /revision/i.test(error)));
  });

  it("reporter counts executed package assertions and never forces a Mocha exit", () => {
    const requireCjs = createRequire(REPORTER);
    const reporter = requireCjs(REPORTER) as {
      evaluate(result: unknown, options: { packageMode: boolean }): { ok: boolean; errors: string[] };
      isPackageAssertion(title: string): boolean;
    };
    assert.equal(reporter.isPackageAssertion("packaged host bundle bytes equal the fresh build"), true);
    assert.equal(reporter.isPackageAssertion("archive exists and contains all four runtime assets"), true);
    assert.equal(reporter.isPackageAssertion("plain unrelated test"), false);
    assert.equal(reporter.evaluate({ total: 0, passed: 0, failed: 0, pending: 0, packageAssertions: 0 }, { packageMode: false }).ok, false);
    const skippedPackage = reporter.evaluate({ total: 12, passed: 12, failed: 0, pending: 4, packageAssertions: 0 }, { packageMode: true });
    assert.equal(skippedPackage.ok, false);
    assert.ok(skippedPackage.errors.some((error) => /package/i.test(error)));
    const green = reporter.evaluate({ total: 12, passed: 12, failed: 0, pending: 0, packageAssertions: 3 }, { packageMode: true });
    assert.equal(green.ok, true, green.errors.join("; "));
    // Natural exit is mandatory: no module may terminate the process.
    assert.ok(!/process\.exit\s*\(/.test(readFileSync(REPORTER, "utf8")), "reporter must not call process.exit");
    assert.ok(!/["']--exit["']|exit:\s*true/.test(readFileSync(RUNNER, "utf8")), "runner must not force a Mocha exit");
  });
});
