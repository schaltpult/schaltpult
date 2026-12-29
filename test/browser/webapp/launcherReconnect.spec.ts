// BH-2: a launcher start made while the connection is reconnecting must not
// open, post, or leave a pending first message that reaches the old
// conversation after reconnect. Real server, real Chromium, real child agent.
import { SMOKE_AGENT_NAME } from "../support/agents.js";
import { expect } from "@playwright/test";
import { join } from "node:path";
import { openChat } from "./support/openChat";
import { sentFrames } from "./support/frames";
import { test } from "./support/serverHarness";
import { agentServer } from "./support/agentServer";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";
import { createMarkerReader } from "../../support/serverWaits.js";
import { gateStreams } from "./support/streamGate";
import { STANDARD } from "./support/timeouts";
import { typePrompt } from "./support/composer";

// File-level Playwright timeout budget; per-test outliers keep a named override.
test.describe.configure({ timeout: STANDARD });

async function markerPrompts(markerPath: string): Promise<string[]> {
  return (await createMarkerReader(markerPath)()).filter(line => line.startsWith("prompt-start:"));
}

test("a launcher opened while reconnecting is inert and the old chat never receives its first message", async ({ page }) => {
  const ctx = await agentServer({
    configPrefix: "acp-launcher-reconnect-",
    projectPrefix: "acp-launcher-reconnect-project-",
    marker: { fileName: "marker.log", envName: "SMOKE_MARKER" },
    agents: [{ key: "smoke", displayName: SMOKE_AGENT_NAME, args: [SMOKE_AGENT] }],
  });
  const markerPath = join(ctx.configDir, "marker.log");
  const server = ctx.server;
  const project = ctx.project;
  const frames = sentFrames(page);
  const gate = await gateStreams(page, { policy: "first-open" });
  try {
    await openChat(page, server.url, project, "smoke");
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 20_000 });
    await gate.streams[0]!.close({ code: 1011, reason: "transient test close" });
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
    await gate.whenHeld(1, 10_000);
    gate.releaseNext();
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 20_000 });
    await expect(page.locator("#stop-chat")).toBeVisible({ timeout: 20_000 });
    // Barrier: one deliberate prompt proves the reconnected chat's prompt
    // stream is live; the inert launcher's first message never reaches it.
    await typePrompt(page, "barrier after reconnect");
    await expect.poll(() => markerPrompts(markerPath)).toEqual(["prompt-start:barrier after reconnect"]);
    const commands = frames.slice(offlineFrom).map(frame => frame.command).filter((command): command is string => typeof command === "string");
    expect(commands.filter(command => command === "welcome/click")).toEqual([]);
    expect(commands.filter(command => command === "chat/send")).toEqual(["chat/send"]);
  } finally {
    await ctx.dispose();
  }
});
