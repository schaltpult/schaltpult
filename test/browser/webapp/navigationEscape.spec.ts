// 47 Nyquist gap: NAV-08 requires local Escape precedence such that a
// dismissed picker/overview surface cannot cancel an unrelated running turn.
// The unit escape-stack test proves ordering; this drives the real browser
// shell wiring and asserts the ACP oracle shows no cancellation.
import { expect, type Page } from "@playwright/test";
import { openChat, startAgent } from "./support/openChat";
import { mkdtemp, writeFile, readFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServerWith, test } from "./support/serverHarness";
import { createMarkerReader } from "../../support/serverWaits.js";

const NAV_AGENT = join(process.cwd(), "test/support/navigationSmokeAgent.ts");

type WireFrame = { command?: string; [key: string]: unknown };

async function navServer() {
  const configDir = await mkdtemp(join(tmpdir(), "acp-escape-"));
  const configPath = join(configDir, "agents.json");
  const markerPath = join(configDir, "smoke-marker.log");
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-escape-project-")));
  await writeFile(configPath, JSON.stringify({
    smoke: { command: process.execPath, args: [NAV_AGENT], displayName: "Navigation Agent", env: { SMOKE_MARKER: markerPath } },
  }));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  const markerLines = createMarkerReader(markerPath);
  return { server, project, markerLines, dispose: () => server.dispose() };
}

const commandsSince = (frames: WireFrame[], from: number): string[] =>
  frames.slice(from).map(frame => frame.command ?? "").filter(command => command.length > 0);

test("Escape dismisses a picker surface without cancelling an unrelated running turn", async ({ page }) => {
  const ctx = await navServer();
  const frames: WireFrame[] = [];
  page.on("websocket", ws => {
    ws.on("framesent", event => {
      const payload = (event as unknown as { payload: string }).payload;
      try { frames.push(JSON.parse(payload) as WireFrame); } catch { /* non-JSON */ }
    });
  });
  const composerButton = page.locator("[data-role='composer-btn']");
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await expect(page.locator("#running-region .card")).toHaveCount(1);
    const composer = page.locator("textarea[data-role='composer-input']");
    await composer.fill("hold for escape");
    await composer.press("Enter");
    await expect(composerButton).toHaveText("Stop");
    await expect(page.locator("#running-region .card .card-state")).toHaveText("Working");

    const from = frames.length;
    await page.locator("#running-search").click();
    await expect(page.locator("#running-search-row")).toBeVisible();
    await page.locator("#running-search-input").fill("Conversation");
    await expect(page.locator("#running-search-results")).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(page.locator("#running-search-row")).toBeHidden();
    await expect(page.locator("#running-search-results")).toBeHidden();

    // The dismissed picker emitted no navigation or cancellation intent.
    // 48-16 may add a read receipt for an already-open, live ack gate.
    expect(commandsSince(frames, from).filter(command => command !== "roots/ack")).toEqual([]);
    // The unrelated turn is still running and the selection is unchanged.
    await expect(composerButton).toHaveText("Stop");
    await expect(page.locator("#running-region .card .card-state")).toHaveText("Working");
    await expect(page.locator("#chat-region-title")).toHaveText("Conversation 1");
    expect((await ctx.markerLines()).filter(line => line === "session-cancel")).toHaveLength(0);

    // Release the held turn before teardown.
    await composerButton.click();
    await expect.poll(async () => (await ctx.markerLines()).filter(line => line === "session-cancel").length).toBe(1);
  } finally { await ctx.dispose(); }
});
