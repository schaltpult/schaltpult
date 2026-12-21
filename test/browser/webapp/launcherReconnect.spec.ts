// BH-2: a launcher start made while the connection is reconnecting must not
// open, post, or leave a pending first message that reaches the old
// conversation after reconnect. Real server, real Chromium, real child agent.
import { expect, type Page, type WebSocketRoute } from "@playwright/test";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openChat, openProject } from "./support/openChat";
import { sentFrames, type WireFrame } from "./support/frames";
import { startServerWith, test } from "./support/serverHarness";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";

async function markerPrompts(markerPath: string): Promise<string[]> {
  try {
    return (await readFile(markerPath, "utf8")).split("\n").filter(line => line.startsWith("prompt-start:"));
  } catch {
    return [];
  }
}

test("a launcher opened while reconnecting is inert and the old chat never receives its first message", async ({ page }) => {
  test.setTimeout(90_000);
  const configDir = await mkdtemp(join(tmpdir(), "acp-launcher-reconnect-"));
  const markerPath = join(configDir, "marker.log");
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-launcher-reconnect-project-")));
  await writeFile(join(configDir, "agents.json"), JSON.stringify({
    smoke: { command: process.execPath, args: [SMOKE_AGENT], env: { SMOKE_MARKER: markerPath }, displayName: "Smoke Agent" },
  }));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: join(configDir, "agents.json") } });
  const streams: WebSocketRoute[] = [];
  let held: WebSocketRoute | undefined;
  const frames = sentFrames(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.routeWebSocket(/\/api\/stream$/, ws => {
    streams.push(ws);
    if (streams.length === 1) ws.connectToServer();
    else held = ws;
  });
  try {
    await openChat(page, server.url, project, "smoke");
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 20_000 });
    await streams[0]!.close({ code: 1011, reason: "transient test close" });
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "reconnecting", { timeout: 5_000 });

    // Every launcher-opening control is gated while not live.
    await expect(page.locator("#running-new")).toHaveAttribute("aria-disabled", "true");
    await expect(page.locator("#running-new")).toHaveAttribute("data-connection-inert", "true");
    const emptyStart = page.locator("[data-role='chat-empty-start']");
    await expect(emptyStart).toHaveCount(1);
    await expect(emptyStart).toHaveAttribute("data-connection-inert", "true");
    await page.locator("#running-new").click({ force: true });
    await expect(page.locator("[data-role='launcher']")).toBeHidden();
    const offlineFrom = frames.length;
    await expect(page.locator("#new-conversation")).toHaveAttribute("data-connection-inert", "true");
    await page.locator("#new-conversation").click({ force: true });
    await expect(page.locator("[data-role='launcher']")).toBeHidden();

    // The palette is outside #app: its launcher entries are gone while offline.
    await page.keyboard.press("Control+k");
    await expect(page.locator("#palette-input")).toBeVisible();
    await page.locator("#palette-input").fill("new conversation");
    await expect(page.locator("#palette-listbox [data-kind='new-conversation']")).toHaveCount(0);
    await page.keyboard.press("Escape");

    // Release the reconnect. The server re-presents the old chat; no launcher
    // start and no captured first message may reach it.
    await expect.poll(() => held !== undefined, { timeout: 10_000 }).toBe(true);
    held!.connectToServer();
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 20_000 });
    await expect(page.locator("#stop-chat")).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(2000);
    const commands = frames.slice(offlineFrom).map(frame => frame.command).filter((command): command is string => typeof command === "string");
    expect(commands.filter(command => command === "welcome/click" || command === "chat/send")).toEqual([]);
    expect(await markerPrompts(markerPath)).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await server.dispose();
    await rm(configDir, { recursive: true, force: true });
    await rm(project, { recursive: true, force: true });
  }
});

test("the initial authorized pre-bind connection still opens the launcher and starts", async ({ page }) => {
  test.setTimeout(60_000);
  const configDir = await mkdtemp(join(tmpdir(), "acp-launcher-initial-"));
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-launcher-initial-project-")));
  await writeFile(join(configDir, "agents.json"), JSON.stringify({
    smoke: { command: process.execPath, args: [SMOKE_AGENT], displayName: "Smoke Agent" },
  }));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: join(configDir, "agents.json") } });
  try {
    await page.goto(server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await openProject(page, server.url, project);
    // Project selection binds over HTTP before any view base installs: the
    // machine is still in its initial connecting state, yet the launcher opens.
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "connecting");
    await expect(page.locator("[data-role='launcher']")).toBeVisible();
    await expect(page.locator("#launcher-agent option[value='smoke']")).toHaveCount(1);
    await page.locator("#launcher-agent").selectOption("smoke");
    await expect(page.locator("#launcher-start")).toBeEnabled();
    await page.locator("#launcher-start").click();
    await expect(page.locator("#app .consent")).toBeVisible({ timeout: 20_000 });
  } finally {
    await server.dispose();
    await rm(configDir, { recursive: true, force: true });
    await rm(project, { recursive: true, force: true });
  }
});
