// 56-06 (SUB-06, AC-07, AM-03/AM-05, UI-SPEC §9.1-9.3, §12, §14.2): child
// answers in real Chromium against the real built server and bundle. A child
// permission, form and URL is a live card in the displayed child's transcript,
// answered once under its typed owner; a second tab racing the same answer is
// inert with the stale-action sentence; Allow all applies to permissions only;
// Escape never answers. No DOM stubs, no route interception.
import { expect, type Page } from "@playwright/test";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sentFrames } from "./support/frames";
import { dismissLauncher, openChat as openChatShared, openProject } from "./support/openChat";
import { startServerWith, test } from "./support/serverHarness";
import { createMarkerReader } from "../../support/serverWaits.js";

const SUBAGENT_AGENT = join(process.cwd(), "test/browser/webapp/support/subagentSmokeAgent.ts");

/** UI-SPEC §13.3: the one stale-action sentence. */
const STALE_ACTION_COPY = "That action is no longer available for this subagent. Open an ancestor to continue.";

type WireFrame = { command?: string; childId?: string; [key: string]: unknown };

async function childServer() {
  const configDir = await mkdtemp(join(tmpdir(), "acp-child-answers-"));
  const configPath = join(configDir, "agents.json");
  const markerPath = join(configDir, "subagent-marker.log");
  const releasePath = join(configDir, "release");
  const project = await mkdtemp(join(tmpdir(), "acp-child-answers-project-"));
  await writeFile(configPath, JSON.stringify({
    smoke: {
      command: process.execPath,
      args: [SUBAGENT_AGENT],
      displayName: "Subagent Agent",
      // The fixture parks its request until the release token settles it, so a
      // test can answer from one tab and watch the other.
      env: { SUB_MARKER: markerPath, UPLOAD_MARKER: markerPath, UPLOAD_RELEASE: releasePath },
    },
  }));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  const markerLines = createMarkerReader(markerPath);
  return {
    server,
    project,
    markerLines,
    release: async (): Promise<void> => { await writeFile(releasePath, "go"); },
    dispose: () => server.dispose(),
  };
}

type Ctx = Awaited<ReturnType<typeof childServer>>;

const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");
const card = (page: Page) => page.locator("#running-region .card").first();
const nextInput = (page: Page) => page.locator("#running-region .overview-next-input");
const designation = (page: Page) => page.locator("[data-role='child-designation']");
/** Pending cards only: the shipped settled audit cards are `frozen`. */
const pendingPermission = (page: Page) => page.locator("#app .permission-card:not(.frozen)");
const pendingElicitation = (page: Page) => page.locator("#app .elicitation-card:not(.frozen)");
const permissionCard = (page: Page) => pendingPermission(page).filter({ hasText: "Child permission 1" }).first();
const formCard = (page: Page) => pendingElicitation(page).filter({ hasText: "Child form" }).first();
const urlCard = (page: Page) => pendingElicitation(page).filter({ hasText: "Child link" }).first();
const staleNotice = (page: Page) =>
  page.locator("[data-role='timeline'] .row.notice").filter({ hasText: STALE_ACTION_COPY });

