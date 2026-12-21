// 48-16 (READ-01/READ-02): real-server + real-Chromium evidence for the
// visibility-qualified read acknowledgment. Only a visible, uncovered, live
// selected root acknowledges its displayed revision, and only after an
// interaction inside the chat mount. Hidden, covered (drawer at any width),
// launcher, consent, empty, stopped and loading states send nothing; a
// visibility transition alone sends nothing; chrome interactions send nothing.
// A late ack leaves the newer content unread, and one tab reading never clears
// another tab's dot or marker. Linux/Chromium evidence only.
import { expect, type Page, type WebSocketRoute } from "@playwright/test";
import { join } from "node:path";
import { agentServer } from "./support/agentServer";
import { receivedFrames as sharedReceivedFrames, sentFrames } from "./support/frames";
import { openChat, openProject, startAgent } from "./support/openChat";
import { test } from "./support/serverHarness";
import { presentedChatId, renderedRevision, rowIds, timeline } from "./support/readPosition";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";
import { clickHeaderMenu } from "./support/headerMenu";


// Two real pages, a real server and several prompt round-trips per test.
test.setTimeout(120_000);

const ackServer = () => agentServer({
  configPrefix: "acp-ack-",
  projectPrefix: "acp-ack-project-",
  cleanup: false,
  agents: [
    // Two agent definitions: a launch of an unapproved agent definition is what raises a consent card.
    { key: "smoke", displayName: "Smoke Agent", args: [SMOKE_AGENT] },
    { key: "other", displayName: "Other Agent", args: [SMOKE_AGENT] },
  ],
});

/** Headless Chromium never hides a page, so the test owns the truth the app
 * reads. It also models the one consequence that matters for the ack gate: a
 * hidden document does not run requestAnimationFrame callbacks — they are
 * queued and resume on becoming visible. A real OS-level hidden tab is not
 * claimed (UI-SPEC §18). */
const VISIBILITY_SHIM = `(() => {
  let state = document.visibilityState;
  const realRaf = window.requestAnimationFrame.bind(window);
  const queued = [];
  window.requestAnimationFrame = callback => {
    if (state !== "visible") { queued.push(callback); return queued.length; }
    return realRaf(callback);
  };
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  Object.defineProperty(document, "hidden", { configurable: true, get: () => state === "hidden" });
  window.__setVisibility = next => {
    state = next;
    document.dispatchEvent(new Event("visibilitychange"));
    if (next === "visible") for (const callback of queued.splice(0)) realRaf(callback);
  };
})();`;

async function prepare(page: Page): Promise<void> {
  await page.addInitScript({ content: VISIBILITY_SHIM });
}

type Frame = { command?: string; [key: string]: unknown };
type Received = { t?: string; view?: string; chatId?: string; rev?: number; childId?: string; [key: string]: unknown };

const receivedFrames = (page: Page): Received[] => sharedReceivedFrames<Received>(page, { binary: true });

const pageFrames = new WeakMap<Page, { sent: Frame[]; received: Received[] }>();
/** Attach the wire collectors BEFORE navigation: Playwright only reports
 * sockets created after the listener is installed. */
function collect(page: Page): { sent: Frame[]; received: Received[] } {
  const existing = pageFrames.get(page);
  if (existing !== undefined) return existing;
  const entry = { sent: sentFrames<Frame>(page), received: receivedFrames(page) };
  pageFrames.set(page, entry);
  return entry;
}

const ackFrames = (frames: Frame[]): Frame[] => frames.filter(frame => frame.command === "roots/ack");

/** Hold outbound acks (and later release them in order) so a late ack can be
 * delivered after newer appends, exactly as a slow but honest client would.
 * The route is also this connection's ack observer: a held frame never reaches
 * the network, so the frame-level event alone is not the whole truth. */
type AckHold = { hold(): void; release(): void; acks(): Frame[] };
async function holdAcks(page: Page): Promise<AckHold> {
  let holding = false;
  let server: WebSocketRoute | undefined;
  let held: (string | Buffer)[] = [];
  const observed: Frame[] = [];
  await page.routeWebSocket(/\/api\/stream$/, ws => {
    const upstream = ws.connectToServer();
    server = upstream;
    ws.onMessage(message => {
      let frame: Frame = {};
      try { frame = JSON.parse(message.toString()) as Frame; } catch { /* forwarded regardless */ }
      if (frame.command === "roots/ack") {
        observed.push(frame);
        if (holding) { held.push(message); return; }
      }
      upstream.send(message);
    });
  });
  return {
    acks: () => [...observed],
    hold: () => { holding = true; },
    release: () => {
      holding = false;
      const pending = held;
      held = [];
      for (const message of pending) server?.send(message);
    },
  };
}

