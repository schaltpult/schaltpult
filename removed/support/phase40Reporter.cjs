// 40-16-02 (T-40-35): machine results for the phase-40 evidence runner.
// Counts what actually executed. It never trusts an environment variable as
// evidence of an assertion and never forces Mocha to exit — a leaked handle
// stays a visible failure, exactly as the repo test-hang rule requires.

"use strict";

const PACKAGE_ASSERTION = /packag|archive|vsix|fresh build|runtime asset/i;

function isPackageAssertion(title) {
  return PACKAGE_ASSERTION.test(String(title ?? ""));
}

function evaluate(result, options) {
  const errors = [];
  const counts = result ?? { total: 0, passed: 0, failed: 0, pending: 0, packageAssertions: 0 };
  if (!counts.total) errors.push("zero tests executed — a green summary requires executed cases");
  if (counts.failed > 0) errors.push(`${counts.failed} failing test(s)`);
  if (options.packageMode) {
    if (!counts.packageAssertions) errors.push("package suite skipped — zero named package assertions executed");
    if (counts.pending > 0) errors.push(`${counts.pending} pending package assertion(s) — the package suite did not run`);
  }
  return { ok: errors.length === 0, errors };
}

function Phase40Reporter(runner) {
  const tests = [];
  runner.on("test end", (test) => tests.push(test));
  runner.on("end", () => {
    const total = tests.length;
    const passed = tests.filter((test) => test.state === "passed").length;
    const failed = tests.filter((test) => test.state === "failed").length;
    const pending = tests.filter((test) => test.state === "pending").length;
    const packageAssertions = tests.filter(
      (test) => test.state === "passed" && isPackageAssertion(test.title),
    ).length;
    const result = { total, passed, failed, pending, packageAssertions };
    const packageMode = process.env.ACP_VERIFY_PACKAGE === "1";
    const verdict = evaluate(result, { packageMode });
    const payload = {
      ...result,
      ok: verdict.ok,
      errors: verdict.errors,
      packageMode,
      tests: tests.map((test) => ({ title: String(test.title ?? ""), state: test.state ?? "unknown" })),
    };
    if (process.env.PHASE40_RESULT) {
      try {
        require("node:fs").writeFileSync(process.env.PHASE40_RESULT, JSON.stringify(payload, null, 2));
      } catch (error) {
        process.stderr.write(`[phase40] could not write ${process.env.PHASE40_RESULT}: ${error}\n`);
      }
    }
    process.stdout.write(`\n[phase40] ${JSON.stringify({ ...result, ok: verdict.ok })}\n`);
    if (!verdict.ok) process.exitCode = 1;
  });
}

module.exports = Phase40Reporter;
module.exports.evaluate = evaluate;
module.exports.isPackageAssertion = isPackageAssertion;
