// E2 (F16/F17, D6): two conversations in one project omit the repeated project on the
// rail card, each card carries its durable relative time, and browser agent
// rows show a source-scope chip instead of the executable path. Real server +
// real Chromium.
import { expect, type Page } from "@playwright/test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openChat, openProject, startAgent } from "./support/openChat";
import { startServerWith, test } from "./support/serverHarness";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";


const agentDefinition = (displayName: string) => ({
  command: process.execPath,
  args: [SMOKE_AGENT],
  displayName,
});

async function railServer(opts: { projectOverride?: boolean } = {}) {
  const configDir = await mkdtemp(join(tmpdir(), "acp-r2-raildata-"));
  const configPath = join(configDir, "agents.json");
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-r2-raildata-project-")));
  await writeFile(configPath, JSON.stringify({
    alpha: agentDefinition("Alpha Agent"),
    beta: agentDefinition("Beta Agent"),
    smoke: agentDefinition("Smoke Agent"),
  }));
  if (opts.projectOverride !== true) {
    const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
    return { server, project, dispose: () => server.dispose() };
  }
  const stateDir = await mkdtemp(join(tmpdir(), "acp-r2-raildata-state-"));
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
  const server = await startServerWith({
    stateDir,
    env: { SCHALTPULT_CONFIG: configPath, SCHALTPULT_STATE_DIR: stateDir },
  });
  return {
    server,
    project,
    dispose: async () => {
      await server.dispose();
      await rm(stateDir, { recursive: true, force: true }).catch(() => {});
    },
  };
}

type Ctx = Awaited<ReturnType<typeof railServer>>;

const cards = (page: Page) => page.locator("#running-region .card");
const card = (page: Page, index = 0) => cards(page).nth(index);
const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");
const agentRows = (page: Page) => page.locator("#agents-region .agents-row.agents-agent");

async function prompt(page: Page, text: string): Promise<void> {
  await expect(composer(page)).toBeEnabled();
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

test("two conversations in one project omit the repeated project label and each card carries its relative activity time", async ({ page }) => {
  test.setTimeout(120_000);
  const ctx: Ctx = await railServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx.server.url, ctx.project, "alpha");
    await prompt(page, "hello alpha");
    await expect(card(page, 0).locator(".card-state")).toHaveText("Ready", { timeout: 30_000 });

    await startAgent(page, "beta");
    await expect(cards(page)).toHaveCount(2, { timeout: 30_000 });
    await prompt(page, "hello beta");

    await expect(card(page, 0).locator(".card-status time.card-time")).toHaveCount(1, { timeout: 30_000 });
    await expect(card(page, 1).locator(".card-status time.card-time")).toHaveCount(1, { timeout: 30_000 });

    await expect(card(page, 0).locator(".card-agent")).toHaveText("Alpha Agent");
    await expect(card(page, 1).locator(".card-agent")).toHaveText("Beta Agent");
    // The full path stays available for the tooltip.
    await expect(card(page, 0).locator(".card-agent")).toHaveAttribute("title", ctx.project);
    expect(await card(page, 0).locator(".card-agent").innerText()).not.toContain("/");

    for (const index of [0, 1]) {
      const time = card(page, index).locator(".card-status time.card-time");
      expect(await time.getAttribute("datetime")).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      await expect(time).toHaveText(/^(just now|\d+[mhd] ago)$/);
      await expect(card(page, index).locator(".card-state time")).toHaveCount(0);
    }
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("browser agent rows hide the Global badge, show no scope chip without a project override, and keep the path in the tooltip", async ({ page }) => {
  const ctx: Ctx = await railServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openProject(page, ctx.server.url, ctx.project);
    await expect(agentRows(page)).toHaveCount(3);

    for (const row of await agentRows(page).all()) {
      await expect(row.locator(".row-desc")).toBeHidden();
      expect(await row.innerText()).not.toContain(process.execPath);
    }

    for (const name of ["Alpha Agent", "Beta Agent", "Smoke Agent"]) {
      const row = agentRows(page).filter({ hasText: name });
      await expect(row).toHaveCount(1);
      await expect(row.locator(".row-scope")).toHaveCount(0);
      expect(await row.locator(".row-label").getAttribute("title")).toContain(process.execPath);
    }
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("Running agents precedes Agents in the rail and a project-scoped row keeps its badge", async ({ page }) => {
  const ctx: Ctx = await railServer({ projectOverride: true });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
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
        runningFirst: (running.compareDocumentPosition(agents) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
        runningTop: running.getBoundingClientRect().top,
        agentsTop: agents.getBoundingClientRect().top,
      };
    });
    expect(order.runningFirst, JSON.stringify(order.children)).toBe(true);
    expect(order.runningTop).toBeLessThan(order.agentsTop);
    await expect(page.locator("#rail-split")).toHaveAttribute("aria-label", "Resize running agents and agents");

    const alpha = agentRows(page).filter({ hasText: "Alpha Agent" });
    await expect(alpha.locator(".row-scope")).toHaveText("This project");
    const beta = agentRows(page).filter({ hasText: "Beta Agent" });
    await expect(beta.locator(".row-scope")).toHaveCount(0);
    const smoke = agentRows(page).filter({ hasText: "Smoke Agent" });
    await expect(smoke.locator(".row-scope")).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});