const chatRegion = (page: Page) => page.locator("#chat-region");
const marker = (page: Page) => page.locator("#app .chat-unseen-marker");
const cards = (page: Page) => page.locator("#running-region .card");
const card = (page: Page, index = 0) => cards(page).nth(index);
const cardDot = (page: Page, index = 0) => card(page, index).locator(".unread-dot");
/** The dot's own state, readable even when a collapsed rail hides the card. */
const expectUnread = (page: Page, index = 0) => expect(cardDot(page, index)).not.toHaveAttribute("hidden", /.*/);
const expectRead = (page: Page, index = 0) => expect(cardDot(page, index)).toHaveAttribute("hidden", /.*/);
const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");
const composerButton = (page: Page) => page.locator("[data-role='composer-btn']");

async function secondTab(
  context: { newPage(): Promise<Page> },
  url: string,
  dir: string,
  errors: string[],
  beforeNavigate?: (page: Page) => Promise<void>,
): Promise<Page> {
  const second = await context.newPage();
  await prepare(second);
  collect(second);
  second.on("pageerror", error => errors.push(error.message));
  // A websocket route only sees sockets created after it is installed.
  if (beforeNavigate !== undefined) await beforeNavigate(second);
  await second.goto(`${new URL(url).origin}/`);
  await openProject(second, url, dir);
  return second;
}

/** A live root on its own page, with one seeded item. */
async function liveRoot(page: Page, url: string, dir: string): Promise<void> {
  collect(page);
  await prepare(page);
  await openChat(page, url, dir);
  await expect(chatRegion(page)).toHaveAttribute("data-display", "live");
  await sendPrompt(page, "seed the transcript");
}

async function sendPrompt(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  await composer(page).press("Enter");
  await expect(timeline(page)).toContainText(text, { timeout: 15_000 });
  await expect(composerButton(page)).toHaveText("Send", { timeout: 20_000 });
}

/** Present another root from the rail; the click is outside the chat mount. */
async function presentCard(page: Page, index: number, title: string): Promise<void> {
  // openProject leaves its drawer open; the scrim would swallow the click.
  if (await page.locator("#shell-drawer").isVisible()) await page.locator("#shell-drawer-close").click();
  await card(page, index).locator(".card-main").click();
  await expect(page.locator("#chat-region-title")).toHaveText(title);
  await expect(chatRegion(page)).toHaveAttribute("data-display", "live");
}

/** Launch a second root from the presented one and return its title. */
async function launchSecondRoot(page: Page): Promise<string> {
  await page.locator("#new-conversation").click();
  await expect(page.locator("#launcher-agent")).toBeVisible();
  await page.locator("#launcher-agent").selectOption("smoke");
  await page.locator("#launcher-start").click();
  await expect(async () => {
    const consent = page.locator("#app .consent .btn-primary");
    if (await consent.count() > 0) await consent.click({ timeout: 2_000 }).catch(() => {});
    await expect(cards(page)).toHaveCount(2, { timeout: 1_000 });
  }).toPass({ timeout: 25_000 });
  await expect(card(page, 1).locator(".card-state")).toHaveText("Ready");
  const title = (await card(page, 1).locator(".card-title").textContent() ?? "").trim();
  // The launch presents its own chat; wait for that presentation, never for
  // a card state alone.
  await expect(page.locator("#chat-region-title")).toHaveText(title);
  await expect(chatRegion(page)).toHaveAttribute("data-display", "live");
  return title;
}

/** The one delegated interaction that opens the gate, at its real geometry. */
async function wheelTimeline(page: Page): Promise<void> {
  await timeline(page).hover();
  await page.mouse.wheel(0, 160);
}

/** A wheel dispatched through the DOM: the app's delegated listener sees it
 * even while a scrim or another surface covers the timeline. */
async function dispatchWheel(page: Page): Promise<void> {
  await page.evaluate(() => {
    document.querySelector("#app [data-role='timeline']")
      ?.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
  });
}

async function dispatchPointer(page: Page, selector: string): Promise<void> {
  await page.evaluate(sel => {
    document.querySelector(sel)
      ?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  }, selector);
}

