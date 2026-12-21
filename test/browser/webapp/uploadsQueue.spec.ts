// 55-05 (UP-06): real-Chromium evidence that a queued send keeps its bytes.
// The queue strip shows the count-only +N file(s) suffix (never a name, handle
// or base64), the row survives a reload, and a later Remove or delivery keeps
// exactly the untouched item. Real built server, real WebSocket, real stdio
// agent — no DOM stubs, no route interception.
import { expect, type Page } from "@playwright/test";
import { sentFrames, type WireFrame } from "./support/frames";
import { recordErrors } from "./support/pageErrors";
import { openChat as openChatShared } from "./support/openChat";
import { mkdtemp, writeFile, readFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServerWith, test } from "./support/serverHarness";
import { createMarkerReader } from "../../support/serverWaits.js";

const UPLOAD_AGENT = join(process.cwd(), "test/browser/webapp/support/uploadSmokeAgent.ts");

const BODY = "queued bytes";

async function queueServer() {
  const configDir = await mkdtemp(join(tmpdir(), "acp-upload-queue-"));
  const configPath = join(configDir, "agents.json");
  const markerPath = join(configDir, "upload-marker.log");
  const releasePath = join(configDir, "upload-release");
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  await writeFile(configPath, JSON.stringify({
    smoke: {
      command: process.execPath,
      args: [UPLOAD_AGENT],
      displayName: "Upload Agent",
      env: { UPLOAD_MARKER: markerPath, UPLOAD_RELEASE: releasePath, UPLOAD_CAPS: "image,audio,embedded" },
    },
  }));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  const markerLines = createMarkerReader(markerPath);
  return {
    server,
    project,
    markerLines,
    release: async (): Promise<void> => { await writeFile(releasePath, "go"); },
    dispose: () => server.dispose(),
  };
}

type Ctx = Awaited<ReturnType<typeof queueServer>>;

const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");
const attach = (page: Page) => page.locator("[data-role='composer-attach']");
const fileInput = (page: Page) => page.locator("[data-role='composer-file-input']");
const chips = (page: Page) => page.locator("[data-role='attachment-row'] .attachment-chip");
const queueItems = (page: Page) => page.locator("[data-role='queue-preview'] .queue-item");
const queueRow = (page: Page, text: string) => queueItems(page).filter({ hasText: text });

async function pick(page: Page): Promise<void> {
  await fileInput(page).setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from(BODY) });
  await expect(chips(page)).toHaveCount(1);
}

