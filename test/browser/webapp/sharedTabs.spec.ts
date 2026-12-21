// 48-09 (TAB-01/TAB-02): real server + real Chromium. Two tabs on one project
// share the transcript, the pending permission and the truthful `Creating
// session` card during a delayed first send, while the second tab's composer
// keeps its own unsent text. The creating-session card holds a long title
// clamp and never widens the shell at 320 px. Linux/Chromium evidence only.
import { expect, type Page } from "@playwright/test";
import { mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dismissLauncher, openProject, startAgent } from "./support/openChat";
import { startServerWith, test } from "./support/serverHarness";
import { createMarkerReader } from "../../support/serverWaits.js";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";

const RECEIPT_AGENT = join(process.cwd(), "test/browser/webapp/support/receiptSmokeAgent.ts");
const DRAFT_B = "tab-b-private-7c1e stays here";
const LONG_TITLE = "A very long shared conversation title that must clamp to exactly two lines without widening the rail";

/** One project, two agent definitions over the real smoke agent, a delayed session/new. */
async function sharedTabServer() {
  const configDir = await mkdtemp(join(tmpdir(), "acp-shared-tabs-"));
  const configPath = join(configDir, "agents.json");
  const agentDefinition = (displayName: string) => ({
    command: process.execPath,
    args: [SMOKE_AGENT],
    displayName,
    env: { SMOKE_DELAY_NEW_MS: "1500" },
  });
  await writeFile(configPath, JSON.stringify({ smoke: agentDefinition("Smoke Agent"), other: agentDefinition("Other Agent") }));
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-shared-project-")));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  return { server, project, dispose: () => server.dispose() };
}

const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");
const cards = (page: Page) => page.locator("#running-region .card");
const queueItems = (page: Page) => page.locator("[data-role='queue-preview'] .queue-item");
const queueTexts = (page: Page) => page.locator("[data-role='queue-preview'] .queue-text");
const spawned = (server: { stderr(): string[] }): string[] =>
  server.stderr().filter(line => /standalone ports: spawned agent/.test(line));

/** 51-10: the receipt agent definition with two controllable delivery gates. */
async function receiptTabServer() {
  const configDir = await mkdtemp(join(tmpdir(), "acp-shared-queue-"));
  const configPath = join(configDir, "agents.json");
  const markerPath = join(configDir, "smoke-marker.log");
  const releasePath = join(configDir, "release");
  const release2Path = join(configDir, "release2");
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-shared-queue-project-")));
  await writeFile(configPath, JSON.stringify({
    smoke: {
      command: process.execPath,
      args: [RECEIPT_AGENT],
      displayName: "Receipt Agent",
      env: { SMOKE_MARKER: markerPath, SMOKE_RELEASE: releasePath, SMOKE_RELEASE_2: release2Path },
    },
  }));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  const markerLines = createMarkerReader(markerPath);
  return {
    server,
    project,
    markerLines,
    release: async (): Promise<void> => { await writeFile(releasePath, "go"); },
    release2: async (): Promise<void> => { await writeFile(release2Path, "go"); },
    dispose: () => server.dispose(),
  };
}

async function secondTab(context: { newPage(): Promise<Page> }, url: string, dir: string, errors: string[]): Promise<Page> {
  const second = await context.newPage();
  second.on("pageerror", error => errors.push(error.message));
  await second.goto(new URL(url).origin);
  await openProject(second, url, dir);
  return second;
}

