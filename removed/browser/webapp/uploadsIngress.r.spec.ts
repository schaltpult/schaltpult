// Extracted from ./uploadsIngress.spec.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 55-03 (UP-01, UP-03): real-Chromium ingress evidence. Real WebSocket, real
// server and a real stdio agent; no route interception and no DOM stubs. A
// clipboard File becomes one image chip, a mixed picker batch keeps the small
// chip and its accumulated note, and hostile names stay inert text.
import { expect, type Page } from "@playwright/test";
import { recordErrors } from "./support/pageErrors";
import { openChat as openChatShared } from "./support/openChat";
import { test } from "./support/serverHarness";
import { listEntry, statusLine } from "../support/messageBar";
import { uploadServer as sharedUploadServer } from "./support/uploadAgentServer";

const PNG_1X1_HEX =
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489" +
  "0000000d4944415478da63fcffff3f0000050002ff9c0f3f0000000049454e44ae426082";

const uploadServer = () => sharedUploadServer({ configPrefix: "acp-ingress-", projectPrefix: "acp-ingress-project-" });

const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");
const attach = (page: Page) => page.locator("[data-role='composer-attach']");
const chips = (page: Page) => page.locator("[data-role='attachment-row'] .attachment-chip");

async function pastePng(page: Page, bytesHex: string, mime = "image/png"): Promise<void> {
  await page.evaluate(({ hex, mime }) => {
    const raw = Uint8Array.from(hex.match(/../g)!, pair => parseInt(pair, 16));
    const dt = new DataTransfer();
    dt.items.add(new File([raw], "pasted.png", { type: mime }));
    const target = document.querySelector("textarea[data-role='composer-input']") as HTMLTextAreaElement | null;
    if (target === null) throw new Error("composer textarea missing");
    target.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  }, { hex: bytesHex, mime });
}

test("a second invalid paste replaces the first paste notice", async ({ page }) => {
  test.setTimeout(120_000);
  const ctx = await uploadServer();
  const errors = recordErrors(page);
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(attach(page)).toBeVisible({ timeout: 30_000 });
    const notImage = Buffer.from("this is not a supported image").toString("hex");
    await pastePng(page, notImage);
    await expect(statusLine(page)).toContainText("Image not attached:", { timeout: 10_000 });
    await pastePng(page, notImage);
    // One paste slot: the second rejection replaces the first entry (counted once).
    await expect(listEntry(page, "Image not attached:")).toHaveCount(1);
    await expect(statusLine(page)).toContainText("Image not attached:");
    await expect(chips(page)).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});
