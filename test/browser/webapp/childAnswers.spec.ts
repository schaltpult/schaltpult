// 56-06 (SUB-06, AC-07, AM-03/AM-05, UI-SPEC §9.1-9.3, §12, §14.2): child
// answers in real Chromium against the real built server and bundle. A child
// permission, form and URL is a live card in the displayed child's transcript,
// answered once under its typed owner; a second tab racing the same answer is
// inert with the stale-action sentence; Allow all applies to permissions only;
// Escape never answers. No DOM stubs, no route interception.
import { designationFor } from "../support/copy.js";
import { expect, type Page } from "@playwright/test";
import { STALE_ACTION_COPY } from "../support/copy.js";
import { sentFrames } from "./support/frames";
import { joinChatTab } from "./support/openChat";
import { test } from "./support/serverHarness";
import { openRoot } from "./support/childPage";
import { startSubagentServer } from "./support/subagentServer";
import { typePrompt } from "./support/composer";
import { SLOW, VERY_SLOW } from "./support/timeouts";
import { nextFrames, settleWindow } from "../support/waits.js";

type WireFrame = { command?: string; childId?: string; [key: string]: unknown };

function childServer() {
  return startSubagentServer({ prefix: "acp-child-answers", release: true });
}

type Ctx = Awaited<ReturnType<typeof childServer>>;

const card = (page: Page) => page.locator("#running-region [data-role='running-card']").first();
const nextInput = (page: Page) => page.locator("#running-region [data-role='overview-next-input']");
const designation = (page: Page) => page.locator("[data-role='child-designation']");
/** Pending cards only: the shipped settled audit cards are `frozen`. */
const pendingPermission = (page: Page) => page.locator("#app [data-role='permission-card']:not([data-frozen='true'])");
const pendingElicitation = (page: Page) => page.locator("#app [data-role='elicitation-card']:not([data-frozen='true'])");
const permissionCard = (page: Page) => pendingPermission(page).filter({ hasText: "Child permission 1" }).first();
const formCard = (page: Page) => pendingElicitation(page).filter({ hasText: "Child form" }).first();
const urlCard = (page: Page) => pendingElicitation(page).filter({ hasText: "Child link" }).first();
const staleNotice = (page: Page) =>
  page.locator("[data-role='timeline'] [data-role='row-notice']").filter({ hasText: STALE_ACTION_COPY });


/** Present the single pending child owner through the shared Next control. */
async function openChildThroughNext(page: Page): Promise<void> {
  await expect(nextInput(page)).toBeVisible({ timeout: 30_000 });
  await nextInput(page).click();
  await expect(designation(page)).toBeVisible({ timeout: 20_000 });
  await expect(designation(page)).toHaveText(designationFor("Researcher"));
}

/** A second tab on the same project that presents the same root. The frame
 * listener attaches before navigation: a socket opened earlier is invisible
 * to `page.on("websocket")`. */
async function secondTab(
  context: { newPage(): Promise<Page> },
  ctx: Ctx,
  frames: WireFrame[],
  beforeLoad?: (page: Page) => Promise<void>,
): Promise<Page> {
  return joinChatTab(context, ctx, { install: beforeLoad, sentFrames: frames, closeDrawer: true });
}

