import assert from "node:assert/strict";
import {
  LOG_LEVELS,
  createLevelledLog,
  normalizeLogLevel,
  oneLine,
  prefixLog,
  type LogLevel,
} from "../src/util/log.js";
import { FIXED_STAMP, fixedNow } from "./support/manualClock.js";

function make(level: LogLevel) {
  const lines: string[] = [];
  const log = createLevelledLog({ write: (line) => lines.push(line), level, now: fixedNow });
  return { log, lines };
}

describe("levelled log", () => {
  it("writes exactly the levels at or above the current threshold", () => {
    const expected: Record<LogLevel, LogLevel[]> = {
      error: ["error"],
      warn: ["error", "warn"],
      info: ["error", "warn", "info"],
      debug: ["error", "warn", "info", "debug"],
    };
    for (const current of LOG_LEVELS) {
      const { log, lines } = make(current);
      for (const level of LOG_LEVELS) log[level](`${level} line`);
      assert.deepStrictEqual(
        lines,
        expected[current].map((level) => `${FIXED_STAMP} [${level}] ${level} line`),
        `current level ${current}`,
      );
    }
  });

  it("always bypasses the filter and is tagged info", () => {
    for (const current of LOG_LEVELS) {
      const { log, lines } = make(current);
      log.always("banner");
      assert.deepStrictEqual(lines, [`${FIXED_STAMP} [info] banner`], `current level ${current}`);
    }
  });

  it("setLevel affects later lines only", () => {
    const { log, lines } = make("error");
    log.info("hidden");
    log.setLevel("debug");
    assert.equal(log.level(), "debug");
    log.debug("shown");
    log.setLevel("error");
    log.info("hidden again");
    assert.deepStrictEqual(lines, [
      `${FIXED_STAMP} [debug] shown`,
    ]);
  });

  it("normalizes missing, valid and invalid values", () => {
    assert.deepStrictEqual(normalizeLogLevel(undefined), { level: "info" });
    for (const level of LOG_LEVELS) {
      assert.deepStrictEqual(normalizeLogLevel(level), { level });
    }
    for (const raw of ["DEBUG", "trace", 3, null, "", false, {}]) {
      const result = normalizeLogLevel(raw);
      assert.equal(result.level, "info");
      assert.ok(typeof result.diagnostic === "string" && result.diagnostic.length > 0, `diagnostic for ${String(raw)}`);
    }
  });

  it("formats with the injected clock and escapes newlines and controls without truncating", () => {
    const { log, lines } = make("debug");
    log.info("one\r\ntwo\nthree\ttab\u001b[31mred");
    const long = "x".repeat(3000);
    log.info(long);
    assert.equal(lines[0], `${FIXED_STAMP} [info] one\\ntwo\\nthree\ttab\uFFFD[31mred`);
    assert.equal(lines[1], `${FIXED_STAMP} [info] ${long}`);
    assert.ok(!lines[0]!.includes("\n") && !lines[0]!.includes("\r"));
  });

  it("oneLine escapes newlines and replaces C0 controls", () => {
    assert.equal(oneLine("a\nb\rc\r\nd\u0000e\u001b"), "a\\nb\\nc\\nd\uFFFDe\uFFFD");
    assert.equal(oneLine("tab\tkept\u007fdel\u000bvt"), "tab\tkept\uFFFDdel\uFFFDvt");
    assert.equal(oneLine("a\r\nb"), "a\\nb");
  });

  it("prefixLog preserves levels", () => {
    const { log, lines } = make("debug");
    const prefixed = prefixLog(log, "chat");
    prefixed.error("bad");
    prefixed.warn("odd");
    prefixed.info("ok");
    prefixed.debug("trace");
    assert.deepStrictEqual(lines, [
      `${FIXED_STAMP} [error] chat: bad`,
      `${FIXED_STAMP} [warn] chat: odd`,
      `${FIXED_STAMP} [info] chat: ok`,
      `${FIXED_STAMP} [debug] chat: trace`,
    ]);
  });
});
