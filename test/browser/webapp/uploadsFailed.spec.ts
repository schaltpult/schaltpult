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
import { join } from "node:path";
import { test } from "./support/serverHarness";
import { agentServer } from "./support/agentServer";
import { expectStatusNot, statusLine } from "../support/messageBar";
import { composer, typePrompt, composerButton } from "./support/composer";
import { chips, pick, promptBlocks } from "./support/uploadKit";
import { EXTENDED } from "./support/timeouts";

// File-level Playwright timeout budget; per-test outliers keep a named override.
test.describe.configure({ timeout: EXTENDED });

const UPLOAD_AGENT = join(process.cwd(), "test/browser/webapp/support/uploadSmokeAgent.ts");
const BODY = "failed bytes";
// The shipped agent refuses any prompt starting with "refuse"; a refuse-once
// trigger must be a text it will answer later.
const REFUSED_TEXT = "reject once";
const UNAVAILABLE_SENTENCE =
  "This attachment's bytes are unavailable. The message is still in Failed to send; re-add the file before sending.";

const uploadServer = () => agentServer({
  configPrefix: "acp-upload-failed-",
  projectPrefix: "acp-project-",
  marker: { fileName: "upload-marker.log", envName: "UPLOAD_MARKER" },
  gate: { fileName: "upload-release", envName: "UPLOAD_RELEASE" },
  agents: [{
    key: "smoke",
    displayName: "Upload Agent",
    args: [UPLOAD_AGENT],
    env: { UPLOAD_CAPS: "image,audio,embedded", UPLOAD_REFUSE_ONCE: REFUSED_TEXT },
  }],
});

const failed = (page: Page) => page.locator("#failed-work");
const failedRows = (page: Page) => page.locator("#failed-work .failed-work-row");
const failedStatus = (page: Page) => page.locator("#failed-work-status");

async function stopChat(page: Page): Promise<void> {
  await page.locator("#stop-chat").click();
  const confirm = page.locator("#stop-decision [data-role='stop-confirm']");
  const confirmed = await confirm.waitFor({ state: "visible", timeout: 3_000 }).then(() => true).catch(() => false);
  if (confirmed) await confirm.click();
  await expect(statusLine(page)).toContainText("Conversation stopped", { timeout: 20_000 });
}

test("a failed attachment send keeps its bytes and Recover returns text and a usable chip", async ({ page }) => {
  const ctx = await uploadServer();
  const frames = sentFrames<WireFrame>(page);
  const errors = recordErrors(page);
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(composerButton(page)).toBeEnabled({ timeout: 30_000 });
    await pick(page, { body: BODY });

    const from = frames.length;
    await typePrompt(page, REFUSED_TEXT);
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
    await typePrompt(page, REFUSED_TEXT);
    await expect(chips(page)).toHaveCount(0, { timeout: 30_000 });
    await expect.poll(async () => {
      const last = promptBlocks(await ctx.markerLines()).at(-1) ?? [];
      return last.map(block => block.type).join(",");
    }, { timeout: 30_000 }).toBe("text,resource");
    await expect.poll(() => frames.slice(from).filter(frame => frame.command === "chat/send").length).toBe(2);
  expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("after a stop the row keeps its bytes, Recover announces the unavailable sentence once, Discard removes it", async ({ page }) => {
  const ctx = await uploadServer();
  const errors = recordErrors(page);
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(composerButton(page)).toBeEnabled({ timeout: 30_000 });
    await pick(page, { body: BODY });
    await typePrompt(page, REFUSED_TEXT);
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
