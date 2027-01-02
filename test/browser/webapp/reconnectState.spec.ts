// 49-10: real-Chromium evidence for the connection state machine — inert
// commands while reconnecting, policy closes, superseded and evicted tab
// contexts, and transient local surfaces reset on reconnect.
import { expect, type Page, type WebSocketRoute } from "@playwright/test";
import { WebSocket as NodeWebSocket } from "ws";
import { gateStreams } from "./support/streamGate";
import { sentFrames } from "./support/frames";
import { chooseUrl, openChat as openChatShared } from "./support/openChat";
import { test } from "./support/serverHarness";
import { barEntry, statusLine, statusText } from "../support/messageBar";
import { timeline } from "./support/readPosition";
import { clickHeaderMenu } from "./support/headerMenu";
import { composer, typePrompt, composerButton } from "./support/composer";
import { MEDIUM, LONG } from "./support/timeouts";
import { nextFrames, settleWindow } from "../support/waits.js";
import {
  EVICTED_COPY,
  SUPERSEDED_COPY,
  commandFrames,
  resumeIdentity,
  resumeServer,
  type WireFrame,
} from "./support/reconnectFixture";

test("a reconnect makes commands inert, keeps focus and editability, and restores on live", async ({ page }) => {
  test.setTimeout(MEDIUM);
  const ctx = await resumeServer();
  const frames = sentFrames<WireFrame>(page);
  const popups: Page[] = [];
  page.context().on("page", opened => popups.push(opened));
  // A Playwright route splits the two halves of the socket: closing the page
  // side alone never detaches the server's tab context. Both are closed so the
  // reconnect really resumes (49-10 observed the same split).
  const gate = await gateStreams(page, { policy: "first-open" });
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await typePrompt(page, "please permission");
    const card = page.locator("#app [data-role='permission-card']").filter({ hasText: "Smoke permission" }).first();
    await expect(card).toBeVisible({ timeout: 15_000 });
    const send = composerButton(page);
    // The pending turn makes this control `Stop`; it is one command control either way.
    await expect(send).toBeVisible();

    // Enter the read-only state with focus already in the composer.
    await composer(page).focus();
    await gate.streams[0].close({ code: 1011, reason: "transient test close" });
    await gate.upstreams[0]?.close();
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "reconnecting", { timeout: 1_000 });
    expect(await page.evaluate(() => document.activeElement?.getAttribute("data-role"))).toBe("composer-input");

    // §7.3: aria-disabled + the inert carrier, never the disabled property.
    await expect(send).toHaveAttribute("aria-disabled", "true");
    await expect(send).toHaveAttribute("data-connection-inert", "true");
    expect(await send.evaluate(el => (el as HTMLButtonElement).disabled)).toBe(false);
    // D-06: reconnecting keeps the composer editable.
    const input = composer(page);
    await input.click();
    await page.keyboard.type("buffered", { delay: 10 });
    await expect(input).toHaveValue("buffered");
    expect(await input.evaluate((el: HTMLElement) => el.hasAttribute("readonly"))).toBe(false);

    // Every command class is inert and emits nothing.
    const before = frames.length;
    await input.press("Enter");
    await send.click({ force: true });
    await card.getByRole("button", { name: "Allow", exact: true }).click({ force: true });
    // The label switches the box too; offline neither may, or it would show a policy the host does not have.
    const autoApprove = card.locator(".auto-approve");
    await autoApprove.locator("span").click({ force: true });
    await autoApprove.locator("input").click({ force: true });
    expect(await autoApprove.locator("input").evaluate(el => (el as HTMLInputElement).checked)).toBe(false);
    await page.locator("#stop-chat").click({ force: true });
    await page.locator("#new-conversation").click({ force: true });
    await page.locator("#duplicate-tab").click({ force: true });
    await nextFrames(page, 2);
    expect(commandFrames(frames, before)).toEqual([]);
    expect(popups).toHaveLength(0);
    await expect(page.locator("[data-role='launcher']")).toBeHidden();

    // Leaving the state never moves focus. DOM focus, not a Playwright action:
    // the control is aria-disabled by contract (Playwright treats it as disabled).
    await page.evaluate(() => document.querySelector<HTMLElement>("[data-role='composer-btn']")?.focus());
    await gate.whenHeld(1, 5_000);
    gate.releaseNext();
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 10_000 });
    // 49-14 (§9.1): the pending permission keeps its receipt unacknowledged.
    expect(["", "Sending…"]).toContain(await statusText(page));
    expect(await page.evaluate(() => document.activeElement?.getAttribute("data-role"))).toBe("composer-btn");
    // Only the attributes this shell added are gone.
    expect(await send.evaluate(el => el.hasAttribute("data-connection-inert"))).toBe(false);
    expect(await send.evaluate(el => el.hasAttribute("aria-disabled"))).toBe(false);

    // The restored connection accepts the same command.
    await card.getByRole("button", { name: "Allow", exact: true }).click();
    await expect(send).toHaveText("Send", { timeout: 15_000 });
    await input.fill("after live");
    await send.click();
    await expect.poll(() => frames.some(frame => frame.command === "chat/send" && frame.text === "after live")).toBe(true);
  } finally { await ctx.dispose(); }
});

