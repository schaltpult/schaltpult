// E2 (F16/F17, D6): two conversations in one project omit the repeated project on the
// rail card, each card carries its durable relative time, and browser agent
// rows show a source-scope chip instead of the executable path. Real server +
// real Chromium.
import { READY } from "../support/copy.js";
import { SMOKE_AGENT_NAME } from "../support/agents.js";
import { expect, type Page } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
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

const railServer = (opts: { projectOverride?: boolean } = {}) => agentServer({
  configPrefix: "acp-r2-raildata-",
  projectPrefix: "acp-r2-raildata-project-",
  rawAgents: {
    alpha: agentDefinition("Alpha Agent"),
    beta: agentDefinition("Beta Agent"),
    smoke: agentDefinition(SMOKE_AGENT_NAME),
  },
  ...(opts.projectOverride !== true ? {} : {
    prepareState: async (stateDir: string, project: string) => {
      await mkdir(stateDir, { recursive: true });
      await writeFile(join(stateDir, "projects.json"), JSON.stringify({
        version: 1,
        projects: [{
          id: "p1",
          displayName: "demo",
          chosenPath: project,
          canonicalDir: project,
          createdAt: "2026-01-01T00:00:00.000Z",
          lastOpenedAt: "2026-01-01T00:00:00.000Z",
        }],
      }));
      await writeFile(join(stateDir, "configuration.json"), JSON.stringify({
        version: 2,
        records: [{
          projectId: "p1",
          agentDefinitions: { alpha: agentDefinition("Alpha Agent") },
          settings: {},
        }],
      }));
    },
  }),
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

test("browser agent rows hide the Global badge, show no scope chip without a project override, and keep the path in the tooltip", async ({ page }) => {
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
      await expect(row.locator(".row-scope")).toHaveCount(0);
      expect(await row.locator("[data-role='row-label']").getAttribute("title")).toContain(process.execPath);
    }
  } finally { await ctx.dispose(); }
});

test("Agents precedes Running agents in the rail and a project-scoped row keeps its badge", async ({ page }) => {
  const ctx: Ctx = await railServer({ projectOverride: true });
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
    await expect(page.locator("#rail-split")).toHaveAttribute("aria-label", "Resize agents and running agents");

    const alpha = agentRows(page).filter({ hasText: "Alpha Agent" });
    await expect(alpha.locator(".row-scope")).toHaveText("This project");
    const beta = agentRows(page).filter({ hasText: "Beta Agent" });
    await expect(beta.locator(".row-scope")).toHaveCount(0);
    const smoke = agentRows(page).filter({ hasText: SMOKE_AGENT_NAME });
    await expect(smoke.locator(".row-scope")).toHaveCount(0);
  } finally { await ctx.dispose(); }
});
