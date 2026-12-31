// 49-10 (D-01/D-02/D-05): real-Chromium evidence for the browser resume path —
// the stored token plus the pagehide beacon restore a refreshed tab's draft,
// partial form and viewport from the server-held tab context, and transient
// socket closes reconnect to the same context without tearing down live work.
// Real server + real stdio agent; no DOM stubs, no Mocha exit.
import { expect, type WebSocketRoute } from "@playwright/test";
import { gateStreams } from "./support/streamGate";
import { sentFrames } from "./support/frames";
import { openChat as openChatShared } from "./support/openChat";
import { test } from "./support/serverHarness";
import { expectStatusNot, statusLine, statusText } from "../support/messageBar";
import { timeline, topRowId } from "./support/readPosition";
import { composer, typePrompt, composerButton } from "./support/composer";
import { MEDIUM, LONG } from "./support/timeouts";
import {
  answerMarker,
  formCard,
  noteField,
  receivedFrames,
  resumeServer,
  rowVisible,
  type WireFrame,
} from "./support/reconnectFixture";

const DRAFT = "sentinel-draft-49";
const FORM_VALUE = "sentinel-form-49";

test("a refresh restores the server-held draft, partial form and viewport from the stored token", async ({ page }) => {
  const ctx = await resumeServer();
  const frames = sentFrames<WireFrame>(page);
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    // A long, real transcript makes the reading position meaningful.
    await typePrompt(page, "bulk: reconnect transcript");
    await expect(page.locator("#app .row.image img.image-frame")).toHaveCount(500, { timeout: 60_000 });
    await expect(composerButton(page)).toHaveText("Send", { timeout: 30_000 });
    const promptText = "please elicitation:form";
    await typePrompt(page, promptText);
    await expect(formCard(page)).toBeVisible({ timeout: 30_000 });

    // Private tab state: a pending form value, a draft and a mid-transcript
    // viewport. Both text values must stay out of sessionStorage.
    await noteField(page).fill(FORM_VALUE);
    await composer(page).fill(DRAFT);
    await timeline(page).evaluate(el => { el.scrollTop = Math.floor((el.scrollHeight - el.clientHeight) / 2); });
    // The draft reached the host (the only storage the refresh may restore from).
    await expect.poll(() => frames.some(f => f.command === "chat/draft" && f.text === DRAFT)).toBe(true);
    // Trailing scroll idle (ANCHOR_IDLE_MS 200) must reach the host. A report from
    // the end of the transcript, where the reader was before, can still come first.
    await expect.poll(() => frames.some(f => f.command === "chat/anchor" && f.pinned === false)).toBe(true);
    const anchorBefore = await topRowId(page);
    expect(anchorBefore).not.toBeNull();

    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await expect(formCard(page)).toBeVisible({ timeout: 30_000 });
    // The server-held values are what restore (D-06 refresh branch).
    await expect(composer(page)).toHaveValue(DRAFT);
    await expect(noteField(page)).toHaveValue(FORM_VALUE);
    // The same mid-transcript anchor is in view.
    await expect.poll(() => rowVisible(page, anchorBefore!)).toBe(true);
    // No duplicate echo of the submission.
    await expect(page.locator("#app [data-role='row-user']", { hasText: promptText })).toHaveCount(1);

    // The pending request is still answerable and its answer reaches the agent.
    await noteField(page).fill("after refresh");
    await formCard(page).getByRole("button", { name: "Send", exact: true }).click();
    await formCard(page).getByRole("button", { name: "Confirm", exact: true }).click();
    await expect.poll(async () => (await answerMarker(ctx)) !== undefined).toBe(true);

    // T-49-27: no private text ever entered sessionStorage.
    const stored = await page.evaluate(() => {
      const values: string[] = [];
      for (let index = 0; index < sessionStorage.length; index++) {
        const key = sessionStorage.key(index);
        if (key === null) continue;
        values.push(key, sessionStorage.getItem(key) ?? "");
      }
      return values;
    });
    expect(stored.some(value => value.includes(DRAFT) || value.includes(FORM_VALUE) || value.includes("after refresh"))).toBe(false);
    // The stored resume token is the only resume state.
    expect(stored.some(value => value.includes("schaltpult.resume"))).toBe(true);
  } finally { await ctx.dispose(); }
});

