// 55-09 (UP-05, UP-07): real-Chromium evidence that an accepted draft chip
// survives a refresh with its draft text, that the same chat presents no chips
// in a second tab, and that a refused old-runtime handle is marked, never
// silently dropped. Real server, real WebSocket, real stdio agent.
import { expect, type BrowserContext, type Page, type WebSocketRoute } from "@playwright/test";
import { sentFrames, type WireFrame } from "./support/frames";
import { recordErrors } from "./support/pageErrors";
import { dismissLauncher, openChat as openChatShared, openProject } from "./support/openChat";
import { test } from "./support/serverHarness";
import { expectStatusNot, statusGlyph, statusLine } from "../support/messageBar";
import { uploadServer as sharedUploadServer } from "./support/uploadAgentServer";

const BODY = "reconnect bytes";
const DRAFT = "draft survives the refresh";

const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");
const attach = (page: Page) => page.locator("[data-role='composer-attach']");
const fileInput = (page: Page) => page.locator("[data-role='composer-file-input']");
const chips = (page: Page) => page.locator("[data-role='attachment-row'] .attachment-chip");
const status = (page: Page) => statusLine(page);
const RESTART_SENTENCE = "Attachment bytes are unavailable after the server restarted. Re-add the file to send it.";
const cards = (page: Page) => page.locator("#running-region .card");

const uploadServer = () => sharedUploadServer({ configPrefix: "acp-reconnect-", projectPrefix: "acp-reconnect-project-" });

type Ctx = Awaited<ReturnType<typeof uploadServer>>;

async function pick(page: Page): Promise<void> {
  await fileInput(page).setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from(BODY) });
  await expect(chips(page)).toHaveCount(1);
}

const blocksOf = (lines: string[]): Array<Record<string, unknown>> | undefined => {
  const line = lines.find(candidate => candidate.startsWith("prompt-blocks "));
  return line === undefined ? undefined : JSON.parse(line.slice("prompt-blocks ".length)) as Array<Record<string, unknown>>;
};

/** A second tab that presents the SAME running chat through its own card. */
async function secondTabPresenting(context: BrowserContext, url: string, dir: string, errors: string[]): Promise<Page> {
  const second = await context.newPage();
  second.on("pageerror", error => errors.push(error.message));
  await second.goto(new URL(url).origin);
  await openProject(second, url, dir);
  if (await second.locator("#shell-drawer").isVisible()) await second.locator("#shell-drawer-close").click();
  await second.locator("#new-conversation").click();
  await expect(cards(second)).toHaveCount(1);
  await cards(second).first().locator(".card-main").click();
  await dismissLauncher(second);
  await expect(composer(second)).toBeVisible({ timeout: 30_000 });
  return second;
}

