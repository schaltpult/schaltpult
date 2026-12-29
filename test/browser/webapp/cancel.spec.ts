// 40-13-01 RED→GREEN tracer: browser captured cancel → the existing aggregate
// turn machine → Cancelling until the ACTUAL prompt response. Real HTTP/WS/
// Chromium against the real server and the installed smoke agent holding a
// turn past session/cancel (SMOKE_DELAY_CANCEL_MS). The cancel captures
// generation + turn token at action construction; a delayed/duplicate action
// can never retarget successor work; process, transcript and draft survive.
import { SMOKE_AGENT_NAME } from "../support/agents.js";
import { expect } from "@playwright/test";
import { openChat } from "./support/openChat";
import { test } from "./support/serverHarness";
import { agentServer } from "./support/agentServer";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";
import { composer, composerButton, send } from "./support/composer";


const smokeServer = (opts: { env?: Record<string, string> } = {}) => agentServer({
  configPrefix: "acp-cancel-",
  projectPrefix: "acp-project-",
  marker: { fileName: "smoke-marker.log", envName: "SMOKE_MARKER" },
  agents: [{ key: "smoke", displayName: SMOKE_AGENT_NAME, args: [SMOKE_AGENT], env: opts.env }],
});


test("captured cancel keeps Cancelling until the held prompt response and never kills the work", async ({ page }) => {
  const ctx = await smokeServer({ env: { SMOKE_DELAY_CANCEL_MS: "1500" } });
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await send(page, "hold this turn");
    // the held turn is streaming and busy
    await expect(page.locator("#app [data-role='row-md']", { hasText: "Smoke stream 2." })).toHaveCount(1);
    await expect(composerButton(page)).toHaveText(/Stop/);

    // captured cancel — the action captures the displayed turn identity
    await composerButton(page).click();
    await expect(composerButton(page)).toHaveText(/Cancelling…/);

    // duplicate actions while pending (Escape + repeat click) never re-send
    await composer(page).press("Escape");
    await composerButton(page).click({ force: true }).catch(() => {});
    await expect(composerButton(page)).toHaveText(/Cancelling…/); // still pending, not early idle
    // one session/cancel for the captured owner only — already sent, never again
    await expect(async () => {
      expect((await ctx.markerLines()).filter(l => l === "session-cancel")).toHaveLength(1);
    }).toPass();

    // truthful late tool/agent updates still land during Cancelling
    await expect(page.locator("#app [data-role='row-md']", { hasText: "late update after cancel" })).toHaveCount(1);
    // the draft and transcript survive the whole cancellation window
    await composer(page).fill("unsent draft kept");
    await expect(page.locator("#app [data-role='row-user']", { hasText: "hold this turn" })).toHaveCount(1);

    // settlement comes only from the actual prompt response
    await expect(composerButton(page)).toHaveText(/Send/, { timeout: 10_000 });
    await expect(composer(page)).toHaveValue("unsent draft kept");
    expect((await ctx.markerLines()).filter(l => l === "session-cancel")).toHaveLength(1);

    // the process survived: a successor turn runs on the same session
    await send(page, "second turn");
    await expect(page.locator("#app [data-role='row-md']", { hasText: "Smoke stream 2." })).toHaveCount(2);
  } finally { await ctx.dispose(); }
});