test("a refresh right after a scroll keeps the new place", async ({ page }) => {
  const ctx = await resumeServer();
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await typePrompt(page, "bulk: reconnect transcript");
    await expect(page.locator("#app .row.image img.image-frame")).toHaveCount(500, { timeout: 60_000 });
    await expect(composerButton(page)).toHaveText("Send", { timeout: 30_000 });
    // Reloads in the same task: the scroll never comes to rest.
    const loaded = page.waitForEvent("load");
    const anchorBefore = await timeline(page).evaluate(el => {
      el.scrollTop = Math.floor((el.scrollHeight - el.clientHeight) / 2);
      const top = el.getBoundingClientRect().top;
      const row = Array.from(el.querySelectorAll<HTMLElement>("[data-id]")).find(entry => entry.getBoundingClientRect().bottom > top + 1);
      location.reload();
      return row?.dataset.id ?? null;
    });
    expect(anchorBefore).not.toBeNull();
    await loaded;
    await expect(page.locator("#app .row.image img.image-frame")).toHaveCount(500, { timeout: 30_000 });
    await expect.poll(() => rowVisible(page, anchorBefore!)).toBe(true);
  } finally { await ctx.dispose(); }
});

test("a transient close reconnects to the same context without tearing down live work", async ({ page }) => {
  const ctx = await resumeServer();
  const gate = await gateStreams(page, { policy: "first-open" });
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await typePrompt(page, "please permission");
    const card = page.locator("#app [data-role='permission-card']").filter({ hasText: "Smoke permission" }).first();
    await expect(card).toBeVisible({ timeout: 15_000 });
    const chatId = await page.locator("#app .selected[data-chat-id]").first().getAttribute("data-chat-id");
    expect(chatId).toBeTruthy();
    const transcript = timeline(page);
    const rows = transcript.locator("[data-id]");
    const rowsBefore = await rows.count();
    expect(rowsBefore).toBeGreaterThan(0);

    expect(gate.streams).toHaveLength(1);
    await gate.streams[0].close({ code: 1011, reason: "transient test close" });
    // The reconnect state is set in the same task; the mount is untouched.
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "reconnecting", { timeout: 1_000 });
    await expect(transcript).toBeVisible();
    await expect(page.locator("[data-role='chat-empty']")).toBeHidden();
    expect(await rows.count()).toBe(rowsBefore);
    // The inherited receipt/selection status is cleared immediately and the
    // 250 ms debounce (pinned by the 49-05 unit suite) has not elapsed.
    expect(await statusText(page)).not.toContain("Reconnecting…");
    // One announcement, exactly, while the retry is still held.
    await expect(statusLine(page)).toHaveText("Reconnecting…", { timeout: 2_000 });
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "reconnecting");
    await gate.whenHeld(1, 5_000);
    expect(await statusText(page)).toBe("Reconnecting…");
    // Release the retry: the backoff reconnect installs the resumed snapshot.
    gate.releaseNext();
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 10_000 });
    // 49-14 (§9.1): the pending permission keeps its receipt unacknowledged.
    expect(["", "Sending…"]).toContain(await statusText(page));
    expect(gate.streams).toHaveLength(2);

    // Same chat id, same context: zero new agent spawns and zero new sessions.
    await expect(page.locator("#app .selected[data-chat-id]").first()).toHaveAttribute("data-chat-id", chatId!);
    await expect(card).toBeVisible();
    const markers = await ctx.markerLines();
    expect(markers.filter(line => line === "initialize")).toHaveLength(1);
    expect(markers.filter(line => line === "session-new")).toHaveLength(1);
    // The pending request is still answerable after the resume.
    await card.getByRole("button", { name: "Allow", exact: true }).click();
    await expect.poll(async () => (await ctx.markerLines()).some(line => line.startsWith("permission-answer:"))).toBe(true);
  } finally { await ctx.dispose(); }
});

