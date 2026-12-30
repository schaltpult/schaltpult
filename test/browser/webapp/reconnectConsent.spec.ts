// A7b: web app reconnect consent over a changed agent definition. The consent
// card covers the current definition; Accept reconnects the SAME chat (same id,
// transcript retained), Decline restores the chat view with no spawn and no new
// chat. Real server, real chromium, real child agent.
import { expect, type Page } from "@playwright/test";
import { join } from "node:path";
import { openChat } from "./support/openChat";
import { test } from "./support/serverHarness";
import { agentServer } from "./support/agentServer";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";
import { composer, typePrompt } from "./support/composer";
import { rawControlSocket } from "./support/streamGate";
import { MEDIUM } from "./support/timeouts";
import { settleWindow } from "../support/waits.js";

// File-level Playwright timeout budget; per-test outliers keep a named override.
test.describe.configure({ timeout: MEDIUM });


async function reconnectServer() {
  const ctx = await agentServer({
    configPrefix: "acp-reconnect-consent-",
    projectPrefix: "acp-reconnect-consent-project-",
    settings: { inactivityWarningSeconds: 1 },
    marker: { fileName: "smoke-marker.log", envName: "SMOKE_MARKER" },
    env: (configDir) => ({ SMOKE_MARKER: join(configDir, "smoke-marker.log") }),
    agents: [{
      key: "smoke",
      displayName: "Stall Agent",
      args: [SMOKE_AGENT],
      env: { SMOKE_CRASH_ON_PROMPT: "1", SMOKE_RESTORE_SESSION: "resume" },
    }],
  });
  const definition = {
    command: process.execPath,
    args: [SMOKE_AGENT],
    displayName: "Stall Agent",
    env: {
      SMOKE_CRASH_ON_PROMPT: "1",
      SMOKE_RESTORE_SESSION: "resume",
      SMOKE_MARKER: join(ctx.configDir, "smoke-marker.log"),
    },
  };
  return {
    server: ctx.server,
    project: ctx.project,
    definition,
    spawnedCount: (): number => ctx.server.stderr().filter(line => /spawned agent/.test(line)).length,
    restoreCount: async (): Promise<number> => (await ctx.markerLines()).filter(line => line.startsWith("session-resume:smoke-session")).length,
    dispose: ctx.dispose,
  };
}

type Ctx = Awaited<ReturnType<typeof reconnectServer>>;

const timeline = (page: Page) => page.locator("#app [data-role='timeline']");
const crashRow = (page: Page) => page.locator("#app .row.crash");
const cards = (page: Page) => page.locator("#running-region [data-role='running-card']");
const consentCard = (page: Page) => page.locator("#app .consent");
const selectedCard = (page: Page) => page.locator("#app .selected[data-chat-id]");

async function projectIdOf(page: Page): Promise<string> {
  const payload = await page.evaluate(async () => {
    const response = await fetch("/api/projects");
    return response.json() as Promise<{ projects: { id: string; selected: boolean }[] }>;
  });
  const selected = payload.projects.find(project => project.selected);
  if (selected === undefined) throw new Error("no selected project");
  return selected.id;
}

/** Record a transcript, crash the agent, change the project definition so the
 * chat's grant no longer matches, and click Reconnect to reach the consent card. */
async function reachReconnectConsent(page: Page, ctx: Ctx): Promise<string> {
  await openChat(page, ctx.server.url, ctx.project);
  await typePrompt(page, "remember this transcript");
  await expect(timeline(page)).toContainText("Smoke stream");
  const chatId = await selectedCard(page).getAttribute("data-chat-id");
  expect(chatId).toBeTruthy();
  await typePrompt(page, "die now");
  await expect(crashRow(page)).toBeVisible({ timeout: 20_000 });

  const projectId = await projectIdOf(page);
  const control = await rawControlSocket(page, { command: "configuration/read", projectId });
  try {
    control.send({
      command: "configuration/agent-definition-save",
      projectId,
      scope: "project",
      name: "smoke",
      agentDefinition: { ...ctx.definition, args: [SMOKE_AGENT, "--changed"] },
      expectedRevision: null,
    });
    const saved = await control.waitFor(frame => frame.t === "configuration/saved" || frame.t === "configuration/rejected", "project definition changed");
    expect(saved.t).toBe("configuration/saved");
  } finally {
    control.close();
  }

  const spawns = ctx.spawnedCount();
  await crashRow(page).getByRole("button", { name: "Reconnect the agent" }).click();
  await expect(consentCard(page)).toHaveCount(1);
  await expect(consentCard(page).locator(".btn-primary")).toHaveText("Accept");
  await expect(consentCard(page).locator(".btn-secondary")).toHaveText("Decline");
  expect(ctx.spawnedCount()).toBe(spawns);
  return chatId!;
}

test("reconnect consent Accept reconnects the same chat with its transcript", async ({ page }) => {
  const ctx = await reconnectServer();
  try {
    const chatId = await reachReconnectConsent(page, ctx);
    const spawns = ctx.spawnedCount();
    await consentCard(page).locator(".btn-primary").click();
    await expect.poll(() => ctx.restoreCount(), { timeout: 30_000 }).toBe(1);
    await expect(consentCard(page)).toHaveCount(0);
    await expect(cards(page)).toHaveCount(1);
    await expect(selectedCard(page)).toHaveAttribute("data-chat-id", chatId);
    await expect(timeline(page)).toContainText("remember this transcript");
    await expect(timeline(page)).toContainText("Smoke stream");
    await expect(composer(page)).toBeEnabled();
    expect(ctx.spawnedCount()).toBe(spawns + 1);
  } finally {
    await ctx.dispose();
  }
});

test("reconnect consent Decline restores the chat view with no reconnect and no new chat", async ({ page }) => {
  const ctx = await reconnectServer();
  try {
    const chatId = await reachReconnectConsent(page, ctx);
    const spawns = ctx.spawnedCount();
    await consentCard(page).locator(".btn-secondary").click();
    await expect(consentCard(page)).toHaveCount(0);
    await expect(crashRow(page)).toBeVisible();
    await expect(cards(page)).toHaveCount(1);
    await expect(selectedCard(page)).toHaveAttribute("data-chat-id", chatId);
    await expect(timeline(page)).toContainText("remember this transcript");
    await settleWindow(page, 300, "declining reconnect consent restores and spawns nothing");
    expect(ctx.spawnedCount()).toBe(spawns);
    expect(await ctx.restoreCount()).toBe(0);
  } finally {
    await ctx.dispose();
  }
});
