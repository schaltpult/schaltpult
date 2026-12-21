// R2-2 (F1/D1): the chat banner's state word rides the same live root
// projection as the rail card. The host passes `headerOf(chatId).stateWord`
// on every turn frame, so a completed turn (and a pending permission) refreshes
// both surfaces from one source.
import { expect } from "@playwright/test";
import { join } from "node:path";
import { agentServer } from "./support/agentServer";
import { openChat } from "./support/openChat";
import { test } from "./support/serverHarness";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";


const smokeServer = () => agentServer({
  configPrefix: "acp-banner-state-",
  projectPrefix: "acp-banner-project-",
  cleanup: false,
  agents: [{ key: "smoke", displayName: "Smoke Agent", args: [SMOKE_AGENT] }],
});

const composer = (page: import("@playwright/test").Page) => page.locator("textarea[data-role='composer-input']");
const railState = (page: import("@playwright/test").Page) => page.locator("#running-region .card .card-state");
const bannerState = (page: import("@playwright/test").Page) => page.locator("[data-role='banner-state']");

test("the banner state follows the rail card after the first turn completes", async ({ page }) => {
  const ctx = await smokeServer();
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await expect(composer(page)).toBeEnabled();
    await composer(page).fill("hello");
    await composer(page).press("Enter");
    await expect(railState(page)).toHaveText("Ready", { timeout: 30_000 });
    await expect(bannerState(page)).toHaveText("Ready");
  } finally { await ctx.dispose(); }
});

test("the banner state follows the rail card while a permission is pending", async ({ page }) => {
  const ctx = await smokeServer();
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await expect(composer(page)).toBeEnabled();
    await composer(page).fill("please permission");
    await composer(page).press("Enter");
    const card = page.locator("#app .permission-card").filter({ hasText: "Smoke permission" }).first();
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(railState(page)).toHaveText("Needs input");
    await expect(bannerState(page)).toHaveText("Needs input");
    await card.getByRole("button", { name: "Allow", exact: true }).click();
    await expect(railState(page)).toHaveText("Ready", { timeout: 30_000 });
    await expect(bannerState(page)).toHaveText("Ready");
  } finally { await ctx.dispose(); }
});
