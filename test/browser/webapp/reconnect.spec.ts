// 49-10 (D-01/D-02/D-05): real-Chromium evidence for the browser resume path —
// the stored token plus the pagehide beacon restore a refreshed tab's draft,
// partial form and viewport from the server-held tab context, and a transient
// socket close reconnects to the same context without tearing down live work.
// Real server + real stdio agent; no DOM stubs, no Mocha exit.
import { expect, type Page, type WebSocketRoute } from "@playwright/test";
import { receivedFrames as sharedReceivedFrames, sentFrames } from "./support/frames";
import { openChat as openChatShared } from "./support/openChat";
import { mkdtemp, writeFile, readFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServerWith, test } from "./support/serverHarness";
import { WebSocket as NodeWebSocket } from "ws";
import { barEntry, expectStatusNot, statusGlyph, statusLine, statusText } from "../support/messageBar";
import { timeline, topRowId } from "./support/readPosition";
import { createMarkerReader } from "../../support/serverWaits.js";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";
import { clickHeaderMenu } from "./support/headerMenu";


const DRAFT = "sentinel-draft-49";
const FORM_VALUE = "sentinel-form-49";

async function resumeServer() {
  const configDir = await mkdtemp(join(tmpdir(), "acp-reconnect-"));
  const configPath = join(configDir, "agents.json");
  const markerPath = join(configDir, "smoke-marker.log");
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  await writeFile(configPath, JSON.stringify({
    smoke: {
      command: process.execPath,
      args: [SMOKE_AGENT],
      displayName: "Smoke Agent",
      env: { SMOKE_MARKER: markerPath },
    },
    // 49-12: a never-granted agent definition so a consent surface can stay unanswered.
    smoke2: {
      command: process.execPath,
      args: [SMOKE_AGENT],
      displayName: "Smoke Agent Two",
      env: { SMOKE_MARKER: markerPath },
    },
  }));
  // The form capability is the 43-05 construction seam; the shipped literal
  // is the same for the real browser.
  const server = await startServerWith({
    env: { SCHALTPULT_CONFIG: configPath },
    scriptArgs: ["--port", "0", "--elicit", "form"],
  });
  const markerLines = createMarkerReader(markerPath);
  return { server, project, markerLines, dispose: () => server.dispose() };
}

type Ctx = Awaited<ReturnType<typeof resumeServer>>;
type WireFrame = { command?: string; [key: string]: unknown };

const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");
const formCard = (page: Page) => page.locator("#app .elicitation-card").filter({ hasText: "Smoke elicitation form" }).first();
const noteField = (page: Page) => formCard(page).locator("input[data-field-name='note']");

