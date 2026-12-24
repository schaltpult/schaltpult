// R2-1: truthful small fixes in the refreshed webapp — the composer height
// survives reload (194 and 120), a ready agent with no options renders no
// shimmering pill, the bell counts requests, a held reconnect is visible and
// disables answers, and diagnostics name the project and conversation.

import { expect, type Page, type WebSocketRoute } from "@playwright/test";
import { join } from "node:path";
import { agentServer } from "./support/agentServer";
import { openChat, startAgent } from "./support/openChat";
import { test } from "./support/serverHarness";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";
import { clickHeaderMenu } from "./support/headerMenu";


const smokeServer = () => agentServer({
  configPrefix: "acp-round2-",
  projectPrefix: "acp-round2-project-",
  cleanup: false,
  marker: { fileName: "smoke-marker.log", envName: "SMOKE_MARKER" },
  agents: [{ key: "smoke", displayName: "Smoke Agent", args: [SMOKE_AGENT] }],
});

type Ctx = Awaited<ReturnType<typeof smokeServer>>;

const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");
const attentionBadge = (page: Page) => page.locator("#attention .acp-chip");
const projectBasename = (dir: string): string => dir.split(/[\\/]/).filter(Boolean).pop()!;

async function prompt(page: Page, text: string): Promise<void> {
  await expect(composer(page)).toBeEnabled();
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

/** Drag the composer's top handle so the field's inline height becomes `target`. */
async function resizeTo(page: Page, target: number): Promise<void> {
  const input = composer(page);
  const handle = page.locator("[data-role='composer-resize']");
  const current = await input.evaluate(el => Number.parseFloat((el as HTMLElement).style.height));
  const box = await handle.boundingBox();
  if (box === null) throw new Error("the composer resize handle has no box");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - (target - current), { steps: 4 });
  await page.mouse.up();
  await expect.poll(async () => input.evaluate(el => Number.parseFloat((el as HTMLElement).style.height))).toBe(target);
}

const inputHeight = (page: Page) => composer(page).evaluate(el => Number.parseFloat((el as HTMLElement).style.height));

test("the composer height survives a reload at 194px and at 120px", async ({ page }) => {
  const ctx: Ctx = await smokeServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await expect(composer(page)).toBeVisible();
    await expect.poll(() => inputHeight(page)).toBe(52);
    // A completed turn makes the root live before the first reload; a restore
    // re-presents a live root, never a session still being established.
    await prompt(page, "please stream");
    await expect(page.locator("#app .row.md", { hasText: "Smoke stream 1" })).toBeVisible({ timeout: 20_000 });

    await resizeTo(page, 194);
    // The resize passed through the browser bridge's localStorage state.
    expect(await page.evaluate(() => localStorage.getItem("schaltpult.composerHeight"))).toBe(JSON.stringify({ composerHeight: 194 }));
    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await expect(composer(page)).toBeVisible({ timeout: 20_000 });
    await expect.poll(() => inputHeight(page)).toBe(194);

    await resizeTo(page, 120);
    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await expect(composer(page)).toBeVisible({ timeout: 20_000 });
    // 120 equals the host default; it is still a saved user height.
    await expect.poll(() => inputHeight(page)).toBe(120);
    // The resize is page-local: it never becomes a server command.
    expect(ctx.server.stderr().filter(line => line.includes("refused command"))).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a ready agent with no session options renders no skeleton pill", async ({ page }) => {
  const ctx: Ctx = await smokeServer();
  try {
    await openChat(page, ctx.server.url, ctx.project);
    // R2-4 (F14): with no options and no usage report the bar is mounted but
    // has no visible content — the unknown sentence stays sr-only.
    await expect(page.locator("[data-role='status-bar']")).toHaveCount(1);
    // The smoke agent never advertises options; once the session is ready the
    // provisional skeleton must be gone for good.
    await expect(page.locator("[data-role='composer-btn']")).toHaveText("Send");
    await expect(page.locator("[data-role='status-bar'] .acp-skeleton")).toHaveCount(0);
    await expect(page.locator("[data-role='status-bar'] .pending-note")).toHaveCount(0);
    // One real turn keeps it absent.
    await prompt(page, "please stream");
    await expect(page.locator("#app .row.md", { hasText: "Smoke stream 1" })).toBeVisible();
    await expect(page.locator("[data-role='status-bar'] .acp-skeleton")).toHaveCount(0);
  } finally { await ctx.dispose(); }
});

