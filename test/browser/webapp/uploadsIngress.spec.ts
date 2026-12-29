// 55-03 (UP-01, UP-03): real-Chromium ingress evidence. Real WebSocket, real
// server and a real stdio agent; no route interception and no DOM stubs. A
// clipboard File becomes one image chip, a mixed picker batch keeps the small
// chip and its accumulated note, and hostile names stay inert text.
import { expect } from "@playwright/test";
import { sentFrames, type WireFrame } from "./support/frames";
import { recordErrors } from "./support/pageErrors";
import { openChat as openChatShared } from "./support/openChat";
import { test } from "./support/serverHarness";
import { barEntry, statusLine } from "../support/messageBar";
import { uploadServer as sharedUploadServer } from "./support/uploadAgentServer";
import { PNG_1X1_HEX, attach, chips, fileInput, fileNote, pastePng } from "./support/uploadKit";
import { MEDIUM } from "./support/timeouts";

// File-level Playwright timeout budget; per-test outliers keep a named override.
test.describe.configure({ timeout: MEDIUM });

const uploadServer = () => sharedUploadServer({ configPrefix: "acp-ingress-", projectPrefix: "acp-ingress-project-" });

test("a clipboard File becomes one image chip and one bounded paste wire frame", async ({ page }) => {
  const ctx = await uploadServer();
  const frames = sentFrames<WireFrame>(page);
  const errors = recordErrors(page);
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(attach(page)).toBeVisible({ timeout: 30_000 });

    await pastePng(page, PNG_1X1_HEX);
    await expect(chips(page)).toHaveCount(1);
    const chip = chips(page).first();
    await expect(chip.locator(".attach-glyph")).toHaveText("◈");
    await expect(chip).toHaveAttribute("aria-label", /, image$/);

    await expect.poll(
      () => frames.filter(frame => frame.command === "chat/attach-paste-image").length,
      { timeout: 10_000 },
    ).toBe(1);
    const wire = frames.find(frame => frame.command === "chat/attach-paste-image")!;
    expect(Object.keys(wire).sort()).toEqual(["bytesBase64", "chatId", "command", "fileName", "mime", "projectId"]);
    expect(wire.mime).toBe("image/png");
    for (const key of ["fsPath", "path", "uri", "handle"]) expect(wire).not.toHaveProperty(key);
  expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a mixed picker batch keeps one chip and one accumulated large-file note", async ({ page }) => {
  const ctx = await uploadServer();
  const errors = recordErrors(page);
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(attach(page)).toBeVisible({ timeout: 30_000 });
    const small = { name: "small.txt", mimeType: "text/plain", buffer: Buffer.from("hello") };
    const large = { name: "big.txt", mimeType: "text/plain", buffer: Buffer.alloc(3 * 1024 * 1024, 0x61) };
    await fileInput(page).setInputFiles([small, large]);
    await expect(chips(page)).toHaveCount(1);
    await expect(chips(page).first().locator(".attach-name")).toHaveText("small.txt");
    await expect(chips(page)).toHaveCount(1);

    // The host pushes an accumulated picker notice; the accepted small chip
    // cannot retire it.
    await expect(fileNote(page)).toHaveText("big.txt is larger than 2 MB and was not added.", { timeout: 10_000 });
    await expect(chips(page)).toHaveCount(1);
  expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a spoofed audio file produces no chip and a visible host notice", async ({ page }) => {
  const ctx = await uploadServer();
  const errors = recordErrors(page);
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(attach(page)).toBeVisible({ timeout: 30_000 });
    await fileInput(page).setInputFiles({
      name: "song.mp3",
      mimeType: "audio/mpeg",
      buffer: Buffer.from("this is not audio at all"),
    });
    await expect(statusLine(page)).toHaveText("File not attached: The file contents do not match an audio file.", { timeout: 10_000 });
    await expect(await barEntry(page, "File not attached: The file contents do not match an audio file.")).toHaveCount(1);
    await expect(chips(page)).toHaveCount(0);
  expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("hostile chip names stay plain text with no injected script, svg or img element", async ({ page }) => {
  const ctx = await uploadServer();
  const errors = recordErrors(page);
  const dialogs: string[] = [];
  page.on("dialog", dialog => { dialogs.push(dialog.message()); void dialog.dismiss(); });
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(attach(page)).toBeVisible({ timeout: 30_000 });
    const names = [
      '<script>alert(1)</script>.txt',
      '<svg onload="alert(1)">.txt',
      `${"n".repeat(252)}.txt`, // exactly 256 characters
    ];
    for (const name of names) {
      await fileInput(page).setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from("plain") });
    }
    await expect(chips(page)).toHaveCount(names.length);
    const rendered = await chips(page).locator(".attach-name").allTextContents();
    // Chromium's File() constructor sanitizes a leading "<script>" itself;
    // the host still writes exactly the resulting name as plain text.
    expect(rendered[0]).toMatch(/^script>\.txt$/);
    expect(rendered[1]).toBe('<svg onload="alert(1)">.txt');
    expect(rendered[2]).toHaveLength(256);
    for (const name of rendered) {
      const chip = chips(page).filter({ has: page.locator(".attach-name", { hasText: name }) }).first();
      await expect(chip.locator(".attach-name")).toHaveText(name);
      await expect(chip).toHaveAttribute("aria-label", new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
      expect(name).not.toMatch(/[\u0000-\u001f\u007f]/);
    }
    await expect(page.locator("[data-role='attachment-row'] script")).toHaveCount(0);
    await expect(page.locator("[data-role='attachment-row'] svg")).toHaveCount(0);
    await expect(page.locator("[data-role='attachment-row'] img")).toHaveCount(0);
    await expect(fileNote(page)).toHaveCount(1); // region exists, text empty
    expect(dialogs).toEqual([]);
  expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});
