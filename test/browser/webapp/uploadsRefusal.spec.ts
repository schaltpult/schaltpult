// 55-02 (UP-02/UP-03, UI-SPEC §7.5): real-Chromium evidence for the
// whole-send refusal. A real server, a real stdio agent and a real sentence in
// the message bar — text, chips and bytes survive, nothing is sent, and the
// refusal wraps at 240 px. No DOM stubs.
import { expect, type Page } from "@playwright/test";
import { receivedFrames as sharedReceivedFrames, sentFrames, type WireFrame } from "./support/frames";
import { recordErrors } from "./support/pageErrors";
import { openChat as openChatShared } from "./support/openChat";
import { mkdtemp, writeFile, readFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServerWith, test } from "./support/serverHarness";
import { expectStatusNot, statusGlyph, statusLine } from "../support/messageBar";
import { createMarkerReader } from "../../support/serverWaits.js";

const UPLOAD_AGENT = join(process.cwd(), "test/browser/webapp/support/uploadSmokeAgent.ts");

/** Pinned copy: a §7.5 edit must fail this literal, not silently follow it. */
const LOCKED = "This message could not be sent: an attachment can't be represented for this agent. Your text, attachments and files are still here. Remove or replace the attachment, then send again.";

const BODY = "refusal bytes";

/** One project, one upload agent definition; `caps` decides what the agent advertises. */
async function uploadServer(caps = "image") {
  const configDir = await mkdtemp(join(tmpdir(), "acp-upload-refusal-"));
  const configPath = join(configDir, "agents.json");
  const markerPath = join(configDir, "upload-marker.log");
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  await writeFile(configPath, JSON.stringify({
    smoke: {
      command: process.execPath,
      args: [UPLOAD_AGENT],
      displayName: "Upload Agent",
      env: { UPLOAD_MARKER: markerPath, UPLOAD_CAPS: caps },
    },
  }));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  const markerLines = createMarkerReader(markerPath);
  return { server, project, markerLines, dispose: () => server.dispose() };
}

type Ctx = Awaited<ReturnType<typeof uploadServer>>;

const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");
const attach = (page: Page) => page.locator("[data-role='composer-attach']");
const fileInput = (page: Page) => page.locator("[data-role='composer-file-input']");
const chips = (page: Page) => page.locator("[data-role='attachment-row'] .attachment-chip");
const status = (page: Page) => statusLine(page);

const receivedFrames = (page: Page): WireFrame[] => sharedReceivedFrames<WireFrame>(page);

async function pick(page: Page): Promise<void> {
  await fileInput(page).setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from(BODY) });
  await expect(chips(page)).toHaveCount(1);
}

const blocksOf = (lines: string[]): Array<Record<string, unknown>> | undefined => {
  const line = lines.find(candidate => candidate.startsWith("prompt-blocks "));
  return line === undefined ? undefined : JSON.parse(line.slice("prompt-blocks ".length)) as Array<Record<string, unknown>>;
};

const promptBlocks = (lines: string[]): number => lines.filter(line => line.startsWith("prompt-blocks ")).length;

test("an unrepresentable attachment refuses the whole send and keeps every word, chip and byte", async ({ page }) => {
  test.setTimeout(120_000);
  const ctx = await uploadServer("image");
  const sent = sentFrames<WireFrame>(page);
  const received = receivedFrames(page);
  const errors = recordErrors(page);
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(attach(page)).toBeVisible({ timeout: 30_000 });
    await pick(page);

    const from = sent.length;
    const receivedFrom = received.length;
    const markerFrom = (await ctx.markerLines()).length;
    await composer(page).fill("keep this text");
    await composer(page).press("Enter");

    await expect(status(page)).toHaveText(LOCKED, { timeout: 30_000 });
    await expect(statusGlyph(page)).toHaveAttribute("data-severity", "error");
    // Nothing was accepted and no pending state remains.
    await expectStatusNot(page, /Sending…/);
    await expect(composer(page)).toHaveValue("keep this text");
    await expect(composer(page)).toBeEditable();
    await expect(chips(page)).toHaveCount(1);

    // Exactly one chat/send left the page; no receipt came back.
    await expect.poll(() => sent.slice(from).filter(frame => frame.command === "chat/send").length).toBe(1);
    expect(received.slice(receivedFrom).filter(frame => frame.t === "receipt")).toEqual([]);
    await new Promise(resolve => setTimeout(resolve, 250));
    expect(promptBlocks((await ctx.markerLines()).slice(markerFrom))).toBe(0);

    // Remove the chip, and the next send is delivered normally.
    await chips(page).first().locator(".attachment-remove").click();
    await expect(chips(page)).toHaveCount(0, { timeout: 30_000 });
    await composer(page).fill("plain text");
    await composer(page).press("Enter");
    await expect.poll(async () => {
      const lines = (await ctx.markerLines()).slice(markerFrom);
      return lines.find(line => line.startsWith("prompt-text "));
    }, { timeout: 30_000 }).toBe("prompt-text plain text");
    await expectStatusNot(page, LOCKED);

    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("the refusal sentence stays on one line at 240 px without horizontal overflow", async ({ page }) => {
  test.setTimeout(120_000);
  const ctx = await uploadServer("image");
  const errors = recordErrors(page);
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(attach(page)).toBeVisible({ timeout: 30_000 });
    await pick(page);
    await composer(page).fill("keep this text");
    await composer(page).press("Enter");
    await expect(status(page)).toHaveText(LOCKED, { timeout: 30_000 });

    await page.setViewportSize({ width: 240, height: 800 });
    const metrics = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
    }));
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.viewport);
    await expect(status(page)).toHaveText(LOCKED);

    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("an attachments-only send reaches a fully capable agent", async ({ page }) => {
  test.setTimeout(120_000);
  const ctx = await uploadServer("image,audio,embedded");
  const errors = recordErrors(page);
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(attach(page)).toBeVisible({ timeout: 30_000 });
    await pick(page);
    await expect(composer(page)).toHaveValue("");

    const markerFrom = (await ctx.markerLines()).length;
    await composer(page).press("Enter");

    await expect.poll(async () => {
      const lines = (await ctx.markerLines()).slice(markerFrom);
      return blocksOf(lines)?.map(block => block.type).join(",");
    }, { timeout: 30_000 }).toBe("text,resource");
    await expect(chips(page)).toHaveCount(0, { timeout: 30_000 });
    await expect(page.locator("[data-role='message-bar'] .mbar-line .mbar-glyph[data-severity='error']")).toHaveCount(0);

    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});
