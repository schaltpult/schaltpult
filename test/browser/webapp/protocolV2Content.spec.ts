// V5: v2 timeline content end-to-end in real Chromium — replaced messages,
// streamed tool content, keyed/removed plans, structured diffs and the
// background-work indicator. The real v2 fake agent is spawned with
// `protocol: "v2"`; nothing is intercepted.

import { expect, type Page } from "@playwright/test";
import { join } from "node:path";
import { agentServer } from "./support/agentServer";
import { openChat as openChatShared } from "./support/openChat";
import { test } from "./support/serverHarness";
import { composer, send } from "./support/composer";

const V2_AGENT = join(process.cwd(), "test/support/v2Agent.ts");

const v2Server = () => agentServer({
  configPrefix: "acp-v2c-config-",
  projectPrefix: "acp-v2c-project-",
  cleanup: true,
  agents: [{
    key: "v2",
    displayName: "V2 Agent",
    args: ["--no-warnings", V2_AGENT],
    protocol: "v2",
    env: { ACP_V2_AGENT_CHILD: "1" },
  }],
});

const action = (page: Page) => page.locator("[data-role='composer-btn']");

test("a v2 whole-message replacement patches its row in place (V5)", async ({ page }) => {
  test.setTimeout(60_000);
  const ctx = await v2Server();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project, "v2");
    await expect(composer(page)).toBeEnabled();
    await send(page, "please replace the answer");
    await expect(page.locator("#app .row.md", { hasText: "Replaced version." })).toHaveCount(1);
    await expect(page.locator("#app .row.md", { hasText: "Second message." })).toHaveCount(1);
    await expect(page.locator("#app .row.md", { hasText: "First version. Appended." })).toHaveCount(0);
    await expect(action(page)).toHaveText(/Send/, { timeout: 10_000 });
    expect(errors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("a v2 tool appends content chunks into one row (V5)", async ({ page }) => {
  test.setTimeout(60_000);
  const ctx = await v2Server();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project, "v2");
    await send(page, "please toolchunks");
    const row = page.locator("#app .row.tool", { hasText: "Stream tool" }).first();
    await expect(row).toHaveCount(1);
    await row.locator(".tool-toggle").click();
    await expect(row.locator(".content")).toContainText("chunk one chunk two");
    await expect(action(page)).toHaveText(/Send/, { timeout: 10_000 });
    expect(errors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("v2 plans are keyed, replaced, removed and markdown-rendered (V5)", async ({ page }) => {
  test.setTimeout(60_000);
  const ctx = await v2Server();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project, "v2");
    await send(page, "please plans");
    const plans = page.locator("#app .row.plan");
    await expect(plans).toHaveCount(2, { timeout: 10_000 });
    await expect(page.locator("#app .row.plan", { hasText: "First step" })).toHaveCount(1);
    await expect(page.locator("#app .row.plan", { hasText: "Second plan one" })).toHaveCount(0);
    await expect(page.locator("#app .plan-markdown")).toContainText("markdown plan");
    await expect(action(page)).toHaveText(/Send/, { timeout: 10_000 });
    expect(errors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("v2 structured diffs show change lines, hunks and non-text changes (V5)", async ({ page }) => {
  test.setTimeout(60_000);
  const ctx = await v2Server();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project, "v2");
    await send(page, "please diffs");
    const row = page.locator("#app .row.tool", { hasText: "Apply diff" }).first();
    await expect(row).toHaveCount(1);
    await row.locator(".tool-toggle").click();
    await expect(row.locator(".diff-change")).toHaveCount(3);
    await expect(row.locator(".diff-change", { hasText: "Modified" }).first()).toContainText("/w/a.txt");
    await expect(row.locator(".diff-change", { hasText: "Deleted" })).toContainText("/w/old.txt");
    await expect(row.locator(".diff-change", { hasText: "Modified" }).nth(1)).toContainText("(binary)");
    const changed = row.locator(".diff-unified .diff-line");
    await expect(changed.filter({ hasText: '  "debug": false' })).toHaveCount(1);
    await expect(changed.filter({ hasText: '  "debug": true' })).toHaveCount(1);
    await expect(action(page)).toHaveText(/Send/, { timeout: 10_000 });
    expect(errors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("v2 background work is shown next to the state word (V5)", async ({ page }) => {
  test.setTimeout(60_000);
  const ctx = await v2Server();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project, "v2");
    await send(page, "please background work");
    // The standalone chat head hides the banner sub-line, so the visible
    // indicator is the one in the shared status bar.
    await expect(page.locator("#app [data-role='status-background']")).toHaveText("2 background tasks", { timeout: 10_000 });
    await expect(page.locator("#app [data-role='status-background']")).toBeVisible();
    // The repeated idle with an empty list removes the indicator.
    await expect(page.locator("#app [data-role='status-background']")).toHaveCount(0, { timeout: 10_000 });
    await expect(action(page)).toHaveText(/Send/, { timeout: 10_000 });
    expect(errors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});
