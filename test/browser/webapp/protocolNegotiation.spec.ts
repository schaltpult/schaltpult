// V8: `auto` negotiation in real Chromium through the built standalone
// server and a real v1-only agent child. The fallback is visible, the chat
// works on v1, and the diagnostics drawer carries the negotiated version.

import { expect } from "@playwright/test";
import { join } from "node:path";
import { launchAgent, openChat, openProject } from "./support/openChat";
import { test } from "./support/serverHarness";
import { agentServer } from "./support/agentServer";
import { clickHeaderMenu } from "./support/headerMenu";
import { composer } from "./support/composer";
import { STANDARD } from "./support/timeouts";

// File-level Playwright timeout budget; per-test outliers keep a named override.
test.describe.configure({ timeout: STANDARD });

const V1_ONLY_AGENT = join(process.cwd(), "test/support/v1OnlyAgent.ts");

const legacyServer = () => agentServer({
  configPrefix: "acp-negotiate-config-",
  projectPrefix: "acp-negotiate-project-",
  agents: [
    { key: "legacy", displayName: "Legacy Agent", args: ["--no-warnings", V1_ONLY_AGENT], protocol: "auto" },
    { key: "legacy-v2", displayName: "Legacy Agent V2", args: ["--no-warnings", V1_ONLY_AGENT], protocol: "v2" },
  ],
});


test("auto falls back to v1, shows the reconnect notice and completes a turn (V8)", async ({ page }) => {
  const ctx = await legacyServer();
  try {
    await openChat(page, ctx.server.url, ctx.project, "legacy");
    await expect(composer(page)).toBeEnabled();
    await expect(
      page.locator("#app [data-role='timeline'] [data-role='row-notice']")
        .filter({ hasText: "Agent speaks ACP v1; reconnected with v1" }),
    ).toHaveCount(1);

    await composer(page).fill("Reply with exactly OK");
    await composer(page).press("Enter");
    await expect(page.locator("#app [data-role='row-user']", { hasText: "Reply with exactly OK" })).toHaveCount(1);
    await expect(page.locator("#app [data-role='row-md']", { hasText: "OK" })).toHaveCount(1, { timeout: 15_000 });

    // The diagnostics drawer shows the negotiated version and the fallback.
    await clickHeaderMenu(page, "Diagnostics");
    await expect(page.locator("#diagnostics")).toBeVisible();
    await expect(page.locator("#diagnostics")).toContainText("ACP v1 (fell back from v2)");
    const handshakeEntries = page.locator("#diagnostics [data-role='diagnostic-entry'][data-kind='handshake']");
    await expect(handshakeEntries).toHaveCount(2);
    const fallback = handshakeEntries.filter({ hasText: "version-fallback" });
    await expect(fallback).toHaveCount(1);
    await expect(fallback).toHaveAttribute("data-filter", "lifecycle");
    await expect(fallback.locator("[data-role='diagnostic-level']")).toHaveText("Handshake");
    await expect(fallback.locator("[data-role='diagnostic-level'][data-tone]")).toHaveCount(0);
    const initialized = handshakeEntries.filter({ hasText: "initialized — ACP v1" });
    await expect(initialized).toHaveCount(1);
    await expect(initialized).toHaveAttribute("data-filter", "lifecycle");
    await expect(initialized.locator("[data-role='diagnostic-level'][data-tone]")).toHaveCount(0);
    const lifecycleInitialized = page.locator("#diagnostics [data-role='diagnostic-entry'][data-kind='lifecycle']")
      .filter({ hasText: "initialized" });
    await expect(lifecycleInitialized).toHaveCount(1);
    await expect(lifecycleInitialized).toHaveAttribute("data-filter", "lifecycle");
    await page.locator("[data-role='diagnostics-filter'][data-filter='errors']").click();
    await expect(fallback).toBeHidden();
    await expect(initialized).toBeHidden();
    // The configuration report states the fallback wording explicitly.
    await expect(async () => {
      await page.locator("[data-role='report-read']").click();
      await expect(page.locator("[data-role='report-agent-info-row']")).toHaveCount(1);
    }).toPass({ timeout: 15_000 });
    await expect(page.locator("[data-role='report-agent-info-row']")).toHaveText(
      "legacy — v1-only-agent 1 — ACP v1 (fell back from v2)",
    );
  } finally {
    await ctx.dispose();
  }
});

test("explicit v2 against a v1-only agent fails and records initialize-failed under Errors (V8)", async ({ page }) => {
  const ctx = await legacyServer();
  try {
    await page.goto(ctx.server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await openProject(page, page.url(), ctx.project);
    await expect(page.locator("#project-message")).toHaveAttribute("data-result", "selected");
    await launchAgent(page, "legacy-v2");
    await page.locator("#app .consent .btn-primary").click();

    // The drawer is a snapshot: reopen it until the failed initialize lands.
    const handshake = page.locator("#diagnostics [data-role='diagnostic-entry'][data-kind='handshake']");
    await expect(async () => {
      if (await page.locator("#diagnostics").isVisible()) {
        await page.locator("#shell-drawer-close").click();
        await expect(page.locator("#diagnostics")).toBeHidden();
      }
      await clickHeaderMenu(page, "Diagnostics");
      await expect(page.locator("#diagnostics")).toBeVisible();
      await expect(handshake).toHaveCount(1);
    }).toPass({ timeout: 20_000 });
    await expect(handshake.locator("[data-role='diagnostic-line']")).toContainText("initialize-failed");
    await expect(handshake).toHaveAttribute("data-filter", "errors");
    const chip = handshake.locator("[data-role='diagnostic-level']");
    await expect(chip).toHaveText("Handshake");
    await expect(chip).toHaveAttribute("data-tone", "bad");
    await page.locator("[data-role='diagnostics-filter'][data-filter='errors']").click();
    await expect(handshake).toBeVisible();
    await expect(
      page.locator("#diagnostics [data-role='diagnostic-entry'][data-kind='handshake']")
        .filter({ hasText: "version-fallback" }),
    ).toHaveCount(0);
  } finally {
    await ctx.dispose();
  }
});
