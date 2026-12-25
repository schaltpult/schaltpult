// V4: ACP v2 end-to-end in real Chromium through the built standalone server
// and the real v2 fake agent (test/support/v2Agent.ts, spawned with
// `protocol: "v2"`). Send/stream, permission allow, Stop, and a reopen of an
// agent-listed session; no route, socket or agent behaviour is intercepted.

import { expect, type Page } from "@playwright/test";
import { join } from "node:path";
import { agentServer } from "./support/agentServer";
import { openChat as openChatShared } from "./support/openChat";
import { agentRowNamed, closeDrawer, sessionRows } from "./support/historyServer";
import { test } from "./support/serverHarness";
import { composer, send } from "./support/composer";
import { clickHeaderMenu } from "./support/headerMenu";

const V2_AGENT = join(process.cwd(), "test/support/v2Agent.ts");

const v2Server = () => agentServer({
  configPrefix: "acp-v2-config-",
  projectPrefix: "acp-v2-project-",
  cleanup: true,
  agents: [{
    key: "v2",
    displayName: "V2 Agent",
    // Node's typeless-package warning would surface as an agent stderr row.
    args: ["--no-warnings", V2_AGENT],
    protocol: "v2",
    env: { ACP_V2_AGENT_CHILD: "1" },
  }],
});

const action = (page: Page) => page.locator("[data-role='composer-btn']");

test("a v2 definition streams a turn and advertises config options (V4)", async ({ page }) => {
  test.setTimeout(60_000);
  const ctx = await v2Server();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project, "v2");
    await expect(composer(page)).toBeEnabled();
    // No options before the session response.
    await expect(page.locator("#app [data-role='options-opener']")).toHaveCount(0);
    await send(page, "hello v2");
    await expect(page.locator("#app .row.md", { hasText: "Answer to: hello v2" })).toHaveCount(1);
    // The session/new response's v2 config options reached the shared picker.
    await expect(page.locator("#app [data-role='options-opener']")).toHaveCount(1);
    await page.locator("#app [data-role='options-opener']").click();
    await expect(page.locator("[data-role='options-panel']")).toContainText("Session Mode");
    await page.keyboard.press("Escape");
    // The turn settles from idle, not from the prompt response.
    await expect(action(page)).toHaveText(/Send/, { timeout: 10_000 });
    // The configuration report names the negotiated protocol for v2 too.
    await clickHeaderMenu(page, "Diagnostics");
    await expect(page.locator("#diagnostics")).toBeVisible();
    await expect(async () => {
      await page.locator("[data-role='report-read']").click();
      await expect(page.locator("[data-role='report-agent-info-row']")).toHaveCount(1);
    }).toPass({ timeout: 15_000 });
    await expect(page.locator("[data-role='report-agent-info-row']")).toHaveText("v2 — v2-agent 1 — ACP v2");
    expect(errors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("an on/off option is a checkbox beside the message box and in the option panel", async ({ page }) => {
  test.setTimeout(60_000);
  const ctx = await v2Server();
  try {
    await openChatShared(page, ctx.server.url, ctx.project, "v2");
    await send(page, "hello v2");
    const bar = page.locator("#app [data-role='status-bar']").getByRole("checkbox", { name: "Verbose" });
    await expect(bar).not.toBeChecked();
    await page.locator("#app [data-role='status-bar'] .option-toggle-text").click();
    await expect(bar).toBeChecked();
    await page.locator("#app [data-role='options-opener']").click();
    const row = page.locator("[data-role='options-panel'] .picker[data-config-id='verbose']");
    await expect(row.locator(".pending-label")).toHaveText("");
    await expect(row).toContainText("On");
    await row.getByRole("checkbox").click();
    await expect(row).toContainText("Off");
    await expect(row.locator(".pending-label")).toHaveText("");
    await page.keyboard.press("Escape");
    await page.reload();
    await expect(bar).not.toBeChecked();
  } finally { await ctx.dispose(); }
});

test("a v2 permission subject renders a real card and allow resumes the turn (V4)", async ({ page }) => {
  test.setTimeout(60_000);
  const ctx = await v2Server();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project, "v2");
    await send(page, "please permission");
    const card = page.locator("#app .permission-card").filter({ hasText: "Smoke permission" }).first();
    await expect(card).toBeVisible();
    // The subject's tool_call reached the timeline as a tool row.
    await expect(page.locator("#app .row.tool", { hasText: "Permission tool" })).toHaveCount(1);
    await expect(card.getByRole("button", { name: "Allow", exact: true })).toBeVisible();
    await card.getByRole("button", { name: "Allow", exact: true }).click();
    await expect(page.locator("#app .row.md", { hasText: "Permission granted. Done." })).toHaveCount(1);
    await expect(card.getByRole("button", { name: /Allow/ })).toBeDisabled();
    await expect(action(page)).toHaveText(/Send/, { timeout: 10_000 });
    expect(errors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("Stop on a v2 turn sends one cancel and settles on idle cancelled (V4)", async ({ page }) => {
  test.setTimeout(60_000);
  const ctx = await v2Server();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project, "v2");
    await send(page, "please stop");
    await expect(page.locator("#app .row.md", { hasText: "Working until stopped..." })).toHaveCount(1);
    await expect(action(page)).toHaveText(/Stop/);
    await action(page).click();
    await expect(page.locator("#app .row.md", { hasText: " stopped." })).toHaveCount(1);
    await expect(page.locator("#app .notice", { hasText: "turn cancelled" })).toHaveCount(1);
    await expect(action(page)).toHaveText(/Send/, { timeout: 10_000 });
    await expect(page.locator("#app .notice", { hasText: "turn cancelled" })).toHaveCount(1);
    expect(errors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("an agent-listed v2 session reopens through session/resume with replay (V4)", async ({ page }) => {
  test.setTimeout(60_000);
  const ctx = await v2Server();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project, "v2");
    await expect(page.locator("#stop-chat")).toBeVisible();
    await closeDrawer(page);
    await agentRowNamed(page, "V2 Agent").click();
    const row = sessionRows(page).filter({ has: page.locator(".row-label", { hasText: "V2 Earlier" }) });
    await expect(row).toHaveCount(1);
    await expect(row).not.toHaveAttribute("aria-disabled", "true");
    // v2 replay is session/resume + replayFrom, so the row offers the full
    // transcript (no "Earlier messages unavailable").
    await expect(row.locator(".row-desc")).not.toContainText("Earlier messages unavailable");
    await row.click();
    await expect(page.locator("[data-role='load-overlay']")).toBeHidden({ timeout: 30_000 });
    await expect(page.locator("#stop-chat")).toBeVisible();
    await expect(page.locator("#app .row.user", { hasText: "Earlier question" })).toHaveCount(1);
    await expect(page.locator("#app .row.md", { hasText: "Replayed answer" })).toHaveCount(1);
    await expect(page.locator("#app .notice", { hasText: "Earlier messages unavailable" })).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});
