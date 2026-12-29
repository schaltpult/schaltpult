// 55-04 (UP-04): real-Chromium evidence for URI-only paste refusal, with the
// real server process instrumented for any read touching a unique sentinel.
import { expect, type Page } from "@playwright/test";
import { join } from "node:path";
import { openChat as openChatShared } from "./support/openChat";
import { test } from "./support/serverHarness";
import { agentServer } from "./support/agentServer";
import { barLine, statusGlyph } from "../support/messageBar";
import { statusLine } from "../support/messageBar";
import { composer } from "./support/composer";
import { sentFrames, receivedFrames } from "./support/frames";
import { chips, pastePng, pasteText, pasteUri, pick } from "./support/uploadKit";
import { MEDIUM } from "./support/timeouts";

// File-level Playwright timeout budget; per-test outliers keep a named override.
test.describe.configure({ timeout: MEDIUM });

const PROBE_SERVER = join(process.cwd(), "test/browser/webapp/support/uploadProbeServer.ts");
const UPLOAD_AGENT = join(process.cwd(), "test/browser/webapp/support/uploadSmokeAgent.ts");
const SENTENCE =
  "Image not attached: file paths copied from a file manager can't be attached here. Choose the file again with Attach files.";

type WireFrame = { command?: string; t?: string; [key: string]: unknown };

async function probeServer() {
  const token = `uri-probe-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const ctx = await agentServer({
    configPrefix: "acp-uri-probe-",
    projectPrefix: "acp-uri-project-",
    script: PROBE_SERVER,
    env: { ACP_FS_PROBE_TOKEN: token },
    marker: { fileName: "upload-marker.log", envName: "UPLOAD_MARKER" },
    agents: [{
      key: "smoke",
      displayName: "Upload Agent",
      args: [UPLOAD_AGENT],
      env: { UPLOAD_CAPS: "image,audio,embedded" },
    }],
  });
  return { server: ctx.server, project: ctx.project, token, dispose: ctx.dispose };
}

const status = (page: Page) => statusLine(page);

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
  const ctx = await probeServer();
  const sent = sentFrames<WireFrame>(page);
  const received = receivedFrames<WireFrame>(page);
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(composer(page)).toBeVisible({ timeout: 30_000 });
    await proveProbeLive(page, ctx);
    const probeBefore = ctx.server.stderr().filter(line => line.startsWith("fs-probe:")).length;

    await composer(page).fill("keep me");
    await pick(page, { name: "already.txt", body: "held" });
    const sentBefore = sent.length;
    const receivedBefore = received.length;
    // The accepted chip's id is stable across its pending and ready pushes.
    const heldId = (received.filter(frame => frame.t === "chat-attachments").at(-1)!.attachments as Array<{ id: string }>)[0]!.id;
    const uri = `file:///srv/${ctx.token}/secret.png`;
    await pasteUri(page, uri);

    await expect(barLine(page)).toContainText(SENTENCE, { timeout: 10_000 });
    await expect(status(page)).toHaveText(SENTENCE, { timeout: 10_000 });
    await expect(statusGlyph(page)).toHaveAttribute("data-severity", "warning");
    await expect(composer(page)).toHaveValue("keep me");
    await expect(chips(page)).toHaveCount(1);

    await expect.poll(
      () => sent.slice(sentBefore).filter(frame => frame.command === "chat/attach-paste-uri").length,
      { timeout: 10_000 },
    ).toBe(1);
    expect(sent.slice(sentBefore).some(frame => frame.command === "chat/send")).toBe(false);
    await expect.poll(
      () => received.slice(receivedBefore).filter(frame => frame.t === "attachment-refused").length,
      { timeout: 10_000 },
    ).toBe(1);
    // The picker's own pending→ready pushes may still land here; the paste
    // itself must never add, drop or replace a chip.
    for (const frame of received.slice(receivedBefore).filter(candidate => candidate.t === "chat-attachments")) {
      expect((frame.attachments as Array<{ id: string }>).map(chip => chip.id)).toEqual([heldId]);
    }
    expect(JSON.stringify(received.slice(receivedBefore))).not.toContain(ctx.token);
    expect(ctx.server.stderr().filter(line => line.startsWith("fs-probe:")).length).toBe(probeBefore);
  } finally { await ctx.dispose(); }
});

test("ordinary prose and real-byte paste still work; picker works after refusal", async ({ page }) => {
  const ctx = await probeServer();
  const sent = sentFrames<WireFrame>(page);
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(composer(page)).toBeVisible({ timeout: 30_000 });
    await expect(page.locator("[data-role='composer-attach']")).toBeVisible({ timeout: 30_000 });
    const before = sent.length;
    await pasteText(page, "see file:///srv/example/photo.png for details");
    await expect.poll(() => sent.length, { timeout: 5_000 }).toBe(before);
    expect(sent.some(frame => frame.command === "chat/attach-paste-uri")).toBe(false);

    await pastePng(page);
    await expect(chips(page)).toHaveCount(1, { timeout: 10_000 });
    await expect.poll(
      () => sent.filter(frame => frame.command === "chat/attach-paste-image").length,
      { timeout: 10_000 },
    ).toBe(1);

    await pasteUri(page, `file:///srv/${ctx.token}/denied.png`);
    await expect(barLine(page)).toContainText(SENTENCE, { timeout: 10_000 });
    await pick(page, { name: "after-refusal.txt", body: "picked", waitForChips: false });
    await expect(chips(page)).toHaveCount(2, { timeout: 10_000 });
  } finally { await ctx.dispose(); }
});
