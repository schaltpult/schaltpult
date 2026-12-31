// E2 (F16/F17, D6): two conversations in one project omit the repeated project on the
// rail card, each card carries its durable relative time, and browser agent
// rows keep the executable path in the tooltip. Real server + real Chromium.
import { READY } from "../support/copy.js";
import { SMOKE_AGENT_NAME } from "../support/agents.js";
import { expect, type Page } from "@playwright/test";
import { openChat, openProject, startAgent } from "./support/openChat";
import { test } from "./support/serverHarness";
import { agentServer } from "./support/agentServer";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";
import { typePrompt } from "./support/composer";
import { MEDIUM } from "./support/timeouts";

const agentDefinition = (displayName: string) => ({
  command: process.execPath,
  args: [SMOKE_AGENT],
  displayName,
});

const railServer = () => agentServer({
  configPrefix: "acp-r2-raildata-",
  projectPrefix: "acp-r2-raildata-project-",
  rawAgents: {
    alpha: agentDefinition("Alpha Agent"),
    beta: agentDefinition("Beta Agent"),
    smoke: agentDefinition(SMOKE_AGENT_NAME),
  },
});

type Ctx = Awaited<ReturnType<typeof railServer>>;

const cards = (page: Page) => page.locator("#running-region [data-role='running-card']");
const card = (page: Page, index = 0) => cards(page).nth(index);
const agentRows = (page: Page) => page.locator("#agents-region [data-role='agents-row'][data-kind='agent']");

test("two conversations in one project omit the repeated project label and each card carries its relative activity time", async ({ page }) => {
  test.setTimeout(MEDIUM);
  const ctx: Ctx = await railServer();
  try {
    await openChat(page, ctx.server.url, ctx.project, "alpha");
    await typePrompt(page, "hello alpha");
    await expect(card(page, 0).locator("[data-role='card-state']")).toHaveText(READY, { timeout: 30_000 });

    await startAgent(page, "beta");
    await expect(cards(page)).toHaveCount(2, { timeout: 30_000 });
    await typePrompt(page, "hello beta");

    await expect(card(page, 0).locator("[data-role='card-status'] time.card-time")).toHaveCount(1, { timeout: 30_000 });
    await expect(card(page, 1).locator("[data-role='card-status'] time.card-time")).toHaveCount(1, { timeout: 30_000 });

    await expect(card(page, 0).locator("[data-role='card-agent']")).toHaveText("Alpha Agent");
    await expect(card(page, 1).locator("[data-role='card-agent']")).toHaveText("Beta Agent");
    // The full path stays available for the tooltip.
    await expect(card(page, 0).locator("[data-role='card-agent']")).toHaveAttribute("title", ctx.project);
    expect(await card(page, 0).locator("[data-role='card-agent']").innerText()).not.toContain("/");

    for (const index of [0, 1]) {
      const time = card(page, index).locator("[data-role='card-status'] time.card-time");
      expect(await time.getAttribute("datetime")).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      await expect(time).toHaveText(/^(just now|\d+[mhd] ago)$/);
      await expect(card(page, index).locator("[data-role='card-state'] time")).toHaveCount(0);
    }
  } finally { await ctx.dispose(); }
});

test("browser agent rows hide the description and keep the executable path in the tooltip", async ({ page }) => {
  const ctx: Ctx = await railServer();
  try {
    await openProject(page, ctx.server.url, ctx.project);
    await expect(agentRows(page)).toHaveCount(3);

    for (const row of await agentRows(page).all()) {
      await expect(row.locator(".row-desc")).toBeHidden();
      expect(await row.innerText()).not.toContain(process.execPath);
    }

    for (const name of ["Alpha Agent", "Beta Agent", SMOKE_AGENT_NAME]) {
      const row = agentRows(page).filter({ hasText: name });
      await expect(row).toHaveCount(1);
      expect(await row.locator("[data-role='row-label']").getAttribute("title")).toContain(process.execPath);
    }
  } finally { await ctx.dispose(); }
});

test("Agents precedes Chats in the rail", async ({ page }) => {
  const ctx: Ctx = await railServer();
  try {
    await openProject(page, ctx.server.url, ctx.project);
    await expect(agentRows(page)).toHaveCount(3);

    const order = await page.evaluate(() => {
      const rail = document.querySelector("#shell-rail") as HTMLElement;
      const running = document.querySelector("#running-region") as HTMLElement;
      const agents = document.querySelector("#agents-region") as HTMLElement;
      const children = Array.from(rail.children).map(child => child.id);
      return {
        children,
        agentsFirst: (agents.compareDocumentPosition(running) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
        runningTop: running.getBoundingClientRect().top,
        agentsTop: agents.getBoundingClientRect().top,
      };
    });
    expect(order.agentsFirst, JSON.stringify(order.children)).toBe(true);
    expect(order.agentsTop).toBeLessThan(order.runningTop);
    await expect(page.locator("#rail-split")).toHaveAttribute("aria-label", "Resize agents and chats");
  } finally { await ctx.dispose(); }
});