test("the bell badge counts pending requests across conversations", async ({ page }) => {
  const ctx: Ctx = await smokeServer();
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await prompt(page, "please permission");
    const firstCard = page.locator("#app .permission-card").filter({ hasText: "Smoke permission" }).first();
    await expect(firstCard).toBeVisible({ timeout: 15_000 });
    await expect(attentionBadge(page)).toHaveText("1");
    await expect(page).toHaveTitle("(1) Schaltpult"); // all a tab in the background shows
    // R2-1 (F2): the count badge sits fully inside the 44px header band.
    const badgeBox = await attentionBadge(page).boundingBox();
    const headerBox = await page.locator("#shell-header").boundingBox();
    expect(badgeBox).not.toBeNull();
    expect(headerBox).not.toBeNull();
    expect(badgeBox!.y).toBeGreaterThanOrEqual(headerBox!.y);
    expect(badgeBox!.y + badgeBox!.height).toBeLessThanOrEqual(headerBox!.y + headerBox!.height);

    // A second conversation in the same project holds its own request.
    await startAgent(page);
    await expect(page.locator("#stop-chat")).toBeVisible();
    await prompt(page, "please permission");
    const secondCard = page.locator("#app .permission-card").filter({ hasText: "Smoke permission" }).first();
    await expect(secondCard).toBeVisible({ timeout: 15_000 });
    await expect(attentionBadge(page)).toHaveText("2");

    await secondCard.getByRole("button", { name: "Allow", exact: true }).click();
    await expect(page.locator("#app .row.md", { hasText: "Permission: selected" })).toBeVisible();
    // The first conversation's request is still pending.
    await expect(attentionBadge(page)).toHaveText("1");
    // The accessible name is independent of the count.
    await expect(page.locator("#attention")).toHaveAttribute("aria-label", "Go to the next conversation needing input");
  } finally { await ctx.dispose(); }
});

test("a held reconnect shows the strip and gives the answer actions the disabled look", async ({ page }) => {
  const ctx: Ctx = await smokeServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const streams: WebSocketRoute[] = [];
  let held: WebSocketRoute | undefined;
  await page.routeWebSocket(/\/api\/stream$/, ws => {
    streams.push(ws);
    if (streams.length === 1) ws.connectToServer();
    else held = ws;
  });
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await prompt(page, "please permission");
    const card = page.locator("#app .permission-card").filter({ hasText: "Smoke permission" }).first();
    await expect(card).toBeVisible({ timeout: 15_000 });
    const allow = card.getByRole("button", { name: "Allow", exact: true });
    const enabledBackground = await allow.evaluate(el => getComputedStyle(el).backgroundColor);

    expect(streams).toHaveLength(1);
    await streams[0].close({ code: 1011, reason: "transient test close" });
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "reconnecting", { timeout: 1_000 });
    const strip = page.locator("[data-role='connection-strip']");
    await expect(strip).toBeVisible();
    await expect(strip).toContainText("Reconnecting…");
    // The gate marks the command controls; the refreshed action must not keep
    // its accent fill while it cannot emit.
    await expect(allow).toHaveAttribute("aria-disabled", "true");
    const disabledBackground = await allow.evaluate(el => getComputedStyle(el).backgroundColor);
    expect(disabledBackground).not.toBe(enabledBackground);

    await expect.poll(() => held !== undefined, { timeout: 5_000 }).toBe(true);
    held!.connectToServer();
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 10_000 });
    await expect(strip).toBeHidden();
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("diagnostics name the project and the conversation, not ids or scope words", async ({ page }) => {
  const ctx: Ctx = await smokeServer();
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await expect(page.locator("[data-role='composer-btn']")).toHaveText("Send");
    await clickHeaderMenu(page, "Diagnostics");
    await expect(page.locator("#diagnostics")).toBeVisible();

    const heading = page.locator("#diagnostics [data-role='diagnostic-project']").first();
    await expect(heading).toHaveText(projectBasename(ctx.project));
    const projectId = await page.locator("#app").getAttribute("data-project");
    expect(projectId).toBeTruthy();
    expect(await heading.textContent()).not.toContain(projectId!);

    // R2-1 (F19): the chat chip names the conversation; the id tail stays in
    // the tooltip, and no row repeats "Chat" / "Project-scoped" as a line.
    const sources = await page.locator("#diagnostics [data-role='diagnostic-source']")
      .evaluateAll(chips => chips.map(chip => ({ text: (chip.textContent ?? "").trim(), full: chip.getAttribute("title") ?? "" })));
    expect(sources.length).toBeGreaterThan(0);
    expect(sources.some(source => source.text.startsWith("Conversation"))).toBe(true);
    for (const source of sources) {
      if (source.text.startsWith("Conversation")) expect(source.full).toContain(source.text);
    }
    const attributions = await page.locator("#diagnostics [data-role='diagnostic-attribution']")
      .evaluateAll(rows => rows.map(row => (row.textContent ?? "").trim()));
    expect(attributions).not.toContain("Chat");
    expect(attributions).not.toContain("Project-scoped");
  } finally { await ctx.dispose(); }
});
