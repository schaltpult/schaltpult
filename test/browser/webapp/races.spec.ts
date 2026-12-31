// 48-15 (TAB-04/TAB-05): real-Chromium evidence for racing root answers. Two
// tabs present one root with one pending request. Both answer inside one
// Promise.all → the agent settles exactly once, every tab shows the same
// settled audit, exactly one tab shows `Answered in another tab: <title>.`
// and that losing tab moves focus once to the composer. A form settled in one
// tab removes the other tab's controls and never carries its typed values
// into a replacement request. Real server + real ACP agent process only.
import { SMOKE_AGENT_NAME } from "../support/agents.js";
import { answeredNotice } from "../support/messageBar";
import { expect, type Page } from "@playwright/test";
import { chooseUrl, openChat, openProject, presentRoot } from "./support/openChat";
import { test } from "./support/serverHarness";
import { agentServer } from "./support/agentServer";
import { receiptServer as sharedReceiptServer } from "./support/receiptAgentServer";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";
import { composer, typePrompt, composerButton } from "./support/composer";
import { STANDARD, MEDIUM } from "./support/timeouts";
import { nextFrames, settleWindow } from "../support/waits.js";

const raceServer = () => agentServer({
  configPrefix: "acp-races-",
  projectPrefix: "acp-races-project-",
  // 43-05 seam: this evidence server advertises form+url elicitation.
  scriptArgs: ["--port", "0", "--elicit", "form,url"],
  marker: { fileName: "smoke-marker.log", envName: "SMOKE_MARKER" },
  agents: [{ key: "smoke", displayName: SMOKE_AGENT_NAME, args: [SMOKE_AGENT] }],
});

type Ctx = Awaited<ReturnType<typeof raceServer>>;

/** 51-10: the receipt agent definition with a controllable `hold` release gate. */
const receiptRaceServer = () => sharedReceiptServer({ configPrefix: "acp-races-receipt-", projectPrefix: "acp-races-receipt-project-" });

/** Frames this page SENT on the websocket (client→host command names). */
function sentFrames(page: Page): string[] {
  const frames: string[] = [];
  page.on("websocket", ws => {
    ws.on("framesent", event => {
      const payload = (event as unknown as { payload: string }).payload;
      try { frames.push((JSON.parse(payload) as { command?: string }).command ?? payload); } catch { /* ignore */ }
    });
  });
  return frames;
}

async function secondTab(context: { newPage(): Promise<Page> }, ctx: Ctx): Promise<{ page: Page; frames: string[] }> {
  const second = await context.newPage();
  // Attach before navigation: a socket opened earlier is never announced.
  const frames = sentFrames(second);
  await second.goto(chooseUrl(ctx.server.url));
  await openProject(second, ctx.server.url, ctx.project);
  return { page: second, frames };
}

/** Present the first running root from the launcher card list. */
/** Click the Allow option inside the page: no actionability wait, so a racing
 * settlement in the other tab cannot stall the gesture. */
function clickAllow(page: Page): Promise<void> {
  return page.evaluate(() => {
    const card = Array.from(document.querySelectorAll("#app [data-role='permission-card']"))
      .find(element => (element.textContent ?? "").includes("Smoke permission"));
    card?.querySelector<HTMLButtonElement>("button.opt-allow")?.click();
  });
}

test("two tabs answering one permission settle once; the loser gets the audit and one notice", async ({ page, context }) => {
  test.setTimeout(STANDARD);
  const ctx = await raceServer();
  const framesA = sentFrames(page);
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await typePrompt(page, "please permission");
    const cardA = page.locator("#app [data-role='permission-card']").filter({ hasText: "Smoke permission" }).first();
    await expect(cardA).toBeVisible();

    const { page: second, frames: framesB } = await secondTab(context, ctx);
    await presentRoot(second);
    const cardB = second.locator("#app [data-role='permission-card']").filter({ hasText: "Smoke permission" }).first();
    await expect(cardB).toBeVisible();

    // Both tabs try to answer in one turn. The settlement may reach the second
    // tab before its click runs (its control is then already disabled), so the
    // race is asserted from the agent's side: exactly one answer.
    await Promise.all([clickAllow(page), clickAllow(second)]);
    await expect.poll(async () => (await ctx.markerLines()).filter(line => line.startsWith("permission-answer:")))
      .toEqual(["permission-answer:selected"]);

    // Both tabs show the same immutable settled audit.
    for (const tab of [page, second]) {
      await expect(tab.locator("#app [data-role='row-md']", { hasText: "Permission: selected" })).toHaveCount(1);
      await expect(tab.locator("#app [data-role='permission-card']").filter({ hasText: "Smoke permission" }).first()).toBeVisible();
    }

    // Exactly one tab carries the losing-tab notice, the other none.
    await expect.poll(async () => (await answeredNotice(page).count()) + (await answeredNotice(second).count())).toBe(1);
    const loser = (await answeredNotice(page).count()) === 1 ? page : second;
    const winner = loser === page ? second : page;
    await expect(answeredNotice(loser)).toHaveText(/^Answered in another tab: .+\.$/);
    await expect(answeredNotice(winner)).toHaveCount(0);

    // Each tab answers at most once and the two together at most twice; the
    // agent marker above is the proof that exactly one answer was accepted.
    await nextFrames(page, 2);
    const answersA = framesA.filter(frame => frame === "chat/permission-answer").length;
    const answersB = framesB.filter(frame => frame === "chat/permission-answer").length;
    expect(answersA).toBeLessThanOrEqual(1);
    expect(answersB).toBeLessThanOrEqual(1);
    expect(answersA + answersB).toBeGreaterThanOrEqual(1);
    expect(answersA + answersB).toBeLessThanOrEqual(2);
  } finally { await ctx.dispose(); }
});