test("an unreachable origin keeps the live view and keeps retrying (CR-06)", async ({ page }) => {
  test.setTimeout(MEDIUM);
  const ctx = await resumeServer();
  const streams: WebSocketRoute[] = [];
  let reachable = false;
  // A failing edge: every retry socket dies at once until the origin returns.
  await page.routeWebSocket(/\/api\/stream$/, ws => {
    streams.push(ws);
    if (streams.length === 1 || reachable) ws.connectToServer();
    else void ws.close({ code: 1011, reason: "origin unreachable" });
  });
  let probes = 0;
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await typePrompt(page, "please permission");
    const card = page.locator("#app [data-role='permission-card']").filter({ hasText: "Smoke permission" }).first();
    await expect(card).toBeVisible({ timeout: 15_000 });
    const transcript = timeline(page);
    const rows = transcript.locator("[data-id]");
    const rowsBefore = await rows.count();
    expect(rowsBefore).toBeGreaterThan(0);

    // A network outage: `/api/session` rejects and no socket stays up.
    await page.route("**/api/session", route => { probes += 1; return route.abort("failed"); });
    await streams[0].close({ code: 1011, reason: "network down" });
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "reconnecting", { timeout: 5_000 });
    // More probe failures than the WR-15 limit ever allowed: the episode must
    // survive them (D-05 keeps the attempts unbounded).
    await expect.poll(() => probes, { timeout: 30_000 }).toBeGreaterThanOrEqual(4);
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "reconnecting");
    // The live view was never replaced by the empty Disconnected surface.
    await expect(transcript).toBeVisible();
    await expect(page.locator("[data-role='chat-empty']")).toBeHidden();
    await expect(card).toBeVisible();
    expect(await rows.count()).toBe(rowsBefore);
    // The origin is named without ending the episode.
    await expect(statusLine(page)).toHaveText("Server unreachable — retrying…", { timeout: 10_000 });

    // The origin returns: the next retry installs the resumed snapshot.
    reachable = true;
    await page.unroute("**/api/session");
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 30_000 });
    await expect(card).toBeVisible();
    expect(await rows.count()).toBe(rowsBefore);
    await expectStatusNot(page, "Server unreachable — retrying…");
  } finally { await ctx.dispose(); }
});

test("a transient reconnect installs in place and keeps locally typed text", async ({ page }) => {
  test.setTimeout(LONG);
  const ctx = await resumeServer();
  const frames = sentFrames<WireFrame>(page);
  const received = receivedFrames(page);
  const gate = await gateStreams(page, { policy: "first-open" });
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await typePrompt(page, "please permission");
    const card = page.locator("#app [data-role='permission-card']").filter({ hasText: "Smoke permission" }).first();
    await expect(card).toBeVisible({ timeout: 15_000 });
    const chatId = await page.locator("#app .selected[data-chat-id]").first().getAttribute("data-chat-id");
    expect(chatId).toBeTruthy();
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 20_000 });

    // Node identity of the mounted transcript, not just its content.
    const mount = await page.locator("#app [data-role='chat-mount']").elementHandle();
    const transcript = await timeline(page).elementHandle();
    expect(mount).not.toBeNull();
    expect(transcript).not.toBeNull();

    // Text the host already holds.
    await composer(page).fill("before");
    await expect.poll(() => frames.some(frame => frame.command === "chat/draft" && frame.text === "before")).toBe(true);

    await gate.streams[0].close({ code: 1011, reason: "transient test close" });
    await gate.upstreams[0]?.close();
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "reconnecting", { timeout: 5_000 });
    await gate.whenHeld(1, 10_000);

    // D-06: text typed while disconnected stays in the composer.
    await composer(page).click();
    await page.keyboard.type("-after", { delay: 10 });
    await expect(composer(page)).toHaveValue("before-after");

    const receivedBefore = received.length;
    const sentBefore = frames.length;
    gate.releaseNext();
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 20_000 });
    // 49-14 (§9.1): the unanswered turn's receipt is still unacknowledged, so
    // its `Sending…` line is the one sentence a resume may leave; the
    // connection itself writes nothing (`Reconnecting…` is cleared silently).
    expect(["", "Sending…"]).toContain(await statusText(page));

    // 49-13 (§7.5): the base installs in place — the same nodes, no show-chat.
    expect(await mount!.evaluate(node => node.isConnected)).toBe(true);
    expect(await transcript!.evaluate(node => node.isConnected)).toBe(true);
    expect(received.slice(receivedBefore).filter(frame => frame.t === "view" && frame.view === "show-chat")).toEqual([]);
    await expect(page.locator("#app .selected[data-chat-id]").first()).toHaveAttribute("data-chat-id", chatId!);

    // The buffered text survives the resumed snapshot and reaches the host
    // again as one draft after the base installed.
    await expect(composer(page)).toHaveValue("before-after");
    await expect.poll(
      () => frames.slice(sentBefore).some(frame => frame.command === "chat/draft" && frame.text === "before-after"),
      { timeout: 10_000 },
    ).toBe(true);
  } finally { await ctx.dispose(); }
});
