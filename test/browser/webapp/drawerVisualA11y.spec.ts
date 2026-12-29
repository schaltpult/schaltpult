// 45-09 (G-45-2): the drawer applies the UI-SPEC 14/12/15 type scale, renders
// the diagnostic attribution as its own description-foreground label above a
// monospace event line, keeps monospace only on the four line tiers, renders
// report prose as body copy, and never strands keyboard focus on BODY after a
// confirmed Clear lines. Measured against the real server, real WebSocket and
// real Chromium.
import { SMOKE_AGENT_NAME } from "../support/agents.js";
import { expect } from "@playwright/test";
import { openChat } from "./support/openChat";
import { agentServer } from "./support/agentServer";
import { test } from "./support/serverHarness";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";
import { closeShellDrawer, openHeaderDrawer } from "./support/headerMenu";
import { typePrompt } from "./support/composer";


const smokeServer = () => agentServer({
  configPrefix: "acp-drawer-a11y-web-",
  projectPrefix: "acp-drawer-a11y-project-",
  marker: { fileName: "smoke-marker.log", envName: "SMOKE_MARKER" },
  agents: [{ key: "smoke", displayName: SMOKE_AGENT_NAME, args: [SMOKE_AGENT] }],
});

async function openDrawer(page: import("@playwright/test").Page): Promise<void> {
  await openHeaderDrawer(page, "Diagnostics");
  await expect(page.locator("#diagnostics")).toBeVisible();
}

/** Capture is read from host facts on drawer open; re-open to refresh. */
async function reread(page: import("@playwright/test").Page): Promise<void> {
  await closeShellDrawer(page);
  await openDrawer(page);
}

const toggle = (page: import("@playwright/test").Page) => page.locator("[data-role='traffic-toggle']");
const status = (page: import("@playwright/test").Page) => page.locator("[data-role='traffic-status']");

test("confirming Clear lines leaves focus on the traffic toggle and preserves capture state", async ({ page }) => {
  const ctx = await smokeServer();
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await openDrawer(page);
    await toggle(page).click();
    await expect(toggle(page)).toHaveAttribute("aria-pressed", "true");
    await typePrompt(page, "clear focus");
    await expect(page.locator("#app [data-role='row-md']", { hasText: "Smoke stream 2." })).toHaveCount(1);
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
  } finally { await ctx.dispose(); }
});