test("the tab whose focused option another tab settled moves focus once to the composer", async ({ page, context }) => {
  test.setTimeout(STANDARD);
  const ctx = await raceServer();
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await typePrompt(page, "please permission");
    const cardA = page.locator("#app [data-role='permission-card']").filter({ hasText: "Smoke permission" }).first();
    await expect(cardA).toBeVisible();

    // B is the foreground tab and holds focus on the option.
    const { page: second } = await secondTab(context, ctx);
    await presentRoot(second);
    await second.bringToFront();
    const cardB = second.locator("#app [data-role='permission-card']").filter({ hasText: "Smoke permission" }).first();
    const allowB = cardB.getByRole("button", { name: "Allow", exact: true });
    await allowB.focus();
    await expect(allowB).toBeFocused();

    // A settles the card from the other tab; B never answers.
    await clickAllow(page);
    await expect.poll(async () => (await ctx.markerLines()).filter(line => line.startsWith("permission-answer:")))
      .toEqual(["permission-answer:selected"]);

    // §11.1.1-4: the settled audit stays, the pending controls are gone, and
    // the focusing tab receives exactly one notice and one focus move.
    await expect(second.locator("#app [data-role='row-md']", { hasText: "Permission: selected" })).toHaveCount(1);
    await expect(answeredNotice(second)).toHaveCount(1);
    await expect(answeredNotice(second)).toHaveText(/^Answered in another tab: .+\.$/);
    // The frozen audit keeps the chosen option, disabled and marked.
    await expect(cardB.getByRole("button", { name: /Allow/ })).toBeDisabled();
    await expect(composer(second)).toBeFocused();
    await expect(answeredNotice(page)).toHaveCount(0);
  } finally { await ctx.dispose(); }
});

test("a form settled in one tab removes the other tab's controls and never carries its values", async ({ page, context }) => {
  test.setTimeout(STANDARD);
  const ctx = await raceServer();
  const framesA = sentFrames(page);
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await typePrompt(page, "elicitation:form");
    const formA = page.locator("#app [data-role='elicitation-card']").filter({ hasText: "Smoke elicitation form" }).first();
    await expect(formA).toBeVisible();

    const { page: second, frames: framesB } = await secondTab(context, ctx);
    await presentRoot(second);
    const formB = second.locator("#app [data-role='elicitation-card']").filter({ hasText: "Smoke elicitation form" }).first();
    await expect(formB).toBeVisible();

    const noteA = formA.locator("input[data-field-name='note']");
    const noteB = formB.locator("input[data-field-name='note']");
    await noteB.fill("typed-in-b");
    await noteA.fill("typed-in-a");

    // A submits; the other tab's controls disappear with the shared settle.
    await formA.getByRole("button", { name: "Send", exact: true }).click();
    await formA.getByRole("button", { name: "Confirm", exact: true }).click();
    await expect.poll(async () => (await ctx.markerLines()).filter(line => line.startsWith("elicitation-answer:")).length).toBe(1);
    const answer = JSON.parse((await ctx.markerLines()).find(line => line.startsWith("elicitation-answer:"))!.slice("elicitation-answer:".length)) as { action?: string; content?: Record<string, unknown> };
    expect(answer.action).toBe("accept");
    expect(answer.content?.note).toBe("typed-in-a");
    await expect(formB.locator("input[data-field-name='note']")).toHaveCount(0);

    // A replacement form on the same root starts clean in the other tab: no
    // value typed for the settled request is carried forward.
    await typePrompt(page, "elicitation:form");
    // The settled audit card stays in the transcript; the replacement is the newest one.
    const replacementB = second.locator("#app [data-role='elicitation-card']").filter({ hasText: "Smoke elicitation form" }).last();
    await expect(replacementB).toBeVisible();
    await expect(replacementB.locator("input[data-field-name='note']")).toHaveValue("smoke");

    // No second answer frame from either tab after settlement.
    await nextFrames(page, 2);
    expect(framesA.filter(frame => frame === "chat/elicitation-answer")).toHaveLength(1);
    expect(framesB.filter(frame => frame === "chat/elicitation-answer")).toHaveLength(0);
  } finally { await ctx.dispose(); }
});

