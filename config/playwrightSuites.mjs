//@ts-check
// The Playwright test-suite configs' metadata: each config file derives its
// testDir from here, and scripts/test-tiers.mjs enumerates the same suites.
export const PLAYWRIGHT_SUITES = [
  { config: "config/playwright.config.ts", dir: "test/browser", suite: "browser" },
  { config: "config/playwright.webapp.config.ts", dir: "test/browser/webapp", suite: "webapp" },
  { config: "config/playwright.proof.config.ts", dir: "test/browser/proof", suite: "proof" },
  { config: "config/playwright.harnessProof.config.ts", dir: "test/browser/harnessProof", suite: "harnessProof" },
];

/** @param {string} suite */
export function suiteEntry(suite) {
  const entry = PLAYWRIGHT_SUITES.find((candidate) => candidate.suite === suite);
  if (entry === undefined) throw new Error(`unknown Playwright suite: ${suite}`);
  return entry;
}
