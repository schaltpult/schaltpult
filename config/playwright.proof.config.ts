// 48-02 (TAB-03): the native Chromium Duplicate-versus-refresh proof. A
// recordable evidence run, never part of the default renderer or webapp
// suites (playwright.config.ts ignores test/browser/proof). Real server, real
// shipped app, real Chrome for Testing with a runtime-generated extension.
import { defineSuiteConfig } from "./playwrightBase";

export default defineSuiteConfig("proof", {
  timeout: 120_000,
  workers: 1,
});
