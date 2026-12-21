// 55-04 (UP-04): real-Chromium evidence for URI-only paste refusal, with the
// real server process instrumented for any read touching a unique sentinel.
import { expect, type Page } from "@playwright/test";
import { mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openChat as openChatShared } from "./support/openChat";
import { startServerWith, test } from "./support/serverHarness";
import { barLine, statusGlyph } from "../support/messageBar";
import { statusLine } from "../support/messageBar";

const PROBE_SERVER = join(process.cwd(), "test/browser/webapp/support/uploadProbeServer.ts");
const UPLOAD_AGENT = join(process.cwd(), "test/browser/webapp/support/uploadSmokeAgent.ts");
const PNG_1X1_HEX =
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489" +
  "0000000d4944415478da63fcffff3f0000050002ff9c0f3f0000000049454e44ae426082";
const SENTENCE =
  "Image not attached: file paths copied from a file manager can't be attached here. Choose the file again with Attach files.";

type WireFrame = { command?: string; t?: string; [key: string]: unknown };

async function probeServer() {
  const configDir = await mkdtemp(join(tmpdir(), "acp-uri-probe-"));
  const configPath = join(configDir, "agents.json");
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-uri-project-")));
  const token = `uri-probe-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  await writeFile(configPath, JSON.stringify({
    smoke: {
      command: process.execPath,
      args: [UPLOAD_AGENT],
      displayName: "Upload Agent",
      env: { UPLOAD_MARKER: join(configDir, "upload-marker.log"), UPLOAD_CAPS: "image,audio,embedded" },
    },
  }));
  const server = await startServerWith({
    script: PROBE_SERVER,
    env: { SCHALTPULT_CONFIG: configPath, ACP_FS_PROBE_TOKEN: token },
  });
  return { server, project, token, dispose: () => server.dispose() };
}

const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");
const status = (page: Page) => statusLine(page);
const chips = (page: Page) => page.locator("[data-role='attachment-row'] .attachment-chip");

function framesOf(page: Page): { sent: WireFrame[]; received: WireFrame[] } {
  const trace = { sent: [] as WireFrame[], received: [] as WireFrame[] };
  page.on("websocket", ws => {
    ws.on("framesent", event => {
      try { trace.sent.push(JSON.parse((event as { payload: string }).payload) as WireFrame); } catch { /* non-JSON */ }
    });
    ws.on("framereceived", event => {
      try { trace.received.push(JSON.parse((event as { payload: string }).payload) as WireFrame); } catch { /* non-JSON */ }
    });
  });
  return trace;
}

async function pasteUri(page: Page, uri: string): Promise<void> {
  await page.evaluate(value => {
    const dt = new DataTransfer();
    dt.setData("text/uri-list", value);
    dt.setData("text/plain", value);
    const target = document.querySelector("textarea[data-role='composer-input']") as HTMLTextAreaElement | null;
    if (target === null) throw new Error("composer textarea missing");
    target.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  }, uri);
}

async function pasteProse(page: Page, text: string): Promise<void> {
  await page.evaluate(value => {
    const dt = new DataTransfer();
    dt.setData("text/plain", value);
    const target = document.querySelector("textarea[data-role='composer-input']") as HTMLTextAreaElement | null;
    if (target === null) throw new Error("composer textarea missing");
    target.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  }, text);
}

async function pastePng(page: Page): Promise<void> {
  await page.evaluate(hex => {
    const raw = Uint8Array.from(hex.match(/../g)!, pair => parseInt(pair, 16));
    const dt = new DataTransfer();
    dt.items.add(new File([raw], "proof.png", { type: "image/png" }));
    const target = document.querySelector("textarea[data-role='composer-input']") as HTMLTextAreaElement | null;
    if (target === null) throw new Error("composer textarea missing");
    target.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  }, PNG_1X1_HEX);
}

async function proveProbeLive(page: Page, ctx: Awaited<ReturnType<typeof probeServer>>): Promise<void> {
  await page.evaluate(directory => {
    const origin = window.location.origin;
    return fetch(`${origin}/api/projects/select`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ directory }),
      credentials: "same-origin",
    }).catch(() => undefined);
  }, `/srv/${ctx.token}/positive-control`);
  await expect.poll(
    () => ctx.server.stderr().filter(line => line.startsWith("fs-probe:")).length,
    { timeout: 15_000 },
  ).toBeGreaterThan(0);
}

test("URI-only paste refuses visibly with zero server filesystem calls", async ({ page }) => {
  test.setTimeout(120_000);
  const ctx = await probeServer();
  const trace = framesOf(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(composer(page)).toBeVisible({ timeout: 30_000 });
    await proveProbeLive(page, ctx);
    const probeBefore = ctx.server.stderr().filter(line => line.startsWith("fs-probe:")).length;

    await composer(page).fill("keep me");
    await page.locator("[data-role='composer-file-input']").setInputFiles({
      name: "already.txt", mimeType: "text/plain", buffer: Buffer.from("held"),
    });
    await expect(chips(page)).toHaveCount(1);
    const sentBefore = trace.sent.length;
    const receivedBefore = trace.received.length;
    // The accepted chip's id is stable across its pending and ready pushes.
    const heldId = (trace.received.filter(frame => frame.t === "chat-attachments").at(-1)!.attachments as Array<{ id: string }>)[0]!.id;
    const uri = `file:///srv/${ctx.token}/secret.png`;
    await pasteUri(page, uri);

    await expect(barLine(page)).toContainText(SENTENCE, { timeout: 10_000 });
    await expect(status(page)).toHaveText(SENTENCE, { timeout: 10_000 });
    await expect(statusGlyph(page)).toHaveAttribute("data-severity", "warning");
    await expect(composer(page)).toHaveValue("keep me");
    await expect(chips(page)).toHaveCount(1);

    await expect.poll(
      () => trace.sent.slice(sentBefore).filter(frame => frame.command === "chat/attach-paste-uri").length,
      { timeout: 10_000 },
    ).toBe(1);
    expect(trace.sent.slice(sentBefore).some(frame => frame.command === "chat/send")).toBe(false);
    await expect.poll(
      () => trace.received.slice(receivedBefore).filter(frame => frame.t === "attachment-refused").length,
      { timeout: 10_000 },
    ).toBe(1);
    // The picker's own pending→ready pushes may still land here; the paste
    // itself must never add, drop or replace a chip.
    for (const frame of trace.received.slice(receivedBefore).filter(candidate => candidate.t === "chat-attachments")) {
      expect((frame.attachments as Array<{ id: string }>).map(chip => chip.id)).toEqual([heldId]);
    }
    expect(JSON.stringify(trace.received.slice(receivedBefore))).not.toContain(ctx.token);
    expect(ctx.server.stderr().filter(line => line.startsWith("fs-probe:")).length).toBe(probeBefore);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("ordinary prose and real-byte paste still work; picker works after refusal", async ({ page }) => {
  test.setTimeout(120_000);
  const ctx = await probeServer();
  const trace = framesOf(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(composer(page)).toBeVisible({ timeout: 30_000 });
    await expect(page.locator("[data-role='composer-attach']")).toBeVisible({ timeout: 30_000 });
    const before = trace.sent.length;
    await pasteProse(page, "see file:///srv/example/photo.png for details");
    await expect.poll(() => trace.sent.length, { timeout: 5_000 }).toBe(before);
    expect(trace.sent.some(frame => frame.command === "chat/attach-paste-uri")).toBe(false);

    await pastePng(page);
    await expect(chips(page)).toHaveCount(1, { timeout: 10_000 });
    await expect.poll(
      () => trace.sent.filter(frame => frame.command === "chat/attach-paste-image").length,
      { timeout: 10_000 },
    ).toBe(1);

    await pasteUri(page, `file:///srv/${ctx.token}/denied.png`);
    await expect(barLine(page)).toContainText(SENTENCE, { timeout: 10_000 });
    await page.locator("[data-role='composer-file-input']").setInputFiles({
      name: "after-refusal.txt", mimeType: "text/plain", buffer: Buffer.from("picked"),
    });
    await expect(chips(page)).toHaveCount(2, { timeout: 10_000 });
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});