test("an authorization close goes offline and never retries", async ({ page }) => {
  const ctx = await resumeServer();
  const streams: WebSocketRoute[] = [];
  await page.routeWebSocket(/\/api\/stream$/, ws => { ws.connectToServer(); streams.push(ws); });
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    expect(streams).toHaveLength(1);
    await streams[0].close({ code: 1008, reason: "Unauthorized" });
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "offline");
    await expect(page.locator("#app")).toHaveAttribute("data-state", "unauthorized");
    await expect(statusLine(page)).toHaveText("Not authorized");
    // No backoff attempt follows a policy close.
    await settleWindow(page, 1_200, "an authorization close never retries");
    expect(streams).toHaveLength(1);
  } finally { await ctx.dispose(); }
});

test("a second connection supersedes this tab: the facts stay, every command is inert and the copy wraps", async ({ page }) => {
  test.setTimeout(MEDIUM);
  const ctx = await resumeServer();
  const frames = sentFrames<WireFrame>(page);
  const gate = await gateStreams(page, { policy: "first-open" });
  const other = await page.context().newPage();
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await typePrompt(page, "please permission");
    const card = page.locator("#app [data-role='permission-card']").filter({ hasText: "Smoke permission" }).first();
    await expect(card).toBeVisible({ timeout: 15_000 });
    const chatId = await page.locator("#app .selected[data-chat-id]").first().getAttribute("data-chat-id");
    expect(chatId).toBeTruthy();
    const rowsBefore = await timeline(page).locator("[data-id]").count();
    expect(rowsBefore).toBeGreaterThan(0);
    await composer(page).fill("draft kept by the fenced tab");
    const { projectId, token } = await resumeIdentity(page);

    // The pagehide mark makes the token resumable while this owner is live.
    const beacon = await page.evaluate(async ({ projectId, token }) => {
      const response = await fetch("/api/tab/pagehide", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, token }),
      });
      return response.status;
    }, { projectId, token });
    expect(beacon).toBe(204);

    // A second document of the same tab context (a real takeover, not a Duplicate).
    await other.addInitScript((hint: { projectId: string; canonicalDir: string; chatId: string; token: string }) => {
      try {
        sessionStorage.setItem("schaltpult.resume", JSON.stringify([{ projectId: hint.projectId, token: hint.token }]));
        sessionStorage.setItem("schaltpult.lastProject", JSON.stringify({ projectId: hint.projectId, canonicalDir: hint.canonicalDir }));
        sessionStorage.setItem("schaltpult.lastChat", JSON.stringify({ projectId: hint.projectId, canonicalDir: hint.canonicalDir, chatId: hint.chatId }));
      } catch { /* storage is a hint */ }
    }, { projectId, canonicalDir: ctx.project, chatId: chatId!, token });
    // A bootstrap-token fragment is a fresh first connection by definition (41-06);
    // this document is a returning tab and must resume, so the fragment is dropped.
    await other.goto(chooseUrl(ctx.server.url.split("#")[0]));

    await expect(page.locator("#app")).toHaveAttribute("data-connection", "superseded", { timeout: 20_000 });
    await expect(statusLine(page)).toHaveText(SUPERSEDED_COPY);
    // Facts the fenced tab keeps: transcript, selection, pending request, draft.
    expect(await timeline(page).locator("[data-id]").count()).toBe(rowsBefore);
    await expect(page.locator("#app .selected[data-chat-id]").first()).toHaveAttribute("data-chat-id", chatId!);
    await expect(card).toBeVisible();
    await expect(composer(page)).toHaveValue("draft kept by the fenced tab");
    // The composer freezes but stays selectable; focus never moves.
    await expect(composer(page)).toHaveAttribute("readonly", "");
    await expect(composer(page)).toHaveAttribute("aria-readonly", "true");
    // Every command control is inert here too.
    const send = composerButton(page);
    await expect(send).toHaveAttribute("data-connection-inert", "true");

    // Activation emits nothing.
    const before = frames.length;
    await composer(page).press("Enter");
    await send.click({ force: true });
    await card.getByRole("button", { name: "Allow", exact: true }).click({ force: true });
    await nextFrames(page, 2);
    expect(commandFrames(frames, before)).toEqual([]);

    // A later transport close changes nothing: no retry, no Reconnecting…/Disconnected.
    const streamsBefore = gate.streams.length;
    await gate.streams[0].close({ code: 1011, reason: "later close" });
    await gate.upstreams[0]?.close();
    await settleWindow(page, 1_500, "a superseded tab never reconnects");
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "superseded");
    await expect(statusLine(page)).toHaveText(SUPERSEDED_COPY);
    expect(gate.streams).toHaveLength(streamsBefore);
    expect(await statusText(page)).not.toContain("Reconnecting…");

    // 2D (was 52-WR-03's full-width second head row): the persistent sentence is
    // the one bar's line along the bottom edge. It stays one ellipsized row that
    // spans the window and never forces horizontal scrolling; the whole sentence
    // is reachable in the open list.
    for (const width of [240, 320, 375, 480, 600, 601, 700, 800, 900, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth === window.innerWidth)).toBe(true);
      const geometry = await page.evaluate(() => {
        const bar = document.querySelector<HTMLElement>("[data-role='message-bar']");
        const text = bar?.querySelector<HTMLElement>("[data-role='mbar-line'] [data-role='mbar-text']:not([data-role='mbar-quiet'])");
        const head = document.getElementById("chat-region-head");
        const tabBar = document.getElementById("shell-strip-nav");
        if (bar === null || text === null || text === undefined || head === null) return null;
        const style = getComputedStyle(text);
        return {
          whiteSpace: style.whiteSpace,
          overflow: style.textOverflow,
          barWidth: bar.offsetWidth,
          appWidth: window.innerWidth,
          barBottom: Math.round(bar.getBoundingClientRect().bottom),
          viewport: window.innerHeight,
          tabTop: tabBar === null ? null : Math.round(tabBar.getBoundingClientRect().top),
          tabPosition: tabBar === null ? null : getComputedStyle(tabBar).position,
          headClipped: head.scrollWidth > head.clientWidth + 1,
        };
      });
      expect(geometry, `bar geometry at ${width}`).not.toBeNull();
      expect(geometry!.whiteSpace, `white-space at ${width}`).toBe("nowrap");
      expect(geometry!.overflow, `text-overflow at ${width}`).toBe("ellipsis");
      expect(geometry!.headClipped, `head clipped at ${width}`).toBe(false);
      expect(Math.abs(geometry!.barWidth - geometry!.appWidth), `full-width bar at ${width}`).toBeLessThanOrEqual(1);
      if (width <= 600) {
        // Round 3 mobile: the fixed tab bar owns the bottom edge and the
        // message bar ends exactly above it.
        expect(geometry!.tabPosition, `fixed tab bar at ${width}`).toBe("fixed");
        expect(geometry!.barBottom, `bar sits above the tab bar at ${width}`).toBe(geometry!.tabTop);
      } else {
        expect(geometry!.barBottom, `bar sits on the bottom edge at ${width}`).toBe(geometry!.viewport);
      }
    }
    await expect((await barEntry(page, SUPERSEDED_COPY))).toBeVisible();
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 1440, height: 800 });
  } finally { await other.close(); await ctx.dispose(); }
});

