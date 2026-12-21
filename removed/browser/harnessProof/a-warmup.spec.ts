// 49.1 (WR-01): first spec file a worker loads. Its only job is to load the
// harness module first, so the second file is genuinely the second file.
import { expect } from "@playwright/test";
import { test } from "../webapp/support/serverHarness";

test("warmup loads the harness in the first spec file", async () => {
  expect(1 + 1).toBe(2);
});