test("a refresh restores the chip row and the draft, and the handle still sends", async ({ page, context }) => {
  test.setTimeout(120_000);
  const ctx = await uploadServer();
  const frames = sentFrames<WireFrame>(page);
  const errors = recordErrors(page);
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(attach(page)).toBeVisible({ timeout: 30_000 });
    await pick(page);
    const chip = chips(page).first();
    await expect(chip.locator(".attach-name")).toHaveText("notes.txt");
    await expect(chip.locator(".attach-size")).toHaveText("15 B");

    await composer(page).fill(DRAFT);
    await expect.poll(() => frames.some(frame => frame.command === "chat/draft" && frame.text === DRAFT)).toBe(true);

    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await expect(composer(page)).toHaveValue(DRAFT, { timeout: 30_000 });
    await expect(chips(page)).toHaveCount(1);
    const restored = chips(page).first();
    await expect(restored.locator(".attach-name")).toHaveText("notes.txt");
    await expect(restored.locator(".attach-size")).toHaveText("15 B");

    // A second tab of the same context presents the same chat with no chips.
    const second = await secondTabPresenting(context, ctx.server.url, ctx.project, errors);
    await expect(chips(second)).toHaveCount(0);
    await expectStatusNot(second, /unavailable/i);

    // The restored handle is still authoritative: the send carries the block.
    const markerFrom = (await ctx.markerLines()).length;
    const sendFrom = frames.length;
    await composer(page).press("Enter");
    await expect.poll(() => frames.slice(sendFrom).some(frame => frame.command === "chat/send"), { timeout: 10_000 }).toBe(true);
    await expect.poll(async () => {
      const lines = (await ctx.markerLines()).slice(markerFrom);
      return blocksOf(lines)?.map(block => block.type).join(",");
    }, { timeout: 30_000 }).toBe("text,resource");
    await expect(chips(page)).toHaveCount(0, { timeout: 30_000 });

    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

/**
 * 55-09: present the host-minted chip id under a foreign runtime tag, so the
 * displayed chip is stale exactly as it would be after a server restart. The
 * host never minted it; removing it is mapped back to the real id so the
 * authoritative list empties.
 */
async function proxyForeignHandles(page: Page, received: WireFrame[], forwarded: WireFrame[]): Promise<void> {
  const toForeign = new Map<string, string>();
  const fromForeign = new Map<string, string>();
  /** Idempotent: a real host id maps to its stale twin, an already-stale id
   * stays itself (so a remove can still be mapped back). */
  const foreignOf = (id: string): string => {
    if (fromForeign.has(id)) return id;
    const known = toForeign.get(id);
    if (known !== undefined) return known;
    const foreign = `up-deadbeef-${id.split("-").at(-1) ?? "1"}`;
    toForeign.set(id, foreign);
    fromForeign.set(foreign, id);
    return foreign;
  };
  const parse = (message: string | Buffer): WireFrame | undefined => {
    if (typeof message !== "string") return undefined;
    try { return JSON.parse(message) as WireFrame; } catch { return undefined; }
  };
  await page.routeWebSocket(/\/api\/stream$/, (route: WebSocketRoute) => {
    const server = route.connectToServer();
    // Page → server: the send names the stale (foreign) handle, and a remove of
    // the displayed stale id is mapped back to the real one.
    route.onMessage(message => {
      const frame = parse(message);
      if (frame === undefined) { server.send(message); return; }
      if (frame.command === "chat/send" && Array.isArray(frame.attachmentIds)) {
        frame.attachmentIds = (frame.attachmentIds as unknown[]).map(id => typeof id === "string" ? foreignOf(id) : id);
      }
      if (frame.command === "chat/attach-remove" && typeof frame.attachmentId === "string") {
        frame.attachmentId = fromForeign.get(frame.attachmentId) ?? frame.attachmentId;
      }
      forwarded.push(frame);
      server.send(JSON.stringify(frame));
    });
    // Server → page: every chip id is displayed under the foreign tag.
    server.onMessage(message => {
      const frame = parse(message);
      if (frame === undefined) { route.send(message); return; }
      if (frame.t === "chat-attachments" && Array.isArray(frame.attachments)) {
        frame.attachments = (frame.attachments as Array<Record<string, unknown>>).map(chip =>
          typeof chip.id === "string" ? { ...chip, id: foreignOf(chip.id) } : chip);
      }
      received.push(frame);
      route.send(JSON.stringify(frame));
    });
  });
}

test("an old-runtime handle is marked unavailable with one sentence and removes cleanly", async ({ page }) => {
  test.setTimeout(120_000);
  const ctx = await uploadServer();
  const frames = sentFrames<WireFrame>(page);
  const received: WireFrame[] = [];
  const forwarded: WireFrame[] = [];
  const errors = recordErrors(page);
  try {
    await proxyForeignHandles(page, received, forwarded);
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(attach(page)).toBeVisible({ timeout: 30_000 });
    await pick(page);
    const chip = chips(page).first();
    await expect(chip).toHaveAttribute("aria-label", /^notes\.txt, 15 B$/);

    await composer(page).fill("keep this text");
    const markerFrom = (await ctx.markerLines()).length;
    const sendFrom = frames.length;
    await composer(page).press("Enter");
    await expect.poll(() => forwarded.some(frame => frame.command === "chat/send"), { timeout: 10_000 }).toBe(true);
    const wire = forwarded.find(frame => frame.command === "chat/send")!;
    expect((wire.attachmentIds as string[])[0]).toMatch(/^up-deadbeef-\d+$/);

    // Exactly one status sentence, never two.
    await expect(status(page)).toHaveText(RESTART_SENTENCE, { timeout: 30_000 });
    await expect(statusGlyph(page)).toHaveAttribute("data-severity", "error");
    expect((await status(page).textContent())!.split(RESTART_SENTENCE).length - 1).toBe(1);

    // The typed text and the chip stay; the chip carries the same sentence.
    await expect(composer(page)).toHaveValue("keep this text");
    await expect(chips(page)).toHaveCount(1);
    const stale = chips(page).first();
    await expect(stale).toHaveClass(/unavailable/);
    await expect(stale.locator(".attach-unavailable")).toHaveText(RESTART_SENTENCE);
    await expect(stale).toHaveAttribute("aria-label", new RegExp(`notes\\.txt, 15 B, ${RESTART_SENTENCE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));

    // Nothing was accepted and the agent received nothing.
    expect(received.filter(frame => frame.t === "receipt")).toEqual([]);
    await page.waitForTimeout(300);
    expect(await ctx.markerLines().then(lines => lines.slice(markerFrom).filter(line => line.startsWith("prompt-blocks ")))).toEqual([]);

    // Removing the unavailable chip sends only the remove and empties the list.
    const removeFrom = frames.length;
    await stale.locator(".attachment-remove").click();
    await expect(chips(page)).toHaveCount(0, { timeout: 30_000 });
    const commands = frames.slice(removeFrom).map(frame => frame.command).filter(command => typeof command === "string");
    expect(commands).toEqual(["chat/attach-remove"]);

    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});