async function prompt(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

/** Commands a non-live tab must never emit (UI-SPEC §7.3). */
const COMMAND_COMMANDS = new Set([
  "chat/send",
  "chat/draft",
  "chat/permission-answer",
  "chat/elicitation-answer",
  "chat/stop",
  "chat/close-stop",
  "chat/close-keep",
  "chat/cancel-turn",
  "overview/activate",
  "overview/close-request",
  "consent/accept",
  "tab/duplicate",
  "receipt/restore",
]);

function commandFrames(frames: WireFrame[], from: number): string[] {
  return frames.slice(from)
    .map(frame => frame.command)
    .filter((command): command is string => typeof command === "string" && COMMAND_COMMANDS.has(command));
}

async function rowVisible(page: Page, id: string): Promise<boolean> {
  return timeline(page).evaluate((el, itemId) => {
    const row = el.querySelector(`[data-id="${CSS.escape(itemId)}"]`);
    if (row === null) return false;
    const box = row.getBoundingClientRect();
    const view = el.getBoundingClientRect();
    return box.bottom > view.top + 1 && box.top < view.bottom - 1;
  }, id);
}

async function answerMarker(ctx: Ctx): Promise<Record<string, unknown> | undefined> {
  const line = (await ctx.markerLines()).find(l => l.startsWith("elicitation-answer:"));
  if (line === undefined) return undefined;
  return JSON.parse(line.slice("elicitation-answer:".length)) as Record<string, unknown>;
}

test("a refresh restores the server-held draft, partial form and viewport from the stored token", async ({ page }) => {
  const ctx = await resumeServer();
  const frames = sentFrames<WireFrame>(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    // A long, real transcript makes the reading position meaningful.
    await prompt(page, "bulk: reconnect transcript");
    await expect(page.locator("#app .row.image img.image-frame")).toHaveCount(500, { timeout: 60_000 });
    await expect(page.locator("[data-role='composer-btn']")).toHaveText("Send", { timeout: 30_000 });
    const promptText = "please elicitation:form";
    await prompt(page, promptText);
    await expect(formCard(page)).toBeVisible({ timeout: 30_000 });

    // Private tab state: a pending form value, a draft and a mid-transcript
    // viewport. Both text values must stay out of sessionStorage.
    await noteField(page).fill(FORM_VALUE);
    await composer(page).fill(DRAFT);
    await timeline(page).evaluate(el => { el.scrollTop = Math.floor((el.scrollHeight - el.clientHeight) / 2); });
    // The draft reached the host (the only storage the refresh may restore from).
    await expect.poll(() => frames.some(f => f.command === "chat/draft" && f.text === DRAFT)).toBe(true);
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    // Trailing scroll idle (ANCHOR_IDLE_MS 200) must reach the host.
    await page.waitForTimeout(500);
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
    await expect(page.locator("#app .row.user", { hasText: promptText })).toHaveCount(1);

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
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a transient close reconnects to the same context without tearing down live work", async ({ page }) => {
  const ctx = await resumeServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const streams: WebSocketRoute[] = [];
  let held: WebSocketRoute | undefined;
  // A transparent proxy: the first stream reaches the real server and can be
  // closed from the page side. The retry is held at the edge so the 250 ms
  // reconnect announcement is observable instead of blinking in one tick.
  await page.routeWebSocket(/\/api\/stream$/, ws => {
    streams.push(ws);
    if (streams.length === 1) ws.connectToServer();
    else held = ws;
  });
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await prompt(page, "please permission");
    const card = page.locator("#app .permission-card").filter({ hasText: "Smoke permission" }).first();
    await expect(card).toBeVisible({ timeout: 15_000 });
    const chatId = await page.locator("#app .selected[data-chat-id]").first().getAttribute("data-chat-id");
    expect(chatId).toBeTruthy();
    const transcript = timeline(page);
    const rows = transcript.locator("[data-id]");
    const rowsBefore = await rows.count();
    expect(rowsBefore).toBeGreaterThan(0);

    expect(streams).toHaveLength(1);
    await streams[0].close({ code: 1011, reason: "transient test close" });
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
    await expect.poll(() => held !== undefined, { timeout: 5_000 }).toBe(true);
    expect(await statusText(page)).toBe("Reconnecting…");
    // Release the retry: the backoff reconnect installs the resumed snapshot.
    held!.connectToServer();
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 10_000 });
    // 49-14 (§9.1): the pending permission keeps its receipt unacknowledged.
    expect(["", "Sending…"]).toContain(await statusText(page));
    expect(streams).toHaveLength(2);

    // Same chat id, same context: zero new agent spawns and zero new sessions.
    await expect(page.locator("#app .selected[data-chat-id]").first()).toHaveAttribute("data-chat-id", chatId!);
    await expect(card).toBeVisible();
    const markers = await ctx.markerLines();
    expect(markers.filter(line => line === "initialize")).toHaveLength(1);
    expect(markers.filter(line => line === "session-new")).toHaveLength(1);
    // The pending request is still answerable after the resume.
    await card.getByRole("button", { name: "Allow", exact: true }).click();
    await expect.poll(async () => (await ctx.markerLines()).some(line => line.startsWith("permission-answer:"))).toBe(true);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

const receivedFrames = (page: Page): WireFrame[] => sharedReceivedFrames<WireFrame>(page);

test("an unreachable origin keeps the live view and keeps retrying (CR-06)", async ({ page }) => {
  test.setTimeout(120_000);
  const ctx = await resumeServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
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
    await prompt(page, "please permission");
    const card = page.locator("#app .permission-card").filter({ hasText: "Smoke permission" }).first();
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
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a transient reconnect installs in place and keeps locally typed text", async ({ page }) => {
  test.setTimeout(180_000);
  const ctx = await resumeServer();
  const frames = sentFrames<WireFrame>(page);
  const received = receivedFrames(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const streams: WebSocketRoute[] = [];
  const upstreams: WebSocketRoute[] = [];
  let held: WebSocketRoute | undefined;
  await page.routeWebSocket(/\/api\/stream$/, ws => {
    streams.push(ws);
    if (streams.length === 1) upstreams.push(ws.connectToServer());
    else held = ws;
  });
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await prompt(page, "please permission");
    const card = page.locator("#app .permission-card").filter({ hasText: "Smoke permission" }).first();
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

    await streams[0].close({ code: 1011, reason: "transient test close" });
    await upstreams[0]?.close();
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "reconnecting", { timeout: 5_000 });
    await expect.poll(() => held !== undefined, { timeout: 10_000 }).toBe(true);

    // D-06: text typed while disconnected stays in the composer.
    await composer(page).click();
    await page.keyboard.type("-after", { delay: 10 });
    await expect(composer(page)).toHaveValue("before-after");

    const receivedBefore = received.length;
    const sentBefore = frames.length;
    held!.connectToServer();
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
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

const STALE_COPY = "This conversation could not be refreshed. Reload the page to continue.";

const parseFrame = (message: string | Buffer): WireFrame | undefined => {
  try {
    const value = JSON.parse(message.toString()) as unknown;
    return value !== null && typeof value === "object" ? (value as WireFrame) : undefined;
  } catch { return undefined; }
};

/** A root timeline append (the only op carrying a stable row id). */
const isRootAppend = (frame: WireFrame): boolean => {
  if (frame.t !== "op" || frame.childId !== undefined) return false;
  const op = frame.op as { kind?: unknown; item?: { id?: unknown } } | undefined;
  return op?.kind === "append" && typeof op.item?.id === "string";
};

type ProxyRules = {
  /** Withhold a server frame from the page. */
  drop?: (frame: WireFrame) => boolean;
  /** Deliver a server frame to the page twice. */
  duplicate?: (frame: WireFrame) => boolean;
  /** Answer a page command here instead of forwarding it upstream. */
  answer?: (frame: WireFrame) => Record<string, unknown>[] | undefined;
};

/** Full-duplex proxy: every frame crosses the edge unless a rule stops,
 * doubles or replaces it. */
async function proxyStream(page: Page, rules: ProxyRules): Promise<void> {
  await page.routeWebSocket(/\/api\/stream$/, ws => {
    const server = ws.connectToServer();
    ws.onMessage(message => {
      const frame = parseFrame(message);
      const answers = frame === undefined ? undefined : rules.answer?.(frame);
      if (answers !== undefined) {
        for (const answer of answers) ws.send(JSON.stringify(answer));
        return;
      }
      server.send(message);
    });
    server.onMessage(message => {
      const frame = parseFrame(message);
      if (frame !== undefined && rules.drop?.(frame) === true) return;
      ws.send(message);
      if (frame !== undefined && rules.duplicate?.(frame) === true) ws.send(message);
    });
  });
}

test("a duplicated root op renders once", async ({ page }) => {
  test.setTimeout(120_000);
  const ctx = await resumeServer();
  const frames = sentFrames<WireFrame>(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  let duplicatedId: string | undefined;
  let armed = false;
  let doubled = false;
  await proxyStream(page, {
    duplicate: frame => {
      if (!armed || doubled || !isRootAppend(frame)) return false;
      doubled = true;
      duplicatedId = (frame.op as { item: { id: string } }).item.id;
      return true;
    },
  });
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(composer(page)).toBeEnabled({ timeout: 30_000 });
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 30_000 });
    armed = true;
    await prompt(page, "hello duplication");
    await expect.poll(() => doubled, { timeout: 30_000 }).toBe(true);
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live");
    // The duplicate carried an already-applied revision: exactly one row.
    const rows = await timeline(page).evaluate((el, id) =>
      el.querySelectorAll(`[data-id="${CSS.escape(id)}"]`).length, duplicatedId!);
    expect(rows).toBe(1);
    expect(frames.some(frame => frame.command === "chat/resync")).toBe(false);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a revision gap asks for one silent resync and joins the rows", async ({ page }) => {
  test.setTimeout(120_000);
  const ctx = await resumeServer();
  const frames = sentFrames<WireFrame>(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  let armed = false;
  let withheld = false;
  await proxyStream(page, {
    drop: frame => {
      if (!armed || withheld || !isRootAppend(frame)) return false;
      withheld = true;
      return true;
    },
  });
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(composer(page)).toBeEnabled({ timeout: 30_000 });
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 30_000 });
    armed = true;
    await prompt(page, "please gap");
    await expect.poll(() => withheld, { timeout: 30_000 }).toBe(true);
    await expect.poll(
      () => frames.filter(frame => frame.command === "chat/resync").length,
      { timeout: 30_000 },
    ).toBe(1);
    const resync = frames.find(frame => frame.command === "chat/resync")!;
    expect(typeof resync.projectId).toBe("string");
    expect(typeof resync.chatId).toBe("string");
    // Silent: no resync sentence, no spinner, no focus change. 49-14 (§9.1)
    // lets the still-in-flight submission's receipt line stand here.
    expect(["", "Sending…"]).toContain(await statusText(page));
    // The resync snapshot restores the withheld content exactly once.
    await expect(timeline(page)).toContainText("Smoke stream 1.");
    await expect(timeline(page)).toContainText("Smoke stream 2.");
    expect(await page.locator("#app .row.user").count()).toBe(1);
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live");
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a failed resync goes stale, read-only, and a reload recovers", async ({ page }) => {
  test.setTimeout(120_000);
  const ctx = await resumeServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  // The launch stream can carry a root op before the chat is presented; the
  // withdrawal starts only once this test owns the live view.
  let armed = false;
  let withheld = false;
  await proxyStream(page, {
    drop: frame => {
      if (!armed || withheld || !isRootAppend(frame)) return false;
      withheld = true;
      return true;
    },
    answer: frame => armed && frame.command === "chat/resync"
      ? [
          { t: "resync-failed", chatId: frame.chatId },
          // The host raises the stale sentence from its center (4C); this
          // proxy stands in for that host, so it answers with both frames.
          {
            t: "message/set",
            message: {
              key: "tab:proxy",
              code: "tab.stale",
              scope: { kind: "app" },
              severity: "error",
              lifetime: "sticky",
              text: STALE_COPY,
              dismissible: false,
              needsAction: true,
              createdAt: 1,
            },
          },
        ]
      : undefined,
  });
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(composer(page)).toBeEnabled({ timeout: 30_000 });
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 30_000 });
    armed = true;
    await prompt(page, "please stale");
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "stale", { timeout: 30_000 });
    const status = statusLine(page);
    await expect(status).toHaveText(STALE_COPY);
    await expect(statusGlyph(page)).toHaveAttribute("data-severity", "error");
    // The last view stays; it is read-only, and reload is the only recovery.
    await expect(timeline(page)).toBeVisible();
    expect(await timeline(page).locator("[data-id]").count()).toBeGreaterThan(0);
    await expect(composer(page)).toHaveAttribute("readonly", "");
    await expect(page.locator("[data-role='composer-btn']")).toHaveAttribute("data-connection-inert", "true");
    // 57-12: the stale view offers no recovery control in the Chat region. The
    // Agents region legitimately carries its own per-agent "Refresh Sessions"
    // icon buttons since the history listing shipped (57-05); they are not a
    // recovery path for this chat, so the check is scoped to the chat region.
    expect(await page.locator("#chat-region").getByRole("button", { name: /retry|refresh/i }).count()).toBe(0);

    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 30_000 });
    // 49-14 (§9.1): the stale sentence is gone; a still-in-flight submission
    // may leave its receipt line, which is the only allowed sentence here.
    expect(["", "Sending…"]).toContain(await statusText(page));
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a reconnect makes commands inert, keeps focus and editability, and restores on live", async ({ page }) => {
  test.setTimeout(120_000);
  const ctx = await resumeServer();
  const frames = sentFrames<WireFrame>(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const streams: WebSocketRoute[] = [];
  const upstreams: WebSocketRoute[] = [];
  let held: WebSocketRoute | undefined;
  const popups: Page[] = [];
  page.context().on("page", opened => popups.push(opened));
  // A Playwright route splits the two halves of the socket: closing the page
  // side alone never detaches the server's tab context. Both are closed so the
  // reconnect really resumes (49-10 observed the same split).
  await page.routeWebSocket(/\/api\/stream$/, ws => {
    streams.push(ws);
    if (streams.length === 1) upstreams.push(ws.connectToServer());
    else held = ws;
  });
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await prompt(page, "please permission");
    const card = page.locator("#app .permission-card").filter({ hasText: "Smoke permission" }).first();
    await expect(card).toBeVisible({ timeout: 15_000 });
    const send = page.locator("[data-role='composer-btn']");
    // The pending turn makes this control `Stop`; it is one command control either way.
    await expect(send).toBeVisible();

    // Enter the read-only state with focus already in the composer.
    await composer(page).focus();
    await streams[0].close({ code: 1011, reason: "transient test close" });
    await upstreams[0]?.close();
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
    await page.waitForTimeout(300);
    expect(commandFrames(frames, before)).toEqual([]);
    expect(popups).toHaveLength(0);
    await expect(page.locator("[data-role='launcher']")).toBeHidden();

    // Leaving the state never moves focus. DOM focus, not a Playwright action:
    // the control is aria-disabled by contract (Playwright treats it as disabled).
    await page.evaluate(() => document.querySelector<HTMLElement>("[data-role='composer-btn']")?.focus());
    await expect.poll(() => held !== undefined, { timeout: 5_000 }).toBe(true);
    held!.connectToServer();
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
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("an authorization close goes offline and never retries", async ({ page }) => {
  const ctx = await resumeServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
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
    await page.waitForTimeout(1_200);
    expect(streams).toHaveLength(1);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

const SUPERSEDED_COPY = "Read-only: a newer connection took over this tab.";
const EVICTED_COPY = "This tab's saved context was released. The view starts fresh.";

/** This document's stored resume token and bound project, in memory only. */
async function resumeIdentity(page: Page): Promise<{ projectId: string; token: string }> {
  const identity = await page.evaluate(() => {
    const projectId = document.getElementById("app")?.getAttribute("data-project") ?? "";
    let token = "";
    try {
      const parsed: unknown = JSON.parse(sessionStorage.getItem("schaltpult.resume") ?? "[]");
      if (Array.isArray(parsed)) {
        const entry = parsed.find(item => typeof item === "object" && item !== null && (item as { projectId?: unknown }).projectId === projectId);
        const value = (entry as { token?: unknown } | undefined)?.token;
        if (typeof value === "string") token = value;
      }
    } catch { /* storage is a hint */ }
    return { projectId, token };
  });
  expect(identity.projectId).not.toBe("");
  expect(identity.token).not.toBe("");
  return identity;
}

test("a second connection supersedes this tab: the facts stay, every command is inert and the copy wraps", async ({ page }) => {
  test.setTimeout(120_000);
  const ctx = await resumeServer();
  const frames = sentFrames<WireFrame>(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const streams: WebSocketRoute[] = [];
  const upstreams: WebSocketRoute[] = [];
  let held: WebSocketRoute | undefined;
  await page.routeWebSocket(/\/api\/stream$/, ws => {
    streams.push(ws);
    if (streams.length === 1) upstreams.push(ws.connectToServer());
    else held = ws;
  });
  const other = await page.context().newPage();
  other.on("pageerror", error => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await prompt(page, "please permission");
    const card = page.locator("#app .permission-card").filter({ hasText: "Smoke permission" }).first();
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
    await other.goto(ctx.server.url.split("#")[0]);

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
    const send = page.locator("[data-role='composer-btn']");
    await expect(send).toHaveAttribute("data-connection-inert", "true");

    // Activation emits nothing.
    const before = frames.length;
    await composer(page).press("Enter");
    await send.click({ force: true });
    await card.getByRole("button", { name: "Allow", exact: true }).click({ force: true });
    await page.waitForTimeout(300);
    expect(commandFrames(frames, before)).toEqual([]);

    // A later transport close changes nothing: no retry, no Reconnecting…/Disconnected.
    const streamsBefore = streams.length;
    await streams[0].close({ code: 1011, reason: "later close" });
    await upstreams[0]?.close();
    await page.waitForTimeout(1_500);
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "superseded");
    await expect(statusLine(page)).toHaveText(SUPERSEDED_COPY);
    expect(streams).toHaveLength(streamsBefore);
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
        const text = bar?.querySelector<HTMLElement>(".mbar-line .mbar-text:not(.mbar-quiet)");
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
    expect(errors).toEqual([]);
  } finally { await other.close(); await ctx.dispose(); }
});

test("an evicted tab context returns fresh and says so exactly once", async ({ page }) => {
  test.setTimeout(180_000);
  const ctx = await resumeServer();
  const frames = sentFrames<WireFrame>(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const streams: WebSocketRoute[] = [];
  const upstreams: WebSocketRoute[] = [];
  let held: WebSocketRoute | undefined;
  await page.routeWebSocket(/\/api\/stream$/, ws => {
    streams.push(ws);
    if (streams.length === 1) upstreams.push(ws.connectToServer());
    else held = ws;
  });
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 20_000 });
    const { projectId, token } = await resumeIdentity(page);
    const cookies = await page.context().cookies();
    const session = cookies.find(cookie => cookie.name === "schaltpult_session")?.value;
    expect(session).toBeTruthy();
    const origin = new URL(ctx.server.url).origin;
    const streamUrl = `${origin.replace(/^http/, "ws")}/api/stream`;

    // Drop this tab's socket and hold the retry so the context stays detached.
    await streams[0].close({ code: 1011, reason: "eviction setup" });
    await upstreams[0]?.close();
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "reconnecting", { timeout: 5_000 });
    await expect.poll(() => held !== undefined, { timeout: 10_000 }).toBe(true);

    // 32 other detached contexts fill the per-project cap; the least recently
    // detached (this tab's) is evicted.
    const raw: NodeWebSocket[] = [];
    try {
      for (let index = 0; index < 32; index++) {
        const socket = new NodeWebSocket(streamUrl, {
          headers: { Cookie: `schaltpult_session=${session}`, Origin: origin, "Sec-Fetch-Site": "same-origin" },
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
    held!.connectToServer();
    await expect(statusLine(page)).toHaveText(EVICTED_COPY, { timeout: 30_000 });
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 30_000 });
    // One notice; the fresh surface renders behind it.
    await page.waitForTimeout(800);
    await expect(statusLine(page)).toHaveText(EVICTED_COPY);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    expect(await page.locator("#app .row.user").count()).toBe(0);
    expect(commandFrames(frames, before)).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a reconnect resets the transient local surfaces without intents", async ({ page }) => {
  test.setTimeout(180_000);
  const ctx = await resumeServer();
  const frames = sentFrames<WireFrame>(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const streams: WebSocketRoute[] = [];
  const upstreams: WebSocketRoute[] = [];
  let held: WebSocketRoute | undefined;
  await page.routeWebSocket(/\/api\/stream$/, ws => {
    streams.push(ws);
    if (streams.length === 1) upstreams.push(ws.connectToServer());
    else held = ws;
  });
  /** Drop the current socket, hold the retry and return the held route. */
  async function dropAndHold(): Promise<{ route: WebSocketRoute; from: number }> {
    const index = streams.length - 1;
    const from = frames.length;
    await streams[index].close({ code: 1011, reason: "transient test close" });
    await upstreams[index]?.close();
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "reconnecting", { timeout: 5_000 });
    await expect.poll(() => held !== undefined, { timeout: 5_000 }).toBe(true);
    const route = held!;
    held = undefined;
    return { route, from };
  }
  async function release(route: WebSocketRoute): Promise<void> {
    upstreams.push(route.connectToServer());
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 20_000 });
  }
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 20_000 });

    // 1. An open launcher closes; focus returns to New conversation.
    await page.locator("#new-conversation").click();
    await expect(page.locator("[data-role='launcher']")).toBeVisible();
    // Stage 6.2: the launcher's visible choice is the checked card; the select
    // is visually hidden and only carries the value.
    await expect(page.locator('[data-role="launcher-agents"] [role="radio"][aria-checked="true"]')).toBeFocused();
    const launcherEpisode = await dropAndHold();
    await expect(page.locator("[data-role='launcher']")).toBeHidden();
    await expect(page.locator("#new-conversation")).toBeFocused();
    expect(commandFrames(frames, launcherEpisode.from)).toEqual([]);
    await release(launcherEpisode.route);

    // 2. An inline stop/removal confirmation closes with no stop intent;
    //    focus returns to the control that opened it.
    await composer(page).fill("draft kept for the stop confirmation");
    await page.locator("#app .card-menu").first().click();
    await page.getByRole("menuitem", { name: "Stop and close conversation", exact: true }).click();
    await expect(page.locator("#stop-decision")).toBeVisible({ timeout: 10_000 });
    const stopEpisode = await dropAndHold();
    await expect(page.locator("#stop-decision")).toBeHidden();
    await expect(page.locator("#app .card-menu").first()).toBeFocused();
    expect(commandFrames(frames, stopEpisode.from)).toEqual([]);
    await release(stopEpisode.route);

    // 3. An open settings drawer closes; focus returns to its menu button. The
    //    Projects drawer is local and stays.
    await clickHeaderMenu(page, "Settings");
    await expect(page.locator("#shell-drawer")).toBeVisible();
    const drawerEpisode = await dropAndHold();
    await expect(page.locator("#shell-drawer")).toBeHidden();
    await expect(page.locator("#header-more")).toBeFocused();
    expect(commandFrames(frames, drawerEpisode.from)).toEqual([]);
    await release(drawerEpisode.route);
    await page.locator("#projects-toggle").click();
    await expect(page.locator("#shell-drawer")).toBeVisible();
    const projectsEpisode = await dropAndHold();
    await expect(page.locator("#shell-drawer")).toBeVisible();
    expect(commandFrames(frames, projectsEpisode.from)).toEqual([]);
    await release(projectsEpisode.route);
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
    await page.waitForTimeout(300);
    expect(commandFrames(frames, consentEpisode.from)).toEqual([]);
    await release(consentEpisode.route);
    await expect(accept).not.toHaveAttribute("data-connection-inert", "true");
    await accept.click();
    await expect.poll(() => frames.slice(consentEpisode.from).some(frame => frame.command === "consent/accept")).toBe(true);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});