test("R3: a T1 cancel held in transit never cancels the queued T2 turn", async ({ page }) => {
  test.setTimeout(MEDIUM);
  const ctx = await receiptRaceServer();
  // The first outgoing cancel is held in transit; every other frame flows.
  const held: { frame?: string; count: number } = { count: 0 };
  let upstream: { send(message: string): void } | undefined;
  await page.routeWebSocket(/\/api\/stream$/, ws => {
    const server = ws.connectToServer();
    upstream = server;
    ws.onMessage(message => {
      const text = typeof message === "string" ? message : "";
      let frame: { command?: string } | undefined;
      try { frame = JSON.parse(text) as { command?: string }; } catch { frame = undefined; }
      if (frame?.command === "chat/cancel-turn" && held.frame === undefined) {
        held.frame = text;
        held.count += 1;
        return; // captured for T1, forwarded only after T2 is running
      }
      server.send(message);
    });
    server.onMessage(message => ws.send(message));
  });
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await typePrompt(page, "hold one");
    await expect.poll(async () => (await ctx.markerLines()).filter(line => line.startsWith("prompt-start:")))
      .toEqual(["prompt-start:hold one"]);

    // T2 is accepted and queued behind the running T1.
    await typePrompt(page, "second");
    await expect(page.locator("[data-role='queue-preview'] .queue-text")).toHaveText(["second"]);

    // A captures T1 and the frame is held before it reaches the host.
    const stop = composerButton(page);
    await expect(stop).toContainText("Stop");
    await stop.click();
    await expect.poll(() => held.count).toBe(1);
    expect(held.frame).toContain("chat/cancel-turn");

    // Release T1: the queued T2 drains and starts while the cancel is still held.
    await ctx.release();
    await expect.poll(async () => (await ctx.markerLines()).filter(line => line.startsWith("prompt-start:")))
      .toEqual(["prompt-start:hold one", "prompt-start:second"]);

    // Forward the delayed cancel: it names the retired T1 token.
    upstream!.send(held.frame!);
    await expect(page.locator("#app [data-role='timeline']")).toContainText("Receipt smoke stream.", { timeout: 20_000 });
    await expect(page.locator("[data-role='queue-preview'] .queue-item")).toHaveCount(0);
    const lines = await ctx.markerLines();
    expect(lines.filter(line => line === "session-cancel")).toHaveLength(0);
    expect(lines.filter(line => line === "prompt-start:second")).toHaveLength(1);
  } finally { await ctx.dispose(); }
});

test("R5: tab A stops T1 while tab B enqueues T2 — one cancel, T2 waits paused until Send queued", async ({ page, context }) => {
  test.setTimeout(MEDIUM);
  const ctx = await raceServer();
  const framesA = sentFrames(page);
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await typePrompt(page, "hold this turn");
    await expect(page.locator("#app [data-role='row-md']", { hasText: "Smoke stream 2." })).toHaveCount(1);
    const { page: second, frames: framesB } = await secondTab(context, ctx);
    await presentRoot(second);

    // B enqueues T2 behind the running T1, then A stops T1.
    await typePrompt(second, "next");
    await expect(page.locator("[data-role='queue-preview'] .queue-text")).toHaveText(["next"]);
    await composerButton(page).click();
    await expect.poll(async () => (await ctx.markerLines()).filter(line => line === "session-cancel"))
      .toEqual(["session-cancel"]);
    const strip = page.locator("[data-role='queue-preview']");
    await expect(strip.locator(".queue-preview-title")).toHaveText("Queued · paused", { timeout: 10_000 });
    await settleWindow(page, 300, "a paused queue does not start the next turn");
    expect((await ctx.markerLines()).filter(line => line === "prompt-start:next")).toEqual([]);

    await strip.locator(".queue-resume").click();
    await expect.poll(async () => (await ctx.markerLines()).filter(line => line === "prompt-start:next"))
      .toEqual(["prompt-start:next"]);
    await nextFrames(page, 2);
    expect(framesA.filter(frame => frame === "chat/cancel-turn")).toHaveLength(1);
    expect(framesB.filter(frame => frame === "chat/send")).toHaveLength(1);
  } finally { await ctx.dispose(); }
});
