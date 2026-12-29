// V5: v2 timeline content end-to-end in real Chromium — replaced messages,
// streamed tool content, keyed/removed plans, structured diffs and the
// background-work indicator. The real v2 fake agent is spawned with
// `protocol: "v2"`; nothing is intercepted.

import { expect } from "@playwright/test";
import { openChat as openChatShared } from "./support/openChat";
import { test } from "./support/serverHarness";
import { composerButton, composer, send } from "./support/composer";
import { v2Server as sharedV2Server } from "./support/v2AgentServer";
import { SHORT } from "./support/timeouts";

// File-level Playwright timeout budget; per-test outliers keep a named override.
test.describe.configure({ timeout: SHORT });

const v2Server = () => sharedV2Server({ configPrefix: "acp-v2c-config-", projectPrefix: "acp-v2c-project-" });

test("a v2 whole-message replacement patches its row in place (V5)", async ({ page }) => {
  const ctx = await v2Server();
  try {
    await openChatShared(page, ctx.server.url, ctx.project, "v2");
    await expect(composer(page)).toBeEnabled();
    await send(page, "please replace the answer");
    await expect(page.locator("#app [data-role='row-md']", { hasText: "Replaced version." })).toHaveCount(1);
    await expect(page.locator("#app [data-role='row-md']", { hasText: "Second message." })).toHaveCount(1);
    await expect(page.locator("#app [data-role='row-md']", { hasText: "First version. Appended." })).toHaveCount(0);
    await expect(composerButton(page)).toHaveText(/Send/, { timeout: 10_000 });
  } finally {
    await ctx.dispose();
  }
});

test("a v2 tool appends content chunks into one row (V5)", async ({ page }) => {
  const ctx = await v2Server();
  try {
    await openChatShared(page, ctx.server.url, ctx.project, "v2");
    await send(page, "please toolchunks");
    const row = page.locator("#app [data-role='row-tool']", { hasText: "Stream tool" }).first();
    await expect(row).toHaveCount(1);
    await row.locator("[data-role='tool-toggle']").click();
    await expect(row.locator(".content")).toContainText("chunk one chunk two");
    await expect(composerButton(page)).toHaveText(/Send/, { timeout: 10_000 });
  } finally {
    await ctx.dispose();
  }
});

test("v2 plans are keyed, replaced, removed and markdown-rendered (V5)", async ({ page }) => {
  const ctx = await v2Server();
  try {
    await openChatShared(page, ctx.server.url, ctx.project, "v2");
    await send(page, "please plans");
    const plans = page.locator("#app .row.plan");
    await expect(plans).toHaveCount(2, { timeout: 10_000 });
    await expect(page.locator("#app .row.plan", { hasText: "First step" })).toHaveCount(1);
    await expect(page.locator("#app .row.plan", { hasText: "Second plan one" })).toHaveCount(0);
    await expect(page.locator("#app .plan-markdown")).toContainText("markdown plan");
    await expect(composerButton(page)).toHaveText(/Send/, { timeout: 10_000 });
  } finally {
    await ctx.dispose();
  }
});

test("v2 structured diffs show change lines, hunks and non-text changes (V5)", async ({ page }) => {
  const ctx = await v2Server();
  try {
    await openChatShared(page, ctx.server.url, ctx.project, "v2");
    await send(page, "please diffs");
    const row = page.locator("#app [data-role='row-tool']", { hasText: "Apply diff" }).first();
    await expect(row).toHaveCount(1);
    await row.locator("[data-role='tool-toggle']").click();
    await expect(row.locator(".diff-change")).toHaveCount(3);
    await expect(row.locator(".diff-change", { hasText: "Modified" }).first()).toContainText("/w/a.txt");
    await expect(row.locator(".diff-change", { hasText: "Deleted" })).toContainText("/w/old.txt");
    await expect(row.locator(".diff-change", { hasText: "Modified" }).nth(1)).toContainText("(binary)");
    const changed = row.locator(".diff-unified .diff-line");
    await expect(changed.filter({ hasText: '  "debug": false' })).toHaveCount(1);
    await expect(changed.filter({ hasText: '  "debug": true' })).toHaveCount(1);
    await expect(composerButton(page)).toHaveText(/Send/, { timeout: 10_000 });
  } finally {
    await ctx.dispose();
  }
});