test("a live child permission is answerable once in the child transcript and Escape never answers it", async ({ page }) => {
  test.setTimeout(SLOW);
  const ctx = await childServer();
  const sent = sentFrames<WireFrame>(page);
  const consoleErrors: string[] = [];
  page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
  try {
    await openRoot(page, ctx);
    await typePrompt(page, "child:permission:one");
    // One child-owned request rolls up exactly on the parent card.
    await expect(card(page).locator("[data-role='card-descendant']")).toHaveText("1 subagent needs input", { timeout: 30_000 });
    await openChildThroughNext(page);

    // The card lives in the displayed child's transcript and names its
    // host-supplied owner; the generic native literal is absent from the card.
    await expect(permissionCard(page)).toBeVisible({ timeout: 20_000 });
    await expect(permissionCard(page).getByText(designationFor("Researcher"), { exact: true })).toBeVisible();
    await expect(permissionCard(page).getByText("Requested by this subagent", { exact: true })).toHaveCount(0);
    await expect(designation(page)).toHaveText(designationFor("Researcher"));

    // Escape keeps the inherited precedence: it answers nothing and cancels
    // no work.
    await permissionCard(page).getByRole("button", { name: "Allow", exact: true }).focus();
    await page.keyboard.press("Escape");
    await settleWindow(page, 300, "Escape answers no permission");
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
    await expect(page.locator("#app [data-role='permission-card'][data-frozen='true']").filter({ hasText: "Child permission 1" })).toBeVisible();
    await expect.poll(async () => (await ctx.markerLines()).filter(line => line.startsWith("child-permission-answer:")).length).toBe(1);
    expect((await ctx.markerLines()).filter(line => line.startsWith("child-permission-answer:")))
      .toEqual(["child-permission-answer:selected"]);
    expect(consoleErrors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("the first child form input focuses once and the partial survives a reload", async ({ page }) => {
  test.setTimeout(SLOW);
  const ctx = await childServer();
  const sent = sentFrames<WireFrame>(page);
  const consoleErrors: string[] = [];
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
    await typePrompt(page, "child:form");
    await openChildThroughNext(page);
    await expect(formCard(page)).toBeVisible({ timeout: 20_000 });

    // The first form input is the one focus move of this activation.
    const note = formCard(page).locator("input[data-field-name='note']");
    await expect(note).toBeFocused();
    expect(await page.evaluate(() => (window as unknown as { __focus: { noteFocus: number } }).__focus.noteFocus)).toBe(1);

    // A live layout change never moves focus again.
    await page.setViewportSize({ width: 480, height: 900 });
    await nextFrames(page, 2);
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
    await expect(card(page).locator("[data-role='card-descendant']")).toHaveText("1 subagent needs input", { timeout: 30_000 });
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
    expect(consoleErrors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a child URL card follows the gesture flow with the child identity and is never answered by closing", async ({ page, context }) => {
  test.setTimeout(SLOW);
  const ctx = await childServer();
  const sent = sentFrames<WireFrame>(page);
  const consoleErrors: string[] = [];
  page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
  try {
    await openRoot(page, ctx);
    await typePrompt(page, "child:url");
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
    expect(consoleErrors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("two tabs racing the same child answer settle once and the loser gets the stale-action notice", async ({ page, context }) => {
  test.setTimeout(SLOW);
  const ctx = await childServer();
  const sent = sentFrames<WireFrame>(page);
  const sentSecond: WireFrame[] = [];
  const consoleErrors: string[] = [];
  page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
  try {
    await openRoot(page, ctx);
    await typePrompt(page, "child:permission:one");
    await expect(card(page).locator("[data-role='card-descendant']")).toHaveText("1 subagent needs input", { timeout: 30_000 });
    await openChildThroughNext(page);
    await expect(permissionCard(page)).toBeVisible({ timeout: 20_000 });

    // The losing tab is one whose settle frame has not arrived yet. Holding its
    // inbound frames makes that state certain instead of a matter of timing.
    let held: (string | Buffer)[] | undefined;
    let deliver: (message: string | Buffer) => void = () => {};
    const second = await secondTab(context, ctx, sentSecond, tab =>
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
    expect(consoleErrors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("Allow all answers a child permission at receipt while a child form stays explicit", async ({ page }) => {
  test.setTimeout(VERY_SLOW);
  const ctx = await childServer();
  const sent = sentFrames<WireFrame>(page);
  const consoleErrors: string[] = [];
  page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
  try {
    await openRoot(page, ctx);
    // A root permission card carries the one chat-lifetime toggle; enabling it
    // applies to the NEXT request only.
    await typePrompt(page, "child:permission:root");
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
    await typePrompt(page, "child:permission:one");
    await expect(pendingPermission(page).filter({ hasText: "Child permission 1" })).toHaveCount(0);
    await ctx.release();
    await expect.poll(async () => (await ctx.markerLines()).filter(line => line.startsWith("child-permission-answer:")).length).toBe(2);
    expect((await ctx.markerLines()).filter(line => line.startsWith("child-permission-answer:")).at(-1))
      .toBe("child-permission-answer:selected");

    // A child form under Allow all is still an explicit card.
    await typePrompt(page, "child:form");
    await openChildThroughNext(page);
    await expect(formCard(page)).toBeVisible({ timeout: 20_000 });
    expect((await ctx.markerLines()).some(line => line.startsWith("child-form-answer:"))).toBe(false);
    expect(sent.filter(frame => frame.command === "chat/elicitation-answer")).toHaveLength(0);
    // Answer explicitly so the parked turn finishes.
    await formCard(page).getByRole("button", { name: "Cancel", exact: true }).click();
    await expect.poll(() => sent.filter(frame => frame.command === "chat/elicitation-answer").length).toBe(1);
    expect(consoleErrors).toEqual([]);
  } finally { await ctx.dispose(); }
});
