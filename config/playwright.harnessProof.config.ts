// 49.1 (WR-01): opt-in proof that the per-file harness fixture drains a failed
// spec's server in a second file of the same worker. Runs only through
// scripts/verify-harness-cleanup.mjs; both default configs ignore it.
import { defineSuiteConfig } from "./playwrightBase";

export default defineSuiteConfig("harnessProof", {
  timeout: 60_000,
  workers: 1,
});