async function send(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

async function openRoot(page: Page, ctx: Ctx): Promise<void> {
  await openChatShared(page, ctx.server.url, ctx.project);
  await expect(card(page).locator(".card-state")).toHaveText("Ready", { timeout: 30_000 });
}

/** Present the single pending child owner through the shared Next control. */
async function openChildThroughNext(page: Page): Promise<void> {
  await expect(nextInput(page)).toBeVisible({ timeout: 30_000 });
  await nextInput(page).click();
  await expect(designation(page)).toBeVisible({ timeout: 20_000 });
  await expect(designation(page)).toHaveText("Subagent · Researcher");
}

/** A second tab on the same project that presents the same root. The frame
 * listener attaches before navigation: a socket opened earlier is invisible
 * to `page.on("websocket")`. */
async function secondTab(
  context: { newPage(): Promise<Page> },
  ctx: Ctx,
  errors: string[],
  frames: WireFrame[],
  beforeLoad?: (page: Page) => Promise<void>,
): Promise<Page> {
  const second = await context.newPage();
  await beforeLoad?.(second);
  second.on("pageerror", error => errors.push(error.message));
  second.on("websocket", ws => {
    ws.on("framesent", event => {
      const payload = (event as unknown as { payload: string }).payload;
      try { frames.push(JSON.parse(payload) as WireFrame); } catch { /* non-JSON frame */ }
    });
  });
  await second.goto(new URL(ctx.server.url).origin);
  await openProject(second, ctx.server.url, ctx.project);
  if (await second.locator("#shell-drawer").isVisible()) await second.locator("#shell-drawer-close").click();
  await second.locator("#new-conversation").click();
  await expect(second.locator("#running-region .card")).toHaveCount(1);
  await second.locator("#running-region .card").first().locator(".card-main").click();
  await dismissLauncher(second);
  await expect(composer(second)).toBeVisible();
  return second;
}

test("a live child permission is answerable once in the child transcript and Escape never answers it", async ({ page }) => {
  test.setTimeout(240_000);
  const ctx = await childServer();
  const sent = sentFrames<WireFrame>(page);
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
  try {
    await openRoot(page, ctx);
    await send(page, "child:permission:one");
    // One child-owned request rolls up exactly on the parent card.
    await expect(card(page).locator(".card-descendant")).toHaveText("1 subagent needs input", { timeout: 30_000 });
    await openChildThroughNext(page);

    // The card lives in the displayed child's transcript and names its
    // host-supplied owner; the generic native literal is absent from the card.
    await expect(permissionCard(page)).toBeVisible({ timeout: 20_000 });
    await expect(permissionCard(page).getByText("Subagent · Researcher", { exact: true })).toBeVisible();
    await expect(permissionCard(page).getByText("Requested by this subagent", { exact: true })).toHaveCount(0);
    await expect(designation(page)).toHaveText("Subagent · Researcher");

    // Escape keeps the inherited precedence: it answers nothing and cancels
    // no work.
    await permissionCard(page).getByRole("button", { name: "Allow", exact: true }).focus();
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    await expect(permissionCard(page)).toBeVisible();
    expect(sent.filter(frame => frame.command === "chat/permission-answer")).toHaveLength(0);

    await permissionCard(page).getByRole("button", { name: "Allow", exact: true }).click();
    // Exactly one typed child answer reaches the host, carrying its child id.
    await expect.poll(() => sent.filter(frame => frame.command === "chat/permission-answer").length).toBe(1);
    const answer = sent.find(frame => frame.command === "chat/permission-answer")!;
    expect(typeof answer.childId).toBe("string");
    expect(answer.requestId).toBeDefined();

    // Removal follows the host settlement frame, and the frozen audit remains.
    await ctx.release();
    await expect(permissionCard(page)).toHaveCount(0, { timeout: 20_000 });
    await expect(page.locator("#app .permission-card.frozen").filter({ hasText: "Child permission 1" })).toBeVisible();
    await expect.poll(async () => (await ctx.markerLines()).filter(line => line.startsWith("child-permission-answer:")).length).toBe(1);
    expect((await ctx.markerLines()).filter(line => line.startsWith("child-permission-answer:")))
      .toEqual(["child-permission-answer:selected"]);
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("the first child form input focuses once and the partial survives a reload", async ({ page }) => {
  test.setTimeout(240_000);
  const ctx = await childServer();
  const sent = sentFrames<WireFrame>(page);
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
  try {
    await openRoot(page, ctx);
    await page.evaluate(() => {
      const state: { noteFocus: number } = { noteFocus: 0 };
      (window as unknown as { __focus: typeof state }).__focus = state;
      document.addEventListener("focusin", event => {
        const target = event.target as HTMLElement | null;
        if (target?.dataset?.fieldName === "note") state.noteFocus += 1;
      });
    });
    await send(page, "child:form");
    await openChildThroughNext(page);
    await expect(formCard(page)).toBeVisible({ timeout: 20_000 });

    // The first form input is the one focus move of this activation.
    const note = formCard(page).locator("input[data-field-name='note']");
    await expect(note).toBeFocused();
    expect(await page.evaluate(() => (window as unknown as { __focus: { noteFocus: number } }).__focus.noteFocus)).toBe(1);

    // A live layout change never moves focus again.
    await page.setViewportSize({ width: 480, height: 900 });
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => (window as unknown as { __focus: { noteFocus: number } }).__focus.noteFocus)).toBe(1);

    // Typed values are this tab's own partial and survive a full reload.
    await note.fill("typed note");
    await expect.poll(() => sent.filter(frame => frame.command === "chat/partial-form").length).toBeGreaterThan(0);
    expect(sent.find(frame => frame.command === "chat/partial-form")!.childId).toBeDefined();
    // Back to the desktop shell: the narrow layout moves the rail into a
    // drawer, hiding the Next-input route.
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    // The parked elicitation keeps the root turn working; the child still owns
    // the input attention.
    await expect(card(page).locator(".card-descendant")).toHaveText("1 subagent needs input", { timeout: 30_000 });
    await openChildThroughNext(page);
    await expect(formCard(page)).toBeVisible({ timeout: 20_000 });
    await expect(formCard(page).locator("input[data-field-name='note']")).toHaveValue("typed note");

    // Submit settles exactly once through the shipped review flow.
    await formCard(page).getByRole("button", { name: "Send", exact: true }).click();
    await expect.poll(() => sent.filter(frame => frame.command === "chat/elicitation-answer").length).toBe(1);
    await expect(formCard(page)).toHaveCount(0, { timeout: 20_000 });
    await expect.poll(async () => (await ctx.markerLines()).filter(line => line.startsWith("child-form-answer:")).length).toBe(1);
    expect((await ctx.markerLines()).find(line => line.startsWith("child-form-answer:")))
      .toBe('child-form-answer:{"action":"accept","content":{"note":"typed note"}}');
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a child URL card follows the gesture flow with the child identity and is never answered by closing", async ({ page, context }) => {
  test.setTimeout(240_000);
  const ctx = await childServer();
  const sent = sentFrames<WireFrame>(page);
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
  try {
    await openRoot(page, ctx);
    await send(page, "child:url");
    await openChildThroughNext(page);
    await expect(urlCard(page)).toBeVisible({ timeout: 20_000 });
    await expect(urlCard(page).locator(".url-host")).toHaveText("example.com");
    expect((await ctx.markerLines()).some(line => line.startsWith("child-url-answer:"))).toBe(false);

    const opened = context.waitForEvent("page");
    await urlCard(page).getByRole("button", { name: "Open in browser" }).click();
    const nextPage = await opened;
    await expect.poll(() => nextPage.url()).toContain("example.com/child-form");
    await nextPage.close();

    await expect.poll(() => sent.filter(frame => frame.command === "chat/url-open-result").length).toBe(1);
    const result = sent.find(frame => frame.command === "chat/url-open-result")!;
    expect(result.outcome).toBe("opened");
    expect(typeof result.childId).toBe("string");
    // The URL flow's completion is a host result, never an elicitation answer.
    expect(sent.filter(frame => frame.command === "chat/elicitation-answer")).toHaveLength(0);

    // Acceptance is the host frame; the agent's own completion follows.
    await expect.poll(async () => (await ctx.markerLines()).filter(line => line.startsWith("child-url-answer:")).length).toBe(1);
    expect((await ctx.markerLines()).find(line => line.startsWith("child-url-answer:"))).toBe('child-url-answer:{"action":"accept"}');
    await expect(urlCard(page)).toHaveCount(0, { timeout: 20_000 });
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("two tabs racing the same child answer settle once and the loser gets the stale-action notice", async ({ page, context }) => {
  test.setTimeout(240_000);
  const ctx = await childServer();
  const sent = sentFrames<WireFrame>(page);
  const sentSecond: WireFrame[] = [];
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
  try {
    await openRoot(page, ctx);
    await send(page, "child:permission:one");
    await expect(card(page).locator(".card-descendant")).toHaveText("1 subagent needs input", { timeout: 30_000 });
    await openChildThroughNext(page);
    await expect(permissionCard(page)).toBeVisible({ timeout: 20_000 });

    // The losing tab is one whose settle frame has not arrived yet. Holding its
    // inbound frames makes that state certain instead of a matter of timing.
    let held: (string | Buffer)[] | undefined;
    let deliver: (message: string | Buffer) => void = () => {};
    const second = await secondTab(context, ctx, pageErrors, sentSecond, tab =>
      tab.routeWebSocket(/\/api\/stream$/, socket => {
        deliver = message => socket.send(message);
        socket.connectToServer().onMessage(message => {
          if (held !== undefined) held.push(message);
          else deliver(message);
        });
      }));
    second.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
    await openChildThroughNext(second);
    await expect(permissionCard(second)).toBeVisible({ timeout: 20_000 });

    // Both tabs answer the same card: the first settles it, then the second
    // answers while still showing it as pending.
    held = [];
    await permissionCard(page).getByRole("button", { name: "Allow", exact: true }).click();
    await expect(permissionCard(page)).toHaveCount(0, { timeout: 20_000 });
    await permissionCard(second).getByRole("button", { name: "Allow", exact: true }).click();
    await expect.poll(() => sent.filter(frame => frame.command === "chat/permission-answer").length).toBe(1);
    await expect.poll(() => sentSecond.filter(frame => frame.command === "chat/permission-answer").length).toBe(1);

    const backlog = held;
    held = undefined;
    for (const message of backlog) deliver(message);

    // Exactly one answer reaches the agent; the other answer gets the host's
    // stale-action sentence in that tab's child transcript.
    await ctx.release();
    await expect.poll(async () => (await ctx.markerLines()).filter(line => line.startsWith("child-permission-answer:")).length).toBe(1);
    expect((await ctx.markerLines()).filter(line => line.startsWith("child-permission-answer:")))
      .toEqual(["child-permission-answer:selected"]);
    await expect(staleNotice(second)).toHaveCount(1, { timeout: 20_000 });
    await expect(staleNotice(page)).toHaveCount(0);
    // Both tabs converge on the one frozen audit — no second pending card.
    await expect(pendingPermission(page).filter({ hasText: "Child permission 1" })).toHaveCount(0);
    await expect(pendingPermission(second).filter({ hasText: "Child permission 1" })).toHaveCount(0);
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("Allow all answers a child permission at receipt while a child form stays explicit", async ({ page }) => {
  test.setTimeout(300_000);
  const ctx = await childServer();
  const sent = sentFrames<WireFrame>(page);
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
  try {
    await openRoot(page, ctx);
    // A root permission card carries the one chat-lifetime toggle; enabling it
    // applies to the NEXT request only.
    await send(page, "child:permission:root");
    const rootCard = pendingPermission(page).filter({ hasText: "Root permission" }).first();
    await expect(rootCard).toBeVisible({ timeout: 30_000 });
    const toggle = rootCard.locator(".auto-approve input[type='checkbox']");
    await expect(toggle).toBeVisible();
    await toggle.check();
    // Answer the root request explicitly so it leaves the attention set.
    await rootCard.getByRole("button", { name: "Allow", exact: true }).click();
    await ctx.release();
    await expect.poll(async () => (await ctx.markerLines()).filter(line => line.startsWith("child-permission-answer:")).length).toBe(1);

    // Allow all ON at receipt: the host answers the child permission itself,
    // so no pending card is ever posted.
    await send(page, "child:permission:one");
    await expect(pendingPermission(page).filter({ hasText: "Child permission 1" })).toHaveCount(0);
    await ctx.release();
    await expect.poll(async () => (await ctx.markerLines()).filter(line => line.startsWith("child-permission-answer:")).length).toBe(2);
    expect((await ctx.markerLines()).filter(line => line.startsWith("child-permission-answer:")).at(-1))
      .toBe("child-permission-answer:selected");

    // A child form under Allow all is still an explicit card.
    await send(page, "child:form");
    await openChildThroughNext(page);
    await expect(formCard(page)).toBeVisible({ timeout: 20_000 });
    expect((await ctx.markerLines()).some(line => line.startsWith("child-form-answer:"))).toBe(false);
    expect(sent.filter(frame => frame.command === "chat/elicitation-answer")).toHaveLength(0);
    // Answer explicitly so the parked turn finishes.
    await formCard(page).getByRole("button", { name: "Cancel", exact: true }).click();
    await expect.poll(() => sent.filter(frame => frame.command === "chat/elicitation-answer").length).toBe(1);
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  } finally { await ctx.dispose(); }
});
