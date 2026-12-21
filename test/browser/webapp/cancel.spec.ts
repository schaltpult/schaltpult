// 40-13-01 RED→GREEN tracer: browser captured cancel → the existing aggregate
// turn machine → Cancelling until the ACTUAL prompt response. Real HTTP/WS/
// Chromium against the real server and the installed smoke agent holding a
// turn past session/cancel (SMOKE_DELAY_CANCEL_MS). The cancel captures
// generation + turn token at action construction; a delayed/duplicate action
// can never retarget successor work; process, transcript and draft survive.
import { expect } from "@playwright/test";
import { openChat as openChatShared } from "./support/openChat";
import { mkdtemp, writeFile, readFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServerWith, test } from "./support/serverHarness";
import { composer, send } from "./support/composer";
import { createMarkerReader } from "../../support/serverWaits.js";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";


async function smokeServer(opts: { env?: Record<string, string> } = {}) {
  const configDir = await mkdtemp(join(tmpdir(), "acp-cancel-"));
  const configPath = join(configDir, "agents.json");
  const markerPath = join(configDir, "smoke-marker.log");
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  await writeFile(configPath, JSON.stringify({
    smoke: {
      command: process.execPath,
      args: [SMOKE_AGENT],
      displayName: "Smoke Agent",
      env: { SMOKE_MARKER: markerPath, ...(opts.env ?? {}) },
    },
  }));
  const markerLines = createMarkerReader(markerPath);
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  return { server, project, markerLines, dispose: () => server.dispose() };
}

async function openChat(page: import("@playwright/test").Page, ctx: { server: { url: string }; project: string }): Promise<void> {
  await openChatShared(page, ctx.server.url, ctx.project);
}

const action = (page: import("@playwright/test").Page) => page.locator("[data-role='composer-btn']");

test("captured cancel keeps Cancelling until the held prompt response and never kills the work", async ({ page }) => {
  const ctx = await smokeServer({ env: { SMOKE_DELAY_CANCEL_MS: "1500" } });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx);
    await send(page, "hold this turn");
    // the held turn is streaming and busy
    await expect(page.locator("#app .row.md", { hasText: "Smoke stream 2." })).toHaveCount(1);
    await expect(action(page)).toHaveText(/Stop/);

    // captured cancel — the action captures the displayed turn identity
    await action(page).click();
    await expect(action(page)).toHaveText(/Cancelling…/);

    // duplicate actions while pending (Escape + repeat click) never re-send
    await composer(page).press("Escape");
    await action(page).click({ force: true }).catch(() => {});
    await expect(action(page)).toHaveText(/Cancelling…/); // still pending, not early idle
    // one session/cancel for the captured owner only — already sent, never again
    await expect(async () => {
      expect((await ctx.markerLines()).filter(l => l === "session-cancel")).toHaveLength(1);
    }).toPass();

    // truthful late tool/agent updates still land during Cancelling
    await expect(page.locator("#app .row.md", { hasText: "late update after cancel" })).toHaveCount(1);
    // the draft and transcript survive the whole cancellation window
    await composer(page).fill("unsent draft kept");
    await expect(page.locator("#app .row.user", { hasText: "hold this turn" })).toHaveCount(1);

    // settlement comes only from the actual prompt response
    await expect(action(page)).toHaveText(/Send/, { timeout: 10_000 });
    await expect(composer(page)).toHaveValue("unsent draft kept");
    expect((await ctx.markerLines()).filter(l => l === "session-cancel")).toHaveLength(1);

    // the process survived: a successor turn runs on the same session
    await send(page, "second turn");
    await expect(page.locator("#app .row.md", { hasText: "Smoke stream 2." })).toHaveCount(2);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a cancel captured for turn T1 can never cancel successor T2", async ({ page }) => {
  const ctx = await smokeServer({ env: { SMOKE_DELAY_CANCEL_MS: "800" } });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx);
    await send(page, "first turn"); // settles end_turn on its own
    await expect(action(page)).toHaveText(/Send/, { timeout: 10_000 });
    await send(page, "hold this turn"); // T2 held past the cancel send
    await expect(page.locator("#app .row.md", { hasText: "Smoke stream 2." })).toHaveCount(2);

    // cancel T2 through the captured identity, then let it settle
    await action(page).click();
    await expect(action(page)).toHaveText(/Send/, { timeout: 10_000 });
    expect((await ctx.markerLines()).filter(l => l === "session-cancel")).toHaveLength(1);

    // a third turn runs to completion — no stale cancel ever reaches it
    await send(page, "third turn");
    await expect(page.locator("#app .row.md", { hasText: "Smoke stream 2." })).toHaveCount(3);
    expect((await ctx.markerLines()).filter(l => l === "session-cancel")).toHaveLength(1);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});
