// 47 Nyquist gap: NAV-08 requires local Escape precedence such that a
// dismissed picker/overview surface cannot cancel an unrelated running turn.
// The unit escape-stack test proves ordering; this drives the real browser
// shell wiring and asserts the ACP oracle shows no cancellation.
import { expect } from "@playwright/test";
import { openChat } from "./support/openChat";
import { test } from "./support/serverHarness";
import { agentServer } from "./support/agentServer";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";
import { composerButton, typePrompt } from "./support/composer";

type WireFrame = { command?: string; [key: string]: unknown };

const navServer = () => agentServer({
  configPrefix: "acp-escape-",
  projectPrefix: "acp-escape-project-",
  marker: { fileName: "smoke-marker.log", envName: "SMOKE_MARKER" },
  agents: [{ key: "smoke", displayName: "Navigation Agent", args: [SMOKE_AGENT], env: { SMOKE_NAVIGATION: "1" } }],
});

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
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await expect(page.locator("#running-region [data-role='running-card']")).toHaveCount(1);
    await typePrompt(page, "hold for escape");
    await expect(composerButton(page)).toHaveText("Stop");
    await expect(page.locator("#running-region [data-role='running-card'] [data-role='card-state']")).toHaveText("Working");

    const from = frames.length;
    await page.locator("#running-filter").click();
    const filter = page.locator("#running-region [data-role='pane-filter-input']");
    await expect(filter).toBeFocused();
    await filter.fill("Chat");
    await expect(page.locator("#running-region [data-role='running-card']")).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(filter).toHaveValue("");
    await expect(filter).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(filter).toBeHidden();
    await expect(page.locator("#running-filter")).toBeFocused();

    // The dismissed picker emitted no navigation or cancellation intent.
    // 48-16 may add a read receipt for an already-open, live ack gate.
    expect(commandsSince(frames, from).filter(command => command !== "roots/ack")).toEqual([]);
    // The unrelated turn is still running and the selection is unchanged.
    await expect(composerButton(page)).toHaveText("Stop");
    await expect(page.locator("#running-region [data-role='running-card'] [data-role='card-state']")).toHaveText("Working");
    await expect(page.locator("#chat-region-title")).toHaveText("Chat 1");
    expect((await ctx.markerLines()).filter(line => line === "session-cancel")).toHaveLength(0);

    // Release the held turn before teardown.
    await composerButton(page).click();
    await expect.poll(async () => (await ctx.markerLines()).filter(line => line === "session-cancel").length).toBe(1);
  } finally { await ctx.dispose(); }
});
