// A7b: web app reconnect consent over a changed agent definition. The consent
// card covers the current definition; Accept reconnects the SAME chat (same id,
// transcript retained), Decline restores the chat view with no spawn and no new
// chat. Real server, real chromium, real child agent.
import { expect, type Page } from "@playwright/test";
import { mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { openChat } from "./support/openChat";
import { startServerWith, test } from "./support/serverHarness";
import { createMarkerReader } from "../../support/serverWaits.js";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";


async function reconnectServer() {
  const configDir = await mkdtemp(join(tmpdir(), "acp-reconnect-consent-"));
  const configPath = join(configDir, "agents.json");
  const settingsPath = join(configDir, "settings.json");
  const markerPath = join(configDir, "smoke-marker.log");
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-reconnect-consent-project-")));
  const definition = {
    command: process.execPath,
    args: [SMOKE_AGENT],
    displayName: "Stall Agent",
    env: {
      SMOKE_CRASH_ON_PROMPT: "1",
      SMOKE_RESTORE_SESSION: "resume",
      SMOKE_MARKER: markerPath,
    },
  };
  await writeFile(configPath, JSON.stringify({ smoke: definition }));
  await writeFile(settingsPath, JSON.stringify({ version: 1, settings: { inactivityWarningSeconds: 1 } }));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath, SMOKE_MARKER: markerPath } });
  const markerLines = createMarkerReader(markerPath);
  return {
    server,
    project,
    definition,
    spawnedCount: (): number => server.stderr().filter(line => /spawned agent/.test(line)).length,
    restoreCount: async (): Promise<number> => (await markerLines()).filter(line => line.startsWith("session-resume:smoke-session")).length,
    dispose: () => server.dispose(),
  };
}

type Ctx = Awaited<ReturnType<typeof reconnectServer>>;

const composer = (page: Page) => page.locator("[data-role='composer-input']");
const timeline = (page: Page) => page.locator("#app [data-role='timeline']");
const crashRow = (page: Page) => page.locator("#app .row.crash");
const cards = (page: Page) => page.locator("#running-region .card");
const consentCard = (page: Page) => page.locator("#app .consent");
const selectedCard = (page: Page) => page.locator("#app .selected[data-chat-id]");

async function prompt(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

async function projectIdOf(page: Page): Promise<string> {
  const payload = await page.evaluate(async () => {
    const response = await fetch("/api/projects");
    return response.json() as Promise<{ projects: { id: string; selected: boolean }[] }>;
  });
  const selected = payload.projects.find(project => project.selected);
  if (selected === undefined) throw new Error("no selected project");
  return selected.id;
}

async function controlSocket(page: Page, initial: { command: string; projectId: string; [key: string]: unknown }) {
  const cookie = (await page.context().cookies()).find(entry => entry.name === "schaltpult_session");
  const origin = new URL(page.url()).origin;
  const ws = new WebSocket(`${origin.replace("http:", "ws:")}/api/stream`, {
    headers: { origin, cookie: `${cookie!.name}=${cookie!.value}` },
  });
  const frames: Record<string, unknown>[] = [];
  ws.on("message", data => { frames.push(JSON.parse(data.toString()) as Record<string, unknown>); });
  await new Promise<void>((resolve, reject) => { ws.once("open", () => resolve()); ws.once("error", reject); });
  const waitFor = async (predicate: (frame: Record<string, unknown>) => boolean, label: string): Promise<Record<string, unknown>> => {
    const started = Date.now();
    for (;;) {
      const found = frames.find(predicate);
      if (found !== undefined) return found;
      if (Date.now() - started > 20_000) throw new Error(`timed out waiting for ${label}: ${frames.map(frame => String(frame.t)).join("|")}`);
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  };
  ws.send(JSON.stringify(initial));
  return { ws, frames, send: (message: Record<string, unknown>): void => { ws.send(JSON.stringify(message)); }, waitFor, close: () => ws.close() };
}

/** Record a transcript, crash the agent, change the project definition so the
 * chat's grant no longer matches, and click Reconnect to reach the consent card. */
async function reachReconnectConsent(page: Page, ctx: Ctx): Promise<string> {
  await openChat(page, ctx.server.url, ctx.project);
  await prompt(page, "remember this transcript");
  await expect(timeline(page)).toContainText("Smoke stream");
  const chatId = await selectedCard(page).getAttribute("data-chat-id");
  expect(chatId).toBeTruthy();
  await prompt(page, "die now");
  await expect(crashRow(page)).toBeVisible({ timeout: 20_000 });

  const projectId = await projectIdOf(page);
  const control = await controlSocket(page, { command: "configuration/read", projectId });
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
  await crashRow(page).getByRole("button", { name: "Reconnect" }).click();
  await expect(consentCard(page)).toHaveCount(1);
  await expect(consentCard(page).locator(".btn-primary")).toHaveText("Accept");
  await expect(consentCard(page).locator(".btn-secondary")).toHaveText("Decline");
  expect(ctx.spawnedCount()).toBe(spawns);
  return chatId!;
}

test("reconnect consent Accept reconnects the same chat with its transcript", async ({ page }) => {
  test.setTimeout(120_000);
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
  test.setTimeout(120_000);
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
    await page.waitForTimeout(300);
    expect(ctx.spawnedCount()).toBe(spawns);
    expect(await ctx.restoreCount()).toBe(0);
  } finally {
    await ctx.dispose();
  }
});
