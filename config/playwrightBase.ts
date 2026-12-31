// Shared skeleton for the Chromium Playwright configs: output dir, list
// reporter, chromium project and non-parallel default; each config names only
// what differs.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { defineConfig, type PlaywrightTestConfig } from "@playwright/test";
import { suiteEntry, type PlaywrightSuiteName } from "./playwrightSuites.mjs";

// Harnesses import src/ directly. Playwright loads a `.css` import as an empty module; the
// style modules need its text. Workers load the config too, so this reaches them.
createRequire(__filename).extensions[".css"] = (module, file) => {
  module.exports = readFileSync(file, "utf8");
};

export type ChromiumConfigOptions = {
  testDir: string;
  testMatch?: string | RegExp;
  testIgnore?: string | string[];
  timeout?: number;
  workers?: number;
  retries?: number;
  viewport?: { width: number; height: number };
};

export function defineChromiumConfig(options: ChromiumConfigOptions): PlaywrightTestConfig {
  const { testDir, testMatch, testIgnore, timeout, workers, retries, viewport } = options;
  return defineConfig({
    testDir,
    outputDir: "../test-results",
    ...(testMatch !== undefined ? { testMatch } : {}),
    ...(testIgnore !== undefined ? { testIgnore } : {}),
    timeout: timeout ?? 30_000,
    fullyParallel: false,
    ...(workers !== undefined ? { workers } : {}),
    ...(retries !== undefined ? { retries } : {}),
    reporter: [["list"]],
    projects: [{ name: "chromium", use: { browserName: "chromium", ...(viewport !== undefined ? { viewport } : {}) } }],
  });
}

/** Fail fast: without a limit of its own a click on something that never comes
 * waits for the whole budget of its test, which is minutes in the long ones. */
const ACTION_TIMEOUT_MS = 15_000;
/** So many failures have one cause; the rest of the suite would only cost time. */
const MAX_FAILURES = 10;

/** A test-suite config: its testDir comes from playwrightSuites.mjs. */
export function defineSuiteConfig(suite: PlaywrightSuiteName, options: Omit<ChromiumConfigOptions, "testDir">): PlaywrightTestConfig {
  return {
    ...defineChromiumConfig({ ...options, testDir: `../${suiteEntry(suite).dir}` }),
    maxFailures: MAX_FAILURES,
    use: { actionTimeout: ACTION_TIMEOUT_MS, navigationTimeout: ACTION_TIMEOUT_MS },
  };
}