async function setVisible(page: Page, visible: boolean): Promise<void> {
  await page.evaluate(next => (window as unknown as { __setVisibility(s: string): void }).__setVisibility(next), visible ? "visible" : "hidden");
}

async function markerNextId(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const node = document.querySelector("#app .chat-unseen-marker");
    if (node === null) return null;
    return (node.nextElementSibling as HTMLElement | null)?.dataset.id ?? null;
  });
}

async function openDrawer(page: Page, which: "settings" | "diagnostics" | "projects"): Promise<void> {
  if (which !== "projects") {
    await clickHeaderMenu(page, which === "settings" ? "Settings" : "Diagnostics");
    await expect(page.locator("#shell-drawer")).toBeVisible();
    return;
  }
  const wide = page.locator(`#${which}-toggle`);
  if (await wide.isVisible()) await wide.click();
  else await page.locator(`#strip-${which}`).click();
  await expect(page.locator("#shell-drawer")).toBeVisible();
}

async function closeDrawer(page: Page): Promise<void> {
  await page.locator("#shell-drawer-close").click();
  await expect(page.locator("#shell-drawer")).toBeHidden();
}

test("(a) a hidden tab keeps its dot and marker; becoming visible sends no ack; a timeline wheel acks the rendered revision", async ({ page, context }) => {
  const ctx = await ackServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    const framesA = collect(page).sent;
    await liveRoot(page, ctx.server.url, ctx.project);
    const title = (await card(page, 0).locator(".card-title").textContent() ?? "").trim();

    const b = await secondTab(context, ctx.server.url, ctx.project, errors);
    const receivedB = collect(b).received;
    await presentCard(b, 0, title);
    const framesB = collect(b).sent;
    const chatId = presentedChatId(receivedB);
    expect(chatId.length).toBeGreaterThan(0);

    // Hidden while content arrives: the dot and the marker both stay.
    await setVisible(b, false);
    await sendPrompt(page, "appended while the reading tab is hidden");
    await expect(timeline(b)).toContainText("appended while the reading tab is hidden");
    await expectUnread(b);
    // (h) additive marker: one separator, exact text, never a control.
    await expect(marker(b)).toHaveCount(1);
    await expect(marker(b)).toHaveAttribute("role", "separator");
    await expect(marker(b)).toHaveAttribute("aria-label", "New since your last view");
    await expect(marker(b).locator(".marker-text")).toHaveText("New since your last view");
    await expect(marker(b)).not.toHaveAttribute("tabindex", /.*/);
    await expect(marker(b).locator("button, [tabindex]")).toHaveCount(0);

    // A visibility transition alone is never a read receipt.
    await setVisible(b, true);
    await b.waitForTimeout(600);
    expect(ackFrames(framesB)).toHaveLength(0);

    // One interaction inside the chat mount acks exactly the rendered revision.
    await b.waitForTimeout(120);
    const expectedRevision = renderedRevision(receivedB, chatId);
    expect(expectedRevision).toBeGreaterThan(0);
    await wheelTimeline(b);
    await expect.poll(() => ackFrames(framesB).length).toBe(1);
    const ack = ackFrames(framesB)[0];
    expect(ack.chatId).toBe(chatId);
    expect(ack.revision).toBe(expectedRevision);
    expect(typeof ack.projectId).toBe("string");

    // The server's following frames clear both surfaces.
    await expectRead(b);
    await expect(marker(b)).toHaveCount(0);
    await expect(marker(b)).toHaveCount(0);

    // The reading tab's own acks never reached the other tab's dot/marker test:
    // only B asked (A typed and therefore acked its own view of the append).
    expect(ackFrames(framesA).length).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("(a2) a gate opened before hiding stays closed: content that arrives while hidden is not acked on becoming visible", async ({ page, context }) => {
  const ctx = await ackServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await liveRoot(page, ctx.server.url, ctx.project);
    const title = (await card(page, 0).locator(".card-title").textContent() ?? "").trim();
    const b = await secondTab(context, ctx.server.url, ctx.project, errors);
    await presentCard(b, 0, title);
    const framesB = collect(b).sent;

    // The gate is open: one real interaction acknowledged the rendered revision.
    await wheelTimeline(b);
    await expect.poll(() => ackFrames(framesB).length).toBe(1);
    framesB.length = 0;

    // Hidden for real: rAF callbacks are queued, never run, while hidden.
    await setVisible(b, false);
    await sendPrompt(page, "appended while the gate was open and the tab hidden");
    await expect(timeline(b)).toContainText("appended while the gate was open and the tab hidden");
    // Becoming visible resumes the queued callbacks. The gate must have closed
    // synchronously at the transition, so nothing is acknowledged here.
    await setVisible(b, true);
    await b.waitForTimeout(600);
    expect(ackFrames(framesB)).toHaveLength(0);
    await expectUnread(b);

    // Only a new interaction acknowledges the content that arrived hidden.
    await wheelTimeline(b);
    await expect.poll(() => ackFrames(framesB).length).toBe(1);
    await expectRead(b);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("(b1) a drawer-covered chat sends no ack at 1440 or at 320; closing alone sends none", async ({ page, context }) => {
  const ctx = await ackServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await liveRoot(page, ctx.server.url, ctx.project);
    const title = (await card(page, 0).locator(".card-title").textContent() ?? "").trim();
    const b = await secondTab(context, ctx.server.url, ctx.project, errors);
    await presentCard(b, 0, title);
    const framesB = collect(b).sent;
    await expect(chatRegion(b)).toHaveAttribute("data-display", "live");

    for (const viewport of [{ width: 1440, height: 900 }, { width: 320, height: 800 }]) {
      await b.setViewportSize(viewport);
      // Hidden first: a visibility transition closes the gate, so the append
      // below is unread until a real interaction opens it again.
      await setVisible(b, false);
      await sendPrompt(page, `covered append at ${viewport.width}`);
      await setVisible(b, true);
      await expectUnread(b);
      await openDrawer(b, "settings");
      await dispatchWheel(b);
      await b.waitForTimeout(300);
      expect(ackFrames(framesB)).toHaveLength(0);
      await closeDrawer(b);
      // The transition itself closes nothing and opens nothing.
      await b.waitForTimeout(300);
      expect(ackFrames(framesB)).toHaveLength(0);
      await wheelTimeline(b);
      await expect.poll(() => ackFrames(framesB).length).toBe(1);
      await expectRead(b);
      framesB.length = 0;
    }
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("(b2) the launcher, an unanswered consent card and empty/loading displays never ack", async ({ page, context }) => {
  const ctx = await ackServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await liveRoot(page, ctx.server.url, ctx.project);
    const title = (await card(page, 0).locator(".card-title").textContent() ?? "").trim();
    const b = await secondTab(context, ctx.server.url, ctx.project, errors);
    await presentCard(b, 0, title);
    const framesB = collect(b).sent;
    await sendPrompt(page, "unread before the launcher");
    await expectUnread(b);

    // Launcher: an interaction in the (hidden) mount is not a read receipt.
    await b.locator("#new-conversation").click();
    await expect(chatRegion(b)).toHaveAttribute("data-display", "launcher");
    await dispatchPointer(b, "#app [data-role='chat-mount']");
    await dispatchWheel(b);
    await b.waitForTimeout(300);
    expect(ackFrames(framesB)).toHaveLength(0);

    // Cancel returns to the live chat; the return transition sends nothing.
    await b.locator("#launcher-cancel").click();
    await expect(chatRegion(b)).toHaveAttribute("data-display", "live");
    await b.waitForTimeout(300);
    expect(ackFrames(framesB)).toHaveLength(0);

    // Consent: the card lives inside the mount, the display is not live.
    await b.locator("#new-conversation").click();
    await b.locator("#launcher-agent").selectOption("other");
    await b.locator("#launcher-start").click();
    await expect(b.locator("#app .consent")).toHaveCount(1);
    await expect(chatRegion(b)).toHaveAttribute("data-display", "consent");
    await dispatchPointer(b, "#app .consent");
    await b.waitForTimeout(300);
    expect(ackFrames(framesB)).toHaveLength(0);

    // Accepting the launch presents a chat: only then may an interaction ack.
    await b.locator("#app .consent .btn-primary").click();
    await expect(chatRegion(b)).toHaveAttribute("data-display", "live");
    await expect(b.locator("#stop-chat")).toBeVisible();
    await b.waitForTimeout(300);
    expect(ackFrames(framesB)).toHaveLength(0);
    await wheelTimeline(b);
    // The launch keeps producing ops, so the gate may acknowledge each newer
    // rendered revision it sees after the interaction. What it may never do is
    // re-post a revision or acknowledge another chat.
    await expect.poll(() => ackFrames(framesB).length).toBeGreaterThan(0);
    const chatId = presentedChatId(collect(b).received);
    const revisions = ackFrames(framesB).map(frame => frame.revision as number);
    expect(ackFrames(framesB).every(frame => frame.chatId === chatId)).toBe(true);
    expect(new Set(revisions).size).toBe(revisions.length);
    expect(revisions).toEqual([...revisions].sort((left, right) => left - right));
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("(b3) the stopped surface never acks; a later presentation re-arms the gate", async ({ page, context }) => {
  const ctx = await ackServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await liveRoot(page, ctx.server.url, ctx.project);
    const firstName = (await card(page, 0).locator(".card-title").textContent() ?? "").trim();

    const b = await secondTab(context, ctx.server.url, ctx.project, errors);
    await presentCard(b, 0, firstName);
    const framesB = collect(b).sent;
    await sendPrompt(page, "unread before the stop");

    // The only root stops: no successor can re-present a live chat here. A
    // clean conversation settles directly; a draft would ask first.
    await b.locator("#stop-chat").click();
    await expect(async () => {
      const confirm = b.locator("[data-role='stop-confirm']");
      if (await confirm.isVisible()) await confirm.click().catch(() => {});
      expect(await chatRegion(b).getAttribute("data-display")).toBe("stopped");
    }).toPass({ timeout: 20_000 });
    await dispatchPointer(b, "#app [data-role='chat-mount']");
    await dispatchWheel(b);
    await b.waitForTimeout(300);
    expect(ackFrames(framesB)).toHaveLength(0);

    // A later presentation is live again; the next interaction acks.
    await page.locator("#new-conversation").click();
    await expect(page.locator("#launcher-agent")).toBeVisible();
    await page.locator("#launcher-agent").selectOption("smoke");
    await page.locator("#launcher-start").click();
    await expect(async () => {
      const consent = page.locator("#app .consent .btn-primary");
      if (await consent.count() > 0) await consent.click({ timeout: 2_000 }).catch(() => {});
      await expect(cards(page)).toHaveCount(1, { timeout: 1_000 });
    }).toPass({ timeout: 25_000 });
    await expect(card(page, 0).locator(".card-state")).toHaveText("Ready");
    const successorName = (await card(page, 0).locator(".card-title").textContent() ?? "").trim();

    await presentCard(b, 0, successorName);
    await b.waitForTimeout(300);
    expect(ackFrames(framesB)).toHaveLength(0);
    await wheelTimeline(b);
    await expect.poll(() => ackFrames(framesB).length).toBe(1);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("(b4) strip Open, the notice region and the stop surface never ack an eligible chat", async ({ page, context }) => {
  const ctx = await ackServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await liveRoot(page, ctx.server.url, ctx.project);
    const firstName = (await card(page, 0).locator(".card-title").textContent() ?? "").trim();
    // A second root with a pending permission: B's strip gets an Open row.
    await launchSecondRoot(page);
    // A pending permission keeps the turn open: never wait for the settle.
    await composer(page).fill("permission: please approve this");
    await composer(page).press("Enter");
    await expect(page.locator("#app .permission-card")).toHaveCount(1, { timeout: 20_000 });
    // Back to the first root so the pressed chrome still has unread content.
    await presentCard(page, 0, firstName);

    const b = await secondTab(context, ctx.server.url, ctx.project, errors);
    await presentCard(b, 0, firstName);
    const framesB = collect(b).sent;
    await sendPrompt(page, "unread while chrome is clicked");

    // The strip, the message bar and the stop control are outside the chat mount.
    expect(await b.evaluate(() => {
      const mount = document.querySelector("[data-role='chat-mount']");
      return ["#pending-requests", "[data-role='message-bar']", "#stop-chat"]
        .map(selector => mount?.contains(document.querySelector(selector)) === true);
    })).toEqual([false, false, false]);

    // A real strip Open presents another root; chrome never acks.
    await expect(b.locator(".pending-request-open")).toHaveCount(1);
    await b.locator(".pending-request-open").click();
    await expect(chatRegion(b)).toHaveAttribute("data-display", "live");
    await b.waitForTimeout(300);
    expect(ackFrames(framesB)).toHaveLength(0);

    // The stop surface (outside the mount) asks, then keeps; still no ack.
    await b.locator("#stop-chat").click();
    await expect(b.locator("[data-role='stop-keep']")).toBeVisible();
    await b.locator("[data-role='stop-keep']").click();
    await b.waitForTimeout(300);
    expect(ackFrames(framesB)).toHaveLength(0);

    // Only the chat mount interaction acks.
    await wheelTimeline(b);
    await expect.poll(() => ackFrames(framesB).length).toBe(1);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("(b5) reload stays loading until the host confirms; loading interactions never ack", async ({ page, context }) => {
  const ctx = await ackServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await liveRoot(page, ctx.server.url, ctx.project);
    const title = (await card(page, 0).locator(".card-title").textContent() ?? "").trim();
    const b = await secondTab(context, ctx.server.url, ctx.project, errors);
    await presentCard(b, 0, title);
    const framesB = collect(b).sent;
    await sendPrompt(page, "unread before the reload");
    await expectUnread(b);

    // Hold the restore's project-open fetch so the tab provably sits in
    // `loading` with no chat mounted while we interact.
    let releaseRestore: () => void = () => {};
    const restoreHeld = new Promise<void>(resolve => { releaseRestore = resolve; });
    await b.route("**/api/projects/open", async route => {
      await restoreHeld;
      await route.continue();
    });
    await b.reload();
    await expect(chatRegion(b)).toHaveAttribute("data-display", "loading");
    await expect(marker(b)).toHaveCount(0);
    await dispatchPointer(b, "#app [data-role='chat-mount']");
    await dispatchWheel(b);
    await b.waitForTimeout(400);
    expect(ackFrames(framesB)).toHaveLength(0);

    releaseRestore();
    await expect(chatRegion(b)).toHaveAttribute("data-display", "live", { timeout: 15_000 });
    await expect(timeline(b)).toContainText("seed the transcript", { timeout: 15_000 });
    await b.waitForTimeout(300);
    expect(ackFrames(framesB)).toHaveLength(0);
    await wheelTimeline(b);
    await expect.poll(() => ackFrames(framesB).length).toBe(1);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("(c) a held ack for revision N delivered after N+3 leaves the dot and the marker at the N+1 item", async ({ page, context }) => {
  const ctx = await ackServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await liveRoot(page, ctx.server.url, ctx.project);
    const title = (await card(page, 0).locator(".card-title").textContent() ?? "").trim();
    let hold: AckHold | undefined;
    const b = await secondTab(context, ctx.server.url, ctx.project, errors, async socketPage => {
      hold = await holdAcks(socketPage);
    });
    const receivedB = collect(b).received;
    await presentCard(b, 0, title);
    expect(hold).toBeDefined();
    await sendPrompt(page, "unread before the late ack");
    await expectUnread(b);

    await b.waitForTimeout(120);
    hold!.hold();
    await wheelTimeline(b);
    await expect.poll(() => hold!.acks().length).toBe(1);
    const lateAck = hold!.acks()[0];
    const lastRenderedId = (await rowIds(b)).at(-1) ?? "";
    expect(lastRenderedId.length).toBeGreaterThan(0);

    // The reading tab stops being eligible so no newer ack can be produced.
    await setVisible(b, false);
    await sendPrompt(page, "late append one");
    await sendPrompt(page, "late append two");
    await sendPrompt(page, "late append three");
    await expect(timeline(b)).toContainText("late append three");

    hold!.release();
    await setVisible(b, true);
    await expect.poll(() => hold!.acks().length).toBe(1);
    await b.waitForTimeout(400);
    await expectUnread(b);
    await expect(marker(b)).toHaveCount(1);
    const ids = await rowIds(b);
    const nextIndex = ids.indexOf(lastRenderedId) + 1;
    expect(nextIndex).toBeGreaterThan(0);
    expect(await markerNextId(b)).toBe(ids[nextIndex]);
    expect(lateAck.chatId).toBe(presentedChatId(receivedB));

    // The next interaction acknowledges the newest rendered revision and clears it.
    await b.waitForTimeout(120);
    await wheelTimeline(b);
    await expect.poll(() => hold!.acks().length).toBe(2);
    await expectRead(b);
    await expect(marker(b)).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("(d) one tab reading a root leaves the other tab's dot and marker unchanged", async ({ page, context }) => {
  const ctx = await ackServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    const framesA = collect(page).sent;
    await liveRoot(page, ctx.server.url, ctx.project);
    const title = (await card(page, 0).locator(".card-title").textContent() ?? "").trim();
    const b = await secondTab(context, ctx.server.url, ctx.project, errors);
    const receivedB = collect(b).received;
    await presentCard(b, 0, title);
    const framesB = collect(b).sent;

    await sendPrompt(page, "unread for both tabs");
    await expectUnread(b);
    await expect(marker(b)).toHaveCount(1);
    await sendPrompt(page, "reading tab acknowledges now");
    await expect.poll(() => ackFrames(framesA).length).toBeGreaterThan(0);
    await page.waitForTimeout(600);

    await expectUnread(b);
    await expect(marker(b)).toHaveCount(1);
    expect(ackFrames(framesB)).toHaveLength(0);
    // No frame B received carries another connection's acknowledgment.
    expect(receivedB.some(frame => "ack" in frame || JSON.stringify(frame).includes('"ack"'))).toBe(false);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("(e) an unread root whose first row is its first unseen row shows the dot but no marker (bug 3d.6)", async ({ page, context }) => {
  const ctx = await ackServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await liveRoot(page, ctx.server.url, ctx.project);
    const firstName = (await card(page, 0).locator(".card-title").textContent() ?? "").trim();
    const b = await secondTab(context, ctx.server.url, ctx.project, errors);
    await presentCard(b, 0, firstName);
    const framesB = collect(b).sent;

    // A second root streams while B presents the first: it stays unread.
    const secondName = await launchSecondRoot(page);
    await sendPrompt(page, "unread on the second root");
    await expectUnread(b, 1);

    await presentCard(b, 1, secondName);
    await expectUnread(b, 1);
    // A brand-new chat: its first row is also its first unseen row, so there is
    // no content above the marker's position. "New since your last view" would
    // describe a boundary that does not exist — the dot carries the unread
    // state alone (P§13 #2).
    await expect(timeline(b)).toContainText("unread on the second root");
    await expect(marker(b)).toHaveCount(0);
    await b.waitForTimeout(300);
    expect(ackFrames(framesB)).toHaveLength(0);

    await wheelTimeline(b);
    await expect.poll(() => ackFrames(framesB).length).toBe(1);
    await expectRead(b, 1);
    await expect(marker(b)).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("(f) an actively read root never shows the marker for new appends", async ({ page, context }) => {
  const ctx = await ackServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await liveRoot(page, ctx.server.url, ctx.project);
    const title = (await card(page, 0).locator(".card-title").textContent() ?? "").trim();
    const b = await secondTab(context, ctx.server.url, ctx.project, errors);
    await presentCard(b, 0, title);
    const framesB = collect(b).sent;

    // Open the gate once; every later rendered revision is acknowledged.
    await wheelTimeline(b);
    await expect.poll(() => ackFrames(framesB).length).toBe(1);
    await expect(marker(b)).toHaveCount(0);

    await sendPrompt(page, "new content while actively reading");
    await expect(timeline(b)).toContainText("new content while actively reading");
    await expect.poll(() => ackFrames(framesB).length).toBeGreaterThan(1);
    await b.waitForTimeout(500);
    await expect(marker(b)).toHaveCount(0);
    await expectRead(b);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("(g) narrow and zoom-equivalent viewports still ack after interaction", async ({ page, context }) => {
  const ctx = await ackServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await liveRoot(page, ctx.server.url, ctx.project);
    const title = (await card(page, 0).locator(".card-title").textContent() ?? "").trim();
    const b = await secondTab(context, ctx.server.url, ctx.project, errors);
    await presentCard(b, 0, title);
    const framesB = collect(b).sent;

    for (const viewport of [
      { width: 320, height: 800 },
      { width: 375, height: 800 },
      { width: 480, height: 800 },
      { width: 600, height: 400 },
    ]) {
      await b.setViewportSize(viewport);
      await setVisible(b, false);
      await sendPrompt(page, `narrow append at ${viewport.width}x${viewport.height}`);
      await setVisible(b, true);
      await expectUnread(b);
      await wheelTimeline(b);
      await expect.poll(() => ackFrames(framesB).length).toBe(1);
      await expectRead(b);
      await expect(chatRegion(b)).toHaveAttribute("data-display", "live");
      framesB.length = 0;
      // Leave a clean gate for the next viewport.
      await b.waitForTimeout(150);
    }
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});
