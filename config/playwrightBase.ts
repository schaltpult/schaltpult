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

/** A test-suite config: its testDir comes from playwrightSuites.mjs. */
export function defineSuiteConfig(suite: PlaywrightSuiteName, options: Omit<ChromiumConfigOptions, "testDir">): PlaywrightTestConfig {
  return defineChromiumConfig({ ...options, testDir: `../${suiteEntry(suite).dir}` });
}
