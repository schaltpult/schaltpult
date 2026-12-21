// The VS Code schaltpult.logLevel live-update handler, driven over a real
// levelled log with an injected clock so filtering and always-write behaviour
// are observed exactly as the channel sees them.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createLevelledLog, LOG_LEVELS, type LogLevel } from "../src/util/log.js";
import { applyLogLevelSetting, createLogLevelConfigHandler } from "../src/vscode/logLevelConfig.js";

const STAMP = "2026-12-15T10:00:00.000Z";

function harness(level: LogLevel = "info") {
  const lines: string[] = [];
  const log = createLevelledLog({
    write: (line) => lines.push(line),
    level,
    now: () => new Date(STAMP),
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
    assert.deepStrictEqual(lines, [`${STAMP} [info] log level set to debug`]);
    assert.strictEqual(log.level(), "debug");

    // Debug is above the "always" line level, so both the change line and the
    // new-level lines appear; the unchanged case adds nothing at all.
    applyLogLevelSetting(log, "debug");
    assert.strictEqual(lines.length, 1);

    applyLogLevelSetting(log, "error");
    assert.deepStrictEqual(lines, [
      `${STAMP} [info] log level set to debug`,
      `${STAMP} [info] log level set to error`,
    ]);
  });

  it("writes no change line for a valid value equal to the current level", () => {
    for (const level of LOG_LEVELS) {
      const { log, lines } = harness(level);
      const result = applyLogLevelSetting(log, level);
      assert.deepStrictEqual(result, { level, changed: false });
      assert.deepStrictEqual(lines, [], `no output for unchanged level ${level}`);
    }
  });

  it("logs an invalid diagnostic at warn even when the previous level was error", () => {
    const { log, lines } = harness("error");
    const result = applyLogLevelSetting(log, "DEBUG");
    assert.strictEqual(result.level, "info");
    assert.strictEqual(result.changed, true);
    // Invalid normalizes to info; the level is applied before the diagnostic so
    // the warn line is not hidden by the previous error threshold.
    assert.deepStrictEqual(lines, [
      `${STAMP} [warn] logLevel must be one of "error", "warn", "info", "debug" — got "DEBUG"; using the default "info"`,
      `${STAMP} [info] log level set to info`,
    ]);
  });

  it("an invalid value resolving to the same level writes only the warning diagnostic", () => {
    const { log, lines } = harness("info");
    const result = applyLogLevelSetting(log, "DEBUG");
    assert.strictEqual(result.level, "info");
    assert.strictEqual(result.changed, false);
    assert.deepStrictEqual(lines, [
      `${STAMP} [warn] logLevel must be one of "error", "warn", "info", "debug" — got "DEBUG"; using the default "info"`,
    ]);
  });

  it("createLogLevelConfigHandler returns a live handler bound to the same log", () => {
    const { log, lines } = harness("error");
    const handler = createLogLevelConfigHandler(log);
    assert.deepStrictEqual(handler("debug"), { level: "debug", changed: true });
    assert.deepStrictEqual(handler("debug"), { level: "debug", changed: false });
    assert.deepStrictEqual(lines, [`${STAMP} [info] log level set to debug`]);
    assert.strictEqual(log.level(), "debug");
  });

  it("the settings UI lists logLevel last: every setting has an order and logLevel has the highest", () => {
    // VS Code puts settings without an order after the ordered ones.
    const manifest = JSON.parse(readFileSync("package.json", "utf8")) as {
      contributes: { configuration: { properties: Record<string, { order?: number }> } };
    };
    const settings = Object.entries(manifest.contributes.configuration.properties);
    for (const [key, { order }] of settings) assert.equal(typeof order, "number", `${key} has no order`);
    const sorted = [...settings].sort(([, a], [, b]) => a.order! - b.order!);
    assert.equal(sorted.at(-1)![0], "schaltpult.logLevel");
  });
});