test("two tabs share transcript and pending permission while private draft and creating-session copy stay put", async ({ page, context }) => {
  const ctx = await sharedTabServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(ctx.server.url);
    await openProject(page, ctx.server.url, ctx.project);
    await startAgent(page, "smoke");
    await expect(page.locator("#stop-chat")).toBeVisible();

    // The second tab presents the SAME root through its own card.
    const second = await secondTab(context, ctx.server.url, ctx.project, errors);
    if (await second.locator("#shell-drawer").isVisible()) await second.locator("#shell-drawer-close").click();
    await second.locator("#new-conversation").click();
    await expect(second.locator("[data-role='launcher']")).toBeVisible();
    await expect(cards(second)).toHaveCount(1);
    await cards(second).first().locator(".card-main").click();
    await expect(second.locator("#chat-region-title")).toHaveText("Conversation 1");
    // Selecting a running card from the launcher presents the chat; closing
    // the launcher hands the surface to the chat the host confirmed.
    await dismissLauncher(second);
    await expect(composer(second)).toBeVisible();
    await composer(second).fill(DRAFT_B);

    // TAB-01/UI §13: a long custom title clamps to two lines, keeps its full
    // accessible name and never widens the shell at 320 px.
    await cards(second).first().locator(".card-menu").click();
    await second.locator(".card-menu-popup .card-menu-item", { hasText: "Rename conversation" }).click();
    const rename = cards(second).first().locator(".card-rename");
    await rename.fill(LONG_TITLE);
    await rename.press("Enter");
    await expect(cards(second).first().locator(".card-title")).toHaveText(LONG_TITLE);
    expect(await cards(second).first().locator(".card-title").evaluate(el => getComputedStyle(el).webkitLineClamp)).toBe("2");
    await expect(cards(second).first().locator(".card-main")).toHaveAttribute("aria-label", new RegExp(LONG_TITLE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    await second.setViewportSize({ width: 320, height: 900 });
    const narrow = await second.evaluate(() => ({
      viewport: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
    }));
    expect(narrow.viewport).toBe(320);
    expect(narrow.scrollWidth).toBe(narrow.viewport);

    // A's delayed first send: every tab's card tells the same shared truth.
    await composer(page).fill("please permission");
    await composer(page).press("Enter");
    for (const tab of [page, second]) {
      const card = cards(tab).first();
      await expect(card.locator(".card-state")).toHaveText("Creating session");
      await expect(card.locator(".card-detail")).toHaveText("Preparing the first message");
    }
    // The other tab's unsent text is untouched by the shared lifecycle.
    await expect(composer(second)).toHaveValue(DRAFT_B);

    // Both tabs then show the same assistant text and the same pending card.
    const permission = (tab: Page) =>
      tab.locator("[data-role='permission-cards'] .permission-card, #app .permission-card").filter({ hasText: "Smoke permission" }).first();
    await expect(permission(page)).toBeVisible();
    await expect(permission(second)).toBeVisible();
    await expect(page.locator("#app [data-role='timeline']")).toContainText("Smoke stream 1.");
    await expect(second.locator("#app [data-role='timeline']")).toContainText("Smoke stream 1.");
    const agentRows = async (tab: Page): Promise<string[]> =>
      tab.locator("#app [data-role='timeline'] .row.md").allTextContents();
    expect(await agentRows(second)).toEqual(await agentRows(page));

    // One runtime, one process: two tabs never spawn twice.
    expect(spawned(ctx.server)).toHaveLength(1);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("shared queue: both tabs render the same rows, a remove reaches both and the delivering head shows Sending now", async ({ page, context }) => {
  const ctx = await receiptTabServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const send = async (tab: Page, text: string) => {
    await composer(tab).fill(text);
    await composer(tab).press("Enter");
  };
  try {
    await page.goto(ctx.server.url);
    await openProject(page, ctx.server.url, ctx.project);
    await startAgent(page, "smoke");
    await expect(page.locator("#stop-chat")).toBeVisible();

    // The second tab presents the same running conversation.
    const second = await secondTab(context, ctx.server.url, ctx.project, errors);
    if (await second.locator("#shell-drawer").isVisible()) await second.locator("#shell-drawer-close").click();
    await second.locator("#new-conversation").click();
    await expect(cards(second)).toHaveCount(1);
    await cards(second).first().locator(".card-main").click();
    await expect(second.locator("#chat-region-title")).toHaveText("Conversation 1");
    await dismissLauncher(second);
    await expect(composer(second)).toBeVisible();

    // A holds the head turn and queues two prompts behind it.
    await send(page, "hold2 head");
    await expect.poll(async () => (await ctx.markerLines()).filter(line => line.startsWith("prompt-start:")))
      .toEqual(["prompt-start:hold2 head"]);
    await send(page, "qa");
    await send(page, "qb");
    for (const tab of [page, second]) {
      await expect(queueItems(tab)).toHaveCount(2);
      await expect(queueTexts(tab)).toHaveText(["qa", "qb"]);
    }

    // B removes the first row; the host projection reaches both tabs.
    await queueItems(second).first().locator(".queue-remove").click();
    for (const tab of [page, second]) {
      await expect(queueTexts(tab)).toHaveText(["qb"]);
      await expect(queueItems(tab)).toHaveCount(1);
    }

    // The head delivers and the next item drains: the host projects the
    // handoff row (`Sending now`, no remove without held-prompt cancel) until
    // the turn is active. The window ends at promptSent, so each tab records
    // the real rendered row the moment it appears — no synthetic row, no frame
    // rewriting.
    await send(page, "hold qc");
    await expect(queueTexts(page)).toHaveText(["qb", "hold qc"]);
    for (const tab of [page, second]) {
      await tab.evaluate(() => {
        const strip = document.querySelector("[data-role='queue-preview']");
        if (strip === null) return;
        const seen: unknown[] = [];
        (window as unknown as { __handoffs: unknown[] }).__handoffs = seen;
        new MutationObserver(() => {
          const row = strip.querySelector(".queue-item[data-state='delivering']");
          if (row === null) return;
          const snap = {
            text: row.querySelector(".queue-text")?.textContent ?? null,
            state: row.querySelector(".queue-item-state")?.textContent ?? null,
            removes: row.querySelectorAll(".queue-remove").length,
          };
          const last = seen[seen.length - 1] as { text?: unknown } | undefined;
          if (last?.text === snap.text) return;
          seen.push(snap);
        }).observe(strip, { childList: true, subtree: true, attributes: true });
      });
    }
    await ctx.release2();
    for (const tab of [page, second]) {
      await expect.poll(() => tab.evaluate(() => (window as unknown as { __handoffs: unknown[] }).__handoffs))
        .toEqual([
          { text: "qb", state: "Sending now", removes: 0 },
          { text: "hold qc", state: "Sending now", removes: 0 },
        ]);
    }

    // Once the handoff becomes a turn the row leaves the shared projection.
    await expect.poll(async () => (await ctx.markerLines()).filter(line => line.startsWith("prompt-start:")))
      .toEqual(["prompt-start:hold2 head", "prompt-start:qb", "prompt-start:hold qc"]);
    for (const tab of [page, second]) {
      await expect(tab.locator("[data-role='queue-preview'] .queue-item[data-state='delivering']")).toHaveCount(0);
    }

    await ctx.release();
    await expect(queueItems(page)).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});
