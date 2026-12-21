// 55-01 (UP-01/UP-02, AM-14): real-Chromium evidence for browser byte
// uploads. A real file picker, the real built server, the real WebSocket and a
// real stdio agent — no DOM stubs, no route interception. The wire carries only
// opaque ids, names and sizes; the bytes stay host-side and reach the agent as
// an embedded resource block.
import { expect, type Page } from "@playwright/test";
import { sentFrames, type WireFrame } from "./support/frames";
import { recordErrors } from "./support/pageErrors";
import { openChat as openChatShared } from "./support/openChat";
import { test } from "./support/serverHarness";
import { expectStatusNot, statusLine } from "../support/messageBar";
import { uploadServer as sharedUploadServer } from "./support/uploadAgentServer";

const BODY = "tracer bytes";

const uploadServer = () => sharedUploadServer({ configPrefix: "acp-upload-", projectPrefix: "acp-project-" });

type Ctx = Awaited<ReturnType<typeof uploadServer>>;

const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");
const attach = (page: Page) => page.locator("[data-role='composer-attach']");
const fileInput = (page: Page) => page.locator("[data-role='composer-file-input']");
const chips = (page: Page) => page.locator("[data-role='attachment-row'] .attachment-chip");

/** Pick one local file through the composer's hidden input. */
async function pick(page: Page): Promise<void> {
  await fileInput(page).setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from(BODY) });
  await expect(chips(page)).toHaveCount(1);
}

const blocksOf = (lines: string[]): Array<Record<string, unknown>> | undefined => {
  const line = lines.find(candidate => candidate.startsWith("prompt-blocks "));
  return line === undefined ? undefined : JSON.parse(line.slice("prompt-blocks ".length)) as Array<Record<string, unknown>>;
};

test("Attach appears with capabilities and a picked file becomes one chip on the wire", async ({ page }) => {
  test.setTimeout(120_000);
  const ctx = await uploadServer();
  const frames = sentFrames<WireFrame>(page);
  const errors = recordErrors(page);
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    // Capabilities are a host fact: the control is absent until initialize
    // reported promptCapabilities.
    await expect(attach(page)).toBeVisible({ timeout: 30_000 });

    await pick(page);
    const chip = chips(page).first();
    await expect(chip.locator(".attach-name")).toHaveText("notes.txt");
    await expect(chip.locator(".attach-size")).toHaveText("12 B");
    await expect(chip.locator(".attachment-remove")).toHaveCount(1);

    await expect.poll(
      () => frames.filter(frame => frame.command === "chat/attach-client-file").length,
      { timeout: 10_000 },
    ).toBe(1);
    const wire = frames.find(frame => frame.command === "chat/attach-client-file")!;
    expect(Object.keys(wire).sort()).toEqual(["bytesBase64", "chatId", "command", "mimeType", "name", "projectId"]);
    expect(wire.name).toBe("notes.txt");
    expect(wire.mimeType).toBe("text/plain");
    // No path, no temp dir, no handle other than the chat id.
    expect(JSON.stringify(wire)).not.toContain(ctx.configDir);
    expect(JSON.stringify(wire)).not.toContain(ctx.project);
    for (const key of ["fsPath", "path", "uri", "handle"]) expect(wire).not.toHaveProperty(key);

    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("Send delivers an embedded block, then clears the composer after the accepted receipt", async ({ page }) => {
  test.setTimeout(120_000);
  const ctx = await uploadServer();
  const frames = sentFrames<WireFrame>(page);
  const errors = recordErrors(page);
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(attach(page)).toBeVisible({ timeout: 30_000 });
    await pick(page);

    const from = frames.length;
    const markerFrom = (await ctx.markerLines()).length;
    await composer(page).fill("read this");
    await composer(page).press("Enter");

    await expect.poll(() => frames.slice(from).some(frame => frame.command === "chat/send"), { timeout: 10_000 }).toBe(true);
    const send = frames.slice(from).find(frame => frame.command === "chat/send")!;
    expect(send.text).toBe("read this");
    expect(Array.isArray(send.attachmentIds)).toBe(true);
    expect((send.attachmentIds as string[])[0]).toMatch(/^up-[0-9a-f]{8}-\d+$/);
    expect((send.attachmentIds as string[]).length).toBe(1);

    // Both the text arena and the chips clear only after the host accepted.
    await expect(composer(page)).toHaveValue("");
    await expect(chips(page)).toHaveCount(0, { timeout: 30_000 });
    await expectStatusNot(page, /Sending…/);

    await expect.poll(async () => {
      const lines = (await ctx.markerLines()).slice(markerFrom);
      return blocksOf(lines)?.map(block => block.type).join(",");
    }, { timeout: 30_000 }).toBe("text,resource");
    const lines = (await ctx.markerLines()).slice(markerFrom);
    expect(lines.find(line => line.startsWith("prompt-text "))).toBe(`prompt-text read this`);

    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("Remove sends only the opaque id and clears the row after the host frame", async ({ page }) => {
  test.setTimeout(120_000);
  const ctx = await uploadServer();
  const frames = sentFrames<WireFrame>(page);
  const errors = recordErrors(page);
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(attach(page)).toBeVisible({ timeout: 30_000 });
    await pick(page);

    const from = frames.length;
    await chips(page).first().locator(".attachment-remove").click();
    await expect(chips(page)).toHaveCount(0, { timeout: 30_000 });

    const removed = frames.slice(from).filter(frame => frame.command === "chat/attach-remove");
    expect(removed.length).toBe(1);
    expect(removed[0]!.attachmentId).toMatch(/^up-[0-9a-f]{8}-\d+$/);
    expect(Object.keys(removed[0]!).sort()).toEqual(["attachmentId", "chatId", "command", "projectId"]);
    // Focus falls back to the Attach button (shipped ladder).
    await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-role") ?? null)).toBe("composer-attach");

    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});
