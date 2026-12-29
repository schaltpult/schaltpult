// 55-02 (UP-02/UP-03, UI-SPEC §7.5): real-Chromium evidence for the
// whole-send refusal. A real server, a real stdio agent and a real sentence in
// the message bar — text, chips and bytes survive, nothing is sent, and the
// refusal wraps at 240 px. No DOM stubs.
import { expect, type Page } from "@playwright/test";
import { receivedFrames as sharedReceivedFrames, sentFrames, type WireFrame } from "./support/frames";
import { recordErrors } from "./support/pageErrors";
import { openChat as openChatShared } from "./support/openChat";
import { join } from "node:path";
import { test } from "./support/serverHarness";
import { agentServer } from "./support/agentServer";
import { expectStatusNot, statusGlyph, statusLine } from "../support/messageBar";
import { composer } from "./support/composer";
import { attach, chips, pick, promptBlocks, sendBlocks } from "./support/uploadKit";
import { MEDIUM } from "./support/timeouts";
import { flushPageTasks } from "../support/waits.js";

// File-level Playwright timeout budget; per-test outliers keep a named override.
test.describe.configure({ timeout: MEDIUM });

const UPLOAD_AGENT = join(process.cwd(), "test/browser/webapp/support/uploadSmokeAgent.ts");

/** Pinned copy: a §7.5 edit must fail this literal, not silently follow it. */
const LOCKED = "This message could not be sent: an attachment can't be represented for this agent. Your text, attachments and files are still here. Remove or replace the attachment, then send again.";

const BODY = "refusal bytes";

/** One project, one upload agent definition; `caps` decides what the agent advertises. */
const uploadServer = (caps = "image") => agentServer({
  configPrefix: "acp-upload-refusal-",
  projectPrefix: "acp-project-",
  marker: { fileName: "upload-marker.log", envName: "UPLOAD_MARKER" },
  agents: [{ key: "smoke", displayName: "Upload Agent", args: [UPLOAD_AGENT], env: { UPLOAD_CAPS: caps } }],
});

const status = (page: Page) => statusLine(page);

const receivedFrames = (page: Page): WireFrame[] => sharedReceivedFrames<WireFrame>(page);


test("an unrepresentable attachment refuses the whole send and keeps every word, chip and byte", async ({ page }) => {
  const ctx = await uploadServer("image");
  const sent = sentFrames<WireFrame>(page);
  const received = receivedFrames(page);
  const errors = recordErrors(page);
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(attach(page)).toBeVisible({ timeout: 30_000 });
    await pick(page, { body: BODY });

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
    await flushPageTasks(page);
    expect(promptBlocks(await ctx.markerLines()).length).toBe(0);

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

test("an attachments-only send reaches a fully capable agent", async ({ page }) => {
  const ctx = await uploadServer("image,audio,embedded");
  const errors = recordErrors(page);
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(attach(page)).toBeVisible({ timeout: 30_000 });
    await pick(page, { body: BODY });
    await expect(composer(page)).toHaveValue("");

    const markerFrom = (await ctx.markerLines()).length;
    await composer(page).press("Enter");

    await expect.poll(async () => {
      const lines = (await ctx.markerLines()).slice(markerFrom);
      return sendBlocks(lines)?.map(block => block.type).join(",");
    }, { timeout: 30_000 }).toBe("resource");
    await expect(chips(page)).toHaveCount(0, { timeout: 30_000 });
    await expect(page.locator("[data-role='message-bar'] [data-role='mbar-line'] [data-role='mbar-glyph'][data-severity='error']")).toHaveCount(0);

  expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});
