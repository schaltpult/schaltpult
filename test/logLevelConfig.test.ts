// The VS Code schaltpult.logLevel live-update handler, driven over a real
// levelled log with an injected clock so filtering and always-write behaviour
// are observed exactly as the channel sees them.

import assert from "node:assert/strict";
import { createLevelledLog, type LogLevel } from "../src/util/log.js";
import { applyLogLevelSetting } from "../src/vscode/logLevelConfig.js";
import { FIXED_STAMP, fixedNow } from "./support/manualClock.js";


function harness(level: LogLevel = "info") {
  const lines: string[] = [];
  const log = createLevelledLog({
    write: (line) => lines.push(line),
    level,
    now: fixedNow,
  });
  return { log, lines };
}

describe("vscode log level config handler", () => {
  it("normalizes missing, valid and invalid values and reports whether the level changed", () => {
    const { log } = harness("debug");

    const valid = applyLogLevelSetting(log, "warn");
    assert.deepStrictEqual(valid, { level: "warn", changed: true });
    assert.strictEqual(log.level(), "warn");

    const unchanged = applyLogLevelSetting(log, "warn");
    assert.deepStrictEqual(unchanged, { level: "warn", changed: false });

    const missing = applyLogLevelSetting(log, undefined);
    assert.strictEqual(missing.level, "info");
    assert.strictEqual(missing.changed, true);
    assert.strictEqual(missing.diagnostic, undefined);

    const invalid = applyLogLevelSetting(log, "DEBUG");
    assert.strictEqual(invalid.level, "info");
    assert.strictEqual(invalid.changed, false);
    assert.match(invalid.diagnostic ?? "", /logLevel must be one of "error", "warn", "info", "debug".*got "DEBUG"/);

    for (const raw of [null, 7, false, "", {}]) {
      const result = applyLogLevelSetting(log, raw);
      assert.strictEqual(result.level, "info");
      assert.strictEqual(result.changed, false);
      assert.ok(typeof result.diagnostic === "string" && result.diagnostic.length > 0, `diagnostic for ${String(raw)}`);
    }
  });

  it("logs a valid change with always and writes no change line or diagnostic when unchanged", () => {
    const { log, lines } = harness("error");
    applyLogLevelSetting(log, "debug");
    assert.deepStrictEqual(lines, [`${FIXED_STAMP} [info] log level set to debug`]);
    assert.strictEqual(log.level(), "debug");

    // Debug is above the "always" line level, so both the change line and the
    // new-level lines appear; the unchanged case adds nothing at all.
    applyLogLevelSetting(log, "debug");
    assert.strictEqual(lines.length, 1);

    applyLogLevelSetting(log, "error");
    assert.deepStrictEqual(lines, [
      `${FIXED_STAMP} [info] log level set to debug`,
      `${FIXED_STAMP} [info] log level set to error`,
    ]);
  });

  it("logs an invalid diagnostic at warn even when the previous level was error", () => {
    const { log, lines } = harness("error");
    const result = applyLogLevelSetting(log, "DEBUG");
    assert.strictEqual(result.level, "info");
    assert.strictEqual(result.changed, true);
    // Invalid normalizes to info; the level is applied before the diagnostic so
    // the warn line is not hidden by the previous error threshold.
    assert.deepStrictEqual(lines, [
      `${FIXED_STAMP} [warn] logLevel must be one of "error", "warn", "info", "debug" — got "DEBUG"; using the default "info"`,
      `${FIXED_STAMP} [info] log level set to info`,
    ]);
  });

  it("an invalid value resolving to the same level writes only the warning diagnostic", () => {
    const { log, lines } = harness("info");
    const result = applyLogLevelSetting(log, "DEBUG");
    assert.strictEqual(result.level, "info");
    assert.strictEqual(result.changed, false);
    assert.deepStrictEqual(lines, [
      `${FIXED_STAMP} [warn] logLevel must be one of "error", "warn", "info", "debug" — got "DEBUG"; using the default "info"`,
    ]);
  });
});