test("an evicted tab context returns fresh and says so exactly once", async ({ page }) => {
  test.setTimeout(LONG);
  const ctx = await resumeServer();
  const frames = sentFrames<WireFrame>(page);
  const gate = await gateStreams(page, { policy: "first-open" });
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 20_000 });
    const { projectId } = await resumeIdentity(page);
    const cookies = await page.context().cookies();
    const session = cookies.find(cookie => cookie.name.startsWith("schaltpult_session_"));
    expect(session).toBeTruthy();
    const origin = new URL(ctx.server.url).origin;
    const streamUrl = `${origin.replace(/^http/, "ws")}/api/stream`;

    // Drop this tab's socket and hold the retry so the context stays detached.
    await gate.streams[0].close({ code: 1011, reason: "eviction setup" });
    await gate.upstreams[0]?.close();
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "reconnecting", { timeout: 5_000 });
    await gate.whenHeld(1, 10_000);

    // 32 other detached contexts fill the per-project cap; the least recently
    // detached (this tab's) is evicted.
    const raw: NodeWebSocket[] = [];
    try {
      for (let index = 0; index < 32; index++) {
        const socket = new NodeWebSocket(streamUrl, {
          headers: { Cookie: `${session!.name}=${session!.value}`, Origin: origin, "Sec-Fetch-Site": "same-origin" },
        });
        raw.push(socket);
        await new Promise<void>((resolve, reject) => {
          socket.once("open", () => resolve());
          socket.once("error", reject);
        });
        const answered = new Promise<void>(resolve => {
          socket.on("message", data => {
            try {
              if ((JSON.parse(String(data)) as { t?: unknown }).t === "tab/resume") resolve();
            } catch { /* non-JSON frame */ }
          });
        });
        socket.send(JSON.stringify({ command: "webview/ready", projectId }));
        await answered;
        await new Promise<void>(resolve => { socket.once("close", () => resolve()); socket.close(); });
      }
    } finally {
      for (const socket of raw) socket.terminate();
    }

    const before = frames.length;
    gate.releaseNext();
    await expect(statusLine(page)).toHaveText(EVICTED_COPY, { timeout: 30_000 });
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 30_000 });
    // One notice; the fresh surface renders behind it.
    await settleWindow(page, 800, "an evicted tab keeps its one notice and a fresh surface");
    await expect(statusLine(page)).toHaveText(EVICTED_COPY);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    expect(await page.locator("#app [data-role='row-user']").count()).toBe(0);
    expect(commandFrames(frames, before)).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a reconnect resets the transient local surfaces without intents", async ({ page }) => {
  test.setTimeout(LONG);
  const ctx = await resumeServer();
  const frames = sentFrames<WireFrame>(page);
  const gate = await gateStreams(page, { policy: "first-open" });
  /** Drop the current socket, hold the retry and return the held route. */
  async function dropAndHold(): Promise<{ from: number }> {
    const index = gate.streams.length - 1;
    const from = frames.length;
    await gate.streams[index].close({ code: 1011, reason: "transient test close" });
    await gate.upstreams[index]?.close();
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "reconnecting", { timeout: 5_000 });
    await gate.whenHeld(1, 5_000);
    return { from };
  }
  async function release(): Promise<void> {
    gate.releaseNext();
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 20_000 });
  }
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 20_000 });

    // 1. An open launcher closes; focus returns to New chat.
    await page.locator("#new-conversation").click();
    await expect(page.locator("[data-role='launcher']")).toBeVisible();
    // Stage 6.2: the launcher's visible choice is the checked card; the select
    // is visually hidden and only carries the value.
    await expect(page.locator('[data-role="launcher-agents"] [role="radio"][aria-checked="true"]')).toBeFocused();
    const launcherEpisode = await dropAndHold();
    await expect(page.locator("[data-role='launcher']")).toBeHidden();
    await expect(page.locator("#new-conversation")).toBeFocused();
    expect(commandFrames(frames, launcherEpisode.from)).toEqual([]);
    await release();

    // 2. An inline stop/removal confirmation closes with no stop intent;
    //    focus returns to the control that opened it.
    await composer(page).fill("draft kept for the stop confirmation");
    await page.locator("#app [data-role='card-menu']").first().click();
    await page.getByRole("menuitem", { name: "Stop and close chat", exact: true }).click();
    await expect(page.locator("#stop-decision")).toBeVisible({ timeout: 10_000 });
    const stopEpisode = await dropAndHold();
    await expect(page.locator("#stop-decision")).toBeHidden();
    await expect(page.locator("#app [data-role='card-menu']").first()).toBeFocused();
    expect(commandFrames(frames, stopEpisode.from)).toEqual([]);
    await release();

    // 3. An open settings drawer closes; focus returns to its menu button. The
    //    Projects drawer is local and stays.
    await clickHeaderMenu(page, "Settings");
    await expect(page.locator("#shell-drawer")).toBeVisible();
    const drawerEpisode = await dropAndHold();
    await expect(page.locator("#shell-drawer")).toBeHidden();
    await expect(page.locator("#header-more")).toBeFocused();
    expect(commandFrames(frames, drawerEpisode.from)).toEqual([]);
    await release();
    await page.locator("#projects-toggle").click();
    await expect(page.locator("#shell-drawer")).toBeVisible();
    const projectsEpisode = await dropAndHold();
    await expect(page.locator("#shell-drawer")).toBeVisible();
    expect(commandFrames(frames, projectsEpisode.from)).toEqual([]);
    await release();
    await page.locator("#shell-drawer-close").click();
    await expect(page.locator("#shell-drawer")).toBeHidden();

    // 4. An unanswered consent surface stays installed; its Accept is inert
    //    until the connection is live again.
    await page.locator("#new-conversation").click();
    await expect(page.locator("#launcher-agent")).toBeVisible();
    await page.locator("#launcher-agent").selectOption("smoke2");
    await expect(page.locator("#launcher-start")).toBeEnabled();
    await page.locator("#launcher-start").click();
    const accept = page.locator("#app .consent .btn-primary");
    await expect(accept).toBeVisible({ timeout: 30_000 });
    await expect(accept).toHaveText("Accept");
    const consentEpisode = await dropAndHold();
    await expect(accept).toBeVisible();
    await expect(accept).toHaveAttribute("data-connection-inert", "true");
    await accept.click({ force: true });
    await nextFrames(page, 2);
    expect(commandFrames(frames, consentEpisode.from)).toEqual([]);
    await release();
    await expect(accept).not.toHaveAttribute("data-connection-inert", "true");
    await accept.click();
    await expect.poll(() => frames.slice(consentEpisode.from).some(frame => frame.command === "consent/accept")).toBe(true);
  } finally { await ctx.dispose(); }
});
