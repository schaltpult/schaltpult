// 55-06 (UP-06, AM-14): real-Chromium evidence that a failed attachment send
// keeps its bytes and that the conservative stopped-chat refusal is visible.
// Case 1: the row keeps its descriptor, Recover returns the text and a usable
// chip, and the resend delivers the same embedded block. Case 2: after a stop
// the row survives, Recover announces the locked unavailable sentence once and
// keeps the row, and Discard removes it. No DOM stubs, no route interception.
import { expect, type Page } from "@playwright/test";
import { sentFrames, type WireFrame } from "./support/frames";
import { recordErrors } from "./support/pageErrors";
import { openChat as openChatShared } from "./support/openChat";
import { mkdtemp, writeFile, readFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServerWith, test } from "./support/serverHarness";
import { expectStatusNot, statusLine } from "../support/messageBar";
import { createMarkerReader } from "../../support/serverWaits.js";

const UPLOAD_AGENT = join(process.cwd(), "test/browser/webapp/support/uploadSmokeAgent.ts");
const BODY = "failed bytes";
// The shipped agent refuses any prompt starting with "refuse"; a refuse-once
// trigger must be a text it will answer later.
const REFUSED_TEXT = "reject once";
const UNAVAILABLE_SENTENCE =
  "This attachment's bytes are unavailable. The message is still in Failed to send; re-add the file before sending.";

async function uploadServer() {
  const configDir = await mkdtemp(join(tmpdir(), "acp-upload-failed-"));
  const configPath = join(configDir, "agents.json");
  const markerPath = join(configDir, "upload-marker.log");
  const releasePath = join(configDir, "upload-release");
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  await writeFile(configPath, JSON.stringify({
    smoke: {
      command: process.execPath,
      args: [UPLOAD_AGENT],
      displayName: "Upload Agent",
      env: {
        UPLOAD_MARKER: markerPath,
        UPLOAD_RELEASE: releasePath,
        UPLOAD_CAPS: "image,audio,embedded",
        UPLOAD_REFUSE_ONCE: REFUSED_TEXT,
      },
    },
  }));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  const markerLines = createMarkerReader(markerPath);
  return { server, project, markerLines, dispose: () => server.dispose() };
}

type Ctx = Awaited<ReturnType<typeof uploadServer>>;

const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");
const fileInput = (page: Page) => page.locator("[data-role='composer-file-input']");
const chips = (page: Page) => page.locator("[data-role='attachment-row'] .attachment-chip");
const failed = (page: Page) => page.locator("#failed-work");
const failedRows = (page: Page) => page.locator("#failed-work .failed-work-row");
const failedStatus = (page: Page) => page.locator("#failed-work-status");

async function pick(page: Page): Promise<void> {
  await fileInput(page).setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from(BODY) });
  await expect(chips(page)).toHaveCount(1, { timeout: 30_000 });
}

async function send(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

const blocksOf = async (ctx: Ctx): Promise<Array<Array<Record<string, unknown>>>> =>
  (await ctx.markerLines())
    .filter(line => line.startsWith("prompt-blocks "))
    .map(line => JSON.parse(line.slice("prompt-blocks ".length)) as Array<Record<string, unknown>>);

async function stopChat(page: Page): Promise<void> {
  await page.locator("#stop-chat").click();
  const confirm = page.locator("#stop-decision [data-role='stop-confirm']");
  const confirmed = await confirm.waitFor({ state: "visible", timeout: 3_000 }).then(() => true).catch(() => false);
  if (confirmed) await confirm.click();
  await expect(statusLine(page)).toContainText("Conversation stopped", { timeout: 20_000 });
}

test("a failed attachment send keeps its bytes and Recover returns text and a usable chip", async ({ page }) => {
  test.setTimeout(150_000);
  const ctx = await uploadServer();
  const frames = sentFrames<WireFrame>(page);
  const errors = recordErrors(page);
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 30_000 });
    await pick(page);

    const from = frames.length;
    await send(page, REFUSED_TEXT);
    await expect(failedRows(page)).toHaveCount(1, { timeout: 30_000 });
    const row = failedRows(page).first();
    await expect(row.locator(".failed-work-outcome")).toHaveText("Not delivered");

    // The detail carries the descriptor and no byte copy: the bytes are held.
    await row.locator(".failed-work-detail").click();
    await expect(row.locator(".failed-work-attachments")).toContainText("notes.txt (file");
    await expect(row.locator(".failed-work-attachments")).not.toContainText("bytes are unavailable");

    const promptsBefore = (await ctx.markerLines()).filter(line => line.startsWith("prompt-blocks ")).length;
    await row.locator(".failed-work-recover").click();
    await expect(composer(page)).toHaveValue(REFUSED_TEXT, { timeout: 30_000 });
    await expect(chips(page)).toHaveCount(1, { timeout: 30_000 });
    await expect(failed(page)).toBeHidden();
    await expect(failedStatus(page)).toHaveText("Recovered the failed message into this tab's draft. It is not sent.");
    await expectStatusNot(page, "bytes are unavailable", { contains: true });
    expect((await ctx.markerLines()).filter(line => line.startsWith("prompt-blocks ")).length).toBe(promptsBefore);

    // The resent draft delivers the same embedded block.
    await send(page, REFUSED_TEXT);
    await expect(chips(page)).toHaveCount(0, { timeout: 30_000 });
    await expect.poll(async () => {
      const blocks = await blocksOf(ctx);
      const last = blocks[blocks.length - 1] ?? [];
      return last.map(block => block.type).join(",");
    }, { timeout: 30_000 }).toBe("text,resource");
    await expect.poll(() => frames.slice(from).filter(frame => frame.command === "chat/send").length).toBe(2);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("after a stop the row keeps its bytes, Recover announces the unavailable sentence once, Discard removes it", async ({ page }) => {
  test.setTimeout(150_000);
  const ctx = await uploadServer();
  const errors = recordErrors(page);
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(page.locator("[data-role='composer-btn']")).toBeEnabled({ timeout: 30_000 });
    await pick(page);
    await send(page, REFUSED_TEXT);
    await expect(failedRows(page)).toHaveCount(1, { timeout: 30_000 });

    await stopChat(page);
    await expect(failed(page)).toBeVisible();
    await expect(failedRows(page)).toHaveCount(1);
    await expect(failedRows(page).first().locator(".failed-work-preview")).toHaveText(REFUSED_TEXT);

    // The conservative refusal: one locked sentence, the row and its text stay.
    await failedRows(page).first().locator(".failed-work-recover").click();
    await expect(failedStatus(page)).toHaveText(UNAVAILABLE_SENTENCE, { timeout: 30_000 });
    await expect(failedRows(page)).toHaveCount(1);
    await expectStatusNot(page, "Couldn't recover", { contains: true });
    // Nothing is copied into the retained slot either: no reduced destination.
    const stoppedText = page.locator("[data-role='stopped-text']");
    if (await stoppedText.count() > 0) await expect(stoppedText).not.toHaveValue(REFUSED_TEXT);

    // A second attempt announces again only because the user asked again.
    await failedRows(page).first().locator(".failed-work-recover").click();
    await expect(failedStatus(page)).toHaveText(UNAVAILABLE_SENTENCE);

    await failedRows(page).first().locator(".failed-work-discard").first().click();
    await failedRows(page).first().locator(".failed-work-confirm .failed-work-discard").click();
    await expect(failedRows(page)).toHaveCount(0, { timeout: 30_000 });
    await expect(failedStatus(page)).toHaveText("Discarded the failed message.");
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});
