export type PlaywrightSuiteName = "browser" | "webapp" | "proof" | "harnessProof";
export interface PlaywrightSuiteEntry {
  config: string;
  dir: string;
  suite: PlaywrightSuiteName;
}
export const PLAYWRIGHT_SUITES: readonly PlaywrightSuiteEntry[];
export function suiteEntry(suite: PlaywrightSuiteName): PlaywrightSuiteEntry;
