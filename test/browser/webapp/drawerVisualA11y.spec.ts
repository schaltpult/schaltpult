// 45-09 (G-45-2): the drawer applies the UI-SPEC 14/12/15 type scale, renders
// the diagnostic attribution as its own description-foreground label above a
// monospace event line, keeps monospace only on the four line tiers, renders
// report prose as body copy, and never strands keyboard focus on BODY after a
// confirmed Clear lines. Measured against the real server, real WebSocket and
// real Chromium.
import { expect } from "@playwright/test";
import { openChat as openChatShared } from "./support/openChat";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServerWith, test } from "./support/serverHarness";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";
import { clickHeaderMenu } from "./support/headerMenu";


async function smokeServer() {
  const configDir = await mkdtemp(join(tmpdir(), "acp-drawer-a11y-web-"));
  const configPath = join(configDir, "agents.json");
  const markerPath = join(configDir, "smoke-marker.log");
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-drawer-a11y-project-")));
  await writeFile(configPath, JSON.stringify({
    smoke: {
      command: process.execPath,
      args: [SMOKE_AGENT],
      displayName: "Smoke Agent",
      env: { SMOKE_MARKER: markerPath },
    },
  }));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  return {
    server,
    project,
    dispose: async () => {
      await server.dispose();
      await rm(configDir, { recursive: true, force: true });
      await rm(project, { recursive: true, force: true });
    },
  };
}

async function openChat(page: import("@playwright/test").Page, ctx: { server: { url: string }; project: string }): Promise<void> {
  await openChatShared(page, ctx.server.url, ctx.project);
}

async function openDrawer(page: import("@playwright/test").Page): Promise<void> {
  if (await page.locator("#diagnostics").isVisible()) {
    await page.locator("#shell-drawer-close").click();
    await expect(page.locator("#diagnostics")).toBeHidden();
  }
  await clickHeaderMenu(page, "Diagnostics");
  await expect(page.locator("#diagnostics")).toBeVisible();
}

/** Capture is read from host facts on drawer open; re-open to refresh. */
async function reread(page: import("@playwright/test").Page): Promise<void> {
  await page.locator("#shell-drawer-close").click();
  await expect(page.locator("#diagnostics")).toBeHidden();
  await openDrawer(page);
}

const send = async (page: import("@playwright/test").Page, text: string) => {
  const composer = page.locator("textarea[data-role='composer-input']");
  await composer.fill(text);
  await composer.press("Enter");
};

const toggle = (page: import("@playwright/test").Page) => page.locator("[data-role='traffic-toggle']");
const status = (page: import("@playwright/test").Page) => page.locator("[data-role='traffic-status']");

test("confirming Clear lines leaves focus on the traffic toggle and preserves capture state", async ({ page }) => {
  const ctx = await smokeServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx);
    await openDrawer(page);
    await toggle(page).click();
    await expect(toggle(page)).toHaveAttribute("aria-pressed", "true");
    await send(page, "clear focus");
    await expect(page.locator("#app .row.md", { hasText: "Smoke stream 2." })).toHaveCount(1);
    await reread(page);
    await expect(page.locator("#diagnostics [data-role='traffic-entry']").first()).toBeVisible();

    await toggle(page).click();
    await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
    await expect(status(page)).toHaveAttribute("data-result", "off-retained");
    const preClearState = await toggle(page).getAttribute("aria-pressed");
    expect(preClearState).toBe("false");

    await page.locator("[data-role='traffic-clear']").click();
    await expect(page.locator("[data-role='traffic-confirm']")).toBeVisible();
    await page.locator("[data-role='traffic-clear-confirm']").click();

    await expect(page.locator("#diagnostics [data-role='traffic-entry']")).toHaveCount(0);
    await expect(toggle(page)).toHaveAttribute("aria-pressed", preClearState!);
    const focused = await page.evaluate(() => {
      const active = document.activeElement;
      return {
        isToggle: active !== null && (active as HTMLElement).dataset.role === "traffic-toggle",
        isBody: active === document.body,
      };
    });
    expect(focused.isToggle).toBe(true);
    expect(focused.isBody).toBe(false);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});