async function send(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

const blocksOf = async (ctx: Ctx): Promise<Array<Array<Record<string, unknown>>>> =>
  (await ctx.markerLines())
    .filter(line => line.startsWith("prompt-blocks "))
    .map(line => JSON.parse(line.slice("prompt-blocks ".length)) as Array<Record<string, unknown>>);

async function holdTurn(page: Page, ctx: Ctx): Promise<void> {
  await openChatShared(page, ctx.server.url, ctx.project);
  await expect(attach(page)).toBeVisible({ timeout: 30_000 });
  await send(page, "hold one");
  await expect.poll(async () => (await ctx.markerLines()).includes("prompt-text hold one"), { timeout: 30_000 }).toBe(true);
}

test("a busy send queues its bytes: the row shows +1 file(s) and no name, handle or base64", async ({ page }) => {
  test.setTimeout(120_000);
  const ctx = await queueServer();
  const frames = sentFrames<WireFrame>(page);
  const errors = recordErrors(page);
  try {
    await holdTurn(page, ctx);
    await pick(page);

    const from = frames.length;
    await send(page, "queued with file");
    const row = queueRow(page, "queued with file");
    await expect(row).toHaveCount(1, { timeout: 30_000 });
    await expect(row.locator(".queue-text")).toHaveText("queued with file");
    await expect(row.locator(".queue-files")).toHaveText("+1 file(s)");

    // The composer clears text and chips only after the accepted receipt, and
    // the row itself carries no attachment identity.
    await expect(composer(page)).toHaveValue("");
    await expect(chips(page)).toHaveCount(0, { timeout: 30_000 });
    await expect(row).not.toContainText("notes.txt");
    const rowText = await row.textContent();
    expect(rowText).not.toContain(BODY);
    expect(rowText).not.toContain("up-");

    await expect.poll(() => frames.slice(from).filter(frame => frame.command === "chat/send").length, { timeout: 10_000 }).toBe(1);
    const wire = frames.slice(from).find(frame => frame.command === "chat/send")!;
    expect(wire.text).toBe("queued with file");
    expect((wire.attachmentIds as string[])[0]).toMatch(/^up-[0-9a-f]{8}-\d+$/);
    expect(JSON.stringify(wire)).not.toContain("notes.txt");
    expect(Object.keys(wire).sort()).toEqual(["actionId", "attachmentIds", "chatId", "command", "projectId", "text"]);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a reload keeps the queued row and the bytes deliver once after release", async ({ page }) => {
  test.setTimeout(120_000);
  const ctx = await queueServer();
  const errors = recordErrors(page);
  try {
    await holdTurn(page, ctx);
    await pick(page);
    await send(page, "queued with file");
    await expect(queueRow(page, "queued with file").locator(".queue-files")).toHaveText("+1 file(s)", { timeout: 30_000 });

    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await expect(page.locator("#stop-chat")).toBeVisible({ timeout: 30_000 });
    const row = queueRow(page, "queued with file");
    await expect(row).toHaveCount(1, { timeout: 30_000 });
    await expect(row.locator(".queue-files")).toHaveText("+1 file(s)");

    await ctx.release();
    await expect.poll(async () => (await ctx.markerLines()).includes("prompt-text queued with file"), { timeout: 30_000 }).toBe(true);
    const blocks = (await blocksOf(ctx)).at(-1)!;
    expect(blocks.map(block => block.type)).toEqual(["text", "resource"]);
    expect(blocks[1]!.textLength).toBe(Buffer.byteLength(BODY));
    await expect(queueItems(page)).toHaveCount(0, { timeout: 30_000 });
    expect((await ctx.markerLines()).filter(line => line === "prompt-text queued with file")).toHaveLength(1);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("Remove drops one queued item via the host projection while the other still delivers its block", async ({ page }) => {
  test.setTimeout(150_000);
  const ctx = await queueServer();
  const frames = sentFrames<WireFrame>(page);
  const errors = recordErrors(page);
  try {
    await holdTurn(page, ctx);
    // First queued item has no bytes, the second carries the file.
    await send(page, "queued text only");
    await expect(queueRow(page, "queued text only")).toHaveCount(1, { timeout: 30_000 });
    await pick(page);
    await send(page, "queued with file");
    await expect(queueRow(page, "queued with file").locator(".queue-files")).toHaveText("+1 file(s)", { timeout: 30_000 });
    await expect(queueItems(page)).toHaveCount(2);

    const from = frames.length;
    await queueRow(page, "queued text only").locator(".queue-remove").click();
    await expect.poll(() => frames.slice(from).filter(frame => frame.command === "chat/queue-remove").length, { timeout: 10_000 }).toBe(1);
    await expect(queueRow(page, "queued text only")).toHaveCount(0, { timeout: 10_000 });
    await expect(queueRow(page, "queued with file")).toHaveCount(1);

    await ctx.release();
    await expect.poll(async () => (await ctx.markerLines()).includes("prompt-text queued with file"), { timeout: 30_000 }).toBe(true);
    const blocks = (await blocksOf(ctx)).at(-1)!;
    expect(blocks.map(block => block.type)).toEqual(["text", "resource"]);
    await expect(queueItems(page)).toHaveCount(0, { timeout: 30_000 });
    expect((await ctx.markerLines()).includes("prompt-text queued text only")).toBe(false);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});
