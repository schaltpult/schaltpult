// 55-08 (UP-05): real-Chromium evidence for Duplicate with attachments. One
// real server (with a controlled ingestion yield), two real pages, real files:
// a ready copy is a usable chip and a still-reading upload becomes a pending
// copy with the locked sentence that resolves through a host push only.
import { expect, type Page } from "@playwright/test";
import { mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sentFrames, type WireFrame } from "./support/frames";
import { recordErrors } from "./support/pageErrors";
import { openChat } from "./support/openChat";
import { startServerWith, test } from "./support/serverHarness";
import { WHOLE_SEND_REFUSAL_SENTENCE } from "../../../src/webapp/uploadCopy";
import { statusLine } from "../support/messageBar";

// Locked §7.6 sentence, asserted verbatim (never imported from the renderer
// under test).
const PENDING_COPY_SENTENCE = "Pending on this copy — unavailable until upload completes";

const UPLOAD_AGENT = join(process.cwd(), "test/browser/webapp/support/uploadSmokeAgent.ts");
const SEAM_SERVER = join(process.cwd(), "test/browser/webapp/support/uploadSeamServer.ts");
const BODY = "duplicate bytes";

const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");
const attach = (page: Page) => page.locator("[data-role='composer-attach']");
const fileInput = (page: Page) => page.locator("[data-role='composer-file-input']");
const chips = (page: Page) => page.locator("[data-role='attachment-row'] .attachment-chip");
const status = (page: Page) => statusLine(page);
const duplicate = (page: Page) => page.locator("#duplicate-tab");

type Seam = {
  server: Awaited<ReturnType<typeof startServerWith>>;
  project: string;
  markerPath: string;
  gatePath?: string;
  markerLines(): Promise<string[]>;
  dispose(): Promise<void>;
};

async function seamServer(gated: boolean): Promise<Seam> {
  const root = await mkdtemp(join(tmpdir(), "acp-upload-seam-"));
  const configPath = join(root, "agents.json");
  const markerPath = join(root, "upload-marker.log");
  const gatePath = gated ? join(root, "upload-gate") : undefined;
  const project = await realpath(await mkdtemp(join(root, "project-")));
  await writeFile(configPath, JSON.stringify({
    smoke: {
      command: process.execPath,
      args: [UPLOAD_AGENT],
      displayName: "Upload Agent",
      env: { UPLOAD_MARKER: markerPath, UPLOAD_CAPS: "image,audio,embedded" },
    },
  }));
  const server = await startServerWith({
    script: SEAM_SERVER,
    scriptArgs: [],
    env: {
      SCHALTPULT_CONFIG: configPath,
      ...(gatePath === undefined ? {} : { ACP_UPLOAD_GATE_FILE: gatePath }),
    },
  });
  return {
    server, project, markerPath, ...(gatePath === undefined ? {} : { gatePath }),
    markerLines: async () => {
      try { return (await readFile(markerPath, "utf8")).split("\n").filter(line => line.length > 0); } catch { return []; }
    },
    dispose: () => server.dispose(),
  };
}

/** Pick one local file through the composer's hidden input. */
async function pick(page: Page): Promise<void> {
  await fileInput(page).setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from(BODY) });
}

const blocksOf = (lines: string[]): Array<Record<string, unknown>> | undefined => {
  const line = lines.find(candidate => candidate.startsWith("prompt-blocks "));
  return line === undefined ? undefined : JSON.parse(line.slice("prompt-blocks ".length)) as Array<Record<string, unknown>>;
};

test("Duplicate of a ready attachment shows a usable chip in both tabs", async ({ page, context }) => {
  test.setTimeout(120_000);
  const seam = await seamServer(false);
  const errors = recordErrors(page);
  try {
    await openChat(page, seam.server.url, seam.project);
    await expect(attach(page)).toBeVisible({ timeout: 30_000 });
    await pick(page);
    const source = chips(page).first();
    await expect(source.locator(".attach-name")).toHaveText("notes.txt");
    await expect(source.locator(".attach-size")).toHaveText("15 B");
    await expect(source.locator(".attach-pending")).toHaveCount(0);

    const opened = context.waitForEvent("page");
    await duplicate(page).click();
    const clone = await opened;
    const cloneErrors = recordErrors(clone);
    await expect(clone.locator("[data-role='timeline']")).toBeVisible({ timeout: 30_000 });

    const copy = chips(clone).first();
    await expect(chips(clone)).toHaveCount(1);
    await expect(copy.locator(".attach-name")).toHaveText("notes.txt");
    await expect(copy.locator(".attach-size")).toHaveText("15 B");
    await expect(copy.locator(".attach-pending")).toHaveCount(0);
    await expect(copy.locator(".attach-unavailable")).toHaveCount(0);

    // The source keeps its own chip and its own owner.
    await expect(chips(page)).toHaveCount(1);
    await expect(chips(page).first().locator(".attach-name")).toHaveText("notes.txt");

    expect(errors).toEqual([]);
    expect(cloneErrors).toEqual([]);
  } finally { await seam.dispose(); }
});

test("Duplicate while reading shows the pending sentence and resolves by host push", async ({ page, context }) => {
  test.setTimeout(120_000);
  const seam = await seamServer(true);
  const errors = recordErrors(page);
  try {
    await openChat(page, seam.server.url, seam.project);
    await expect(attach(page)).toBeVisible({ timeout: 30_000 });
    await pick(page);
    const source = chips(page).first();
    await expect(source.locator(".attach-pending")).toHaveText("Reading…", { timeout: 30_000 });

    const opened = context.waitForEvent("page");
    await duplicate(page).click();
    const clone = await opened;
    const cloneErrors = recordErrors(clone);
    await expect(clone.locator("[data-role='timeline']")).toBeVisible({ timeout: 30_000 });

    const copy = chips(clone).first();
    await expect(chips(clone)).toHaveCount(1);
    await expect(copy).toHaveClass("attachment-chip pending");
    const span = copy.locator(".attach-pending");
    await expect(span).toHaveText(PENDING_COPY_SENTENCE);
    await expect(span).toHaveAttribute("title", PENDING_COPY_SENTENCE);
    await expect(copy).toHaveAttribute("aria-label", `notes.txt, 15 B, ${PENDING_COPY_SENTENCE}`);
    await expect(copy).not.toContainText("Reading…");

    // The host refuses the pending copy whole: the locked sentence, text kept.
    await composer(clone).fill("send this");
    await composer(clone).press("Enter");
    await expect(status(clone)).toHaveText(WHOLE_SEND_REFUSAL_SENTENCE, { timeout: 30_000 });
    await expect(composer(clone)).toHaveValue("send this");

    // Release the host read: no B action between the gate write and the chip
    // becoming plain — the resolution is the source's host push fanning out.
    await writeFile(seam.gatePath!, "release");
    await expect(source.locator(".attach-pending")).toHaveCount(0, { timeout: 30_000 });
    await expect(copy.locator(".attach-pending")).toHaveCount(0, { timeout: 30_000 });
    await expect(copy).not.toHaveClass(/pending|unavailable/);
    await expect(copy).toHaveAttribute("aria-label", "notes.txt, 15 B");
    await expect(chips(page)).toHaveCount(1);

    // The now-usable copy sends its own bytes.
    const from = (await seam.markerLines()).length;
    await composer(clone).press("Enter");
    await expect(chips(clone)).toHaveCount(0, { timeout: 30_000 });
    await expect.poll(async () => blocksOf((await seam.markerLines()).slice(from))?.map(block => block.type).join(","), { timeout: 30_000 })
      .toBe("text,resource");

    expect(errors).toEqual([]);
    expect(cloneErrors).toEqual([]);
  } finally { await seam.dispose(); }
});

function resourceBlocks(lines: string[]): number {
  return lines
    .filter(line => line.startsWith("prompt-blocks "))
    .flatMap(line => JSON.parse(line.slice("prompt-blocks ".length)) as Array<{ type: string }>)
    .filter(block => block.type === "resource").length;
}

async function releaseGate(seam: Seam): Promise<void> {
  if (seam.gatePath !== undefined) await writeFile(seam.gatePath, "release").catch(() => {});
}

test("Remove in one tab leaves the other tab's chip, id and send intact", async ({ page, context }) => {
  test.setTimeout(120_000);
  const seam = await seamServer(false);
  const errors = recordErrors(page);
  try {
    const framesA = sentFrames<WireFrame>(page);
    await openChat(page, seam.server.url, seam.project);
    await expect(attach(page)).toBeVisible({ timeout: 30_000 });
    await fileInput(page).setInputFiles({ name: "source.txt", mimeType: "text/plain", buffer: Buffer.from("source") });
    await expect(chips(page)).toHaveCount(1);
    await expect(chips(page).first().locator(".attach-pending")).toHaveCount(0);

    const opened = context.waitForEvent("page");
    await duplicate(page).click();
    const clone = await opened;
    const cloneErrors = recordErrors(clone);
    const framesB = sentFrames<WireFrame>(clone);
    await expect(clone.locator("[data-role='timeline']")).toBeVisible({ timeout: 30_000 });
    await expect(chips(clone)).toHaveCount(1);

    await chips(clone).first().locator(".attachment-remove").click();
    await expect(chips(clone)).toHaveCount(0, { timeout: 30_000 });
    const removed = framesB.filter(frame => frame.command === "chat/attach-remove");
    expect(removed).toHaveLength(1);
    expect(Object.keys(removed[0]!).sort()).toEqual(["attachmentId", "chatId", "command", "projectId"]);
    const bId = removed[0]!.attachmentId as string;
    expect(bId).toMatch(/^up-/);

    // The source is untouched by the copy's removal.
    await expect(chips(page)).toHaveCount(1);
    await expect(chips(page).first().locator(".attachment-remove")).toBeVisible();

    const baseMarker = (await seam.markerLines()).length;
    await composer(page).fill("from A");
    await composer(page).press("Enter");
    await expect(chips(page)).toHaveCount(0, { timeout: 30_000 });
    const aSend = framesA.find(frame => frame.command === "chat/send")!;
    expect(Array.isArray(aSend.attachmentIds)).toBe(true);
    expect((aSend.attachmentIds as string[])[0]).not.toBe(bId);

    // The copy picks its own file and sends it: two independent resource blocks.
    await fileInput(clone).setInputFiles({ name: "copy.txt", mimeType: "text/plain", buffer: Buffer.from("copy") });
    await expect(chips(clone)).toHaveCount(1);
    await composer(clone).fill("from B");
    await composer(clone).press("Enter");
    await expect(chips(clone)).toHaveCount(0, { timeout: 30_000 });
    await expect.poll(async () => resourceBlocks((await seam.markerLines()).slice(baseMarker)), { timeout: 30_000 }).toBe(2);

    expect(errors).toEqual([]);
    expect(cloneErrors).toEqual([]);
  } finally {
    await releaseGate(seam);
    await seam.dispose();
  }
});

test("Remove follows the shipped focus ladder for ready chips", async ({ page }) => {
  test.setTimeout(120_000);
  const seam = await seamServer(false);
  const errors = recordErrors(page);
  try {
    await openChat(page, seam.server.url, seam.project);
    await expect(attach(page)).toBeVisible({ timeout: 30_000 });
    await fileInput(page).setInputFiles([
      { name: "first.txt", mimeType: "text/plain", buffer: Buffer.from("first") },
      { name: "second.txt", mimeType: "text/plain", buffer: Buffer.from("second") },
    ]);
    await expect(chips(page)).toHaveCount(2);
    await expect(chips(page).first().locator(".attach-pending")).toHaveCount(0);

    // The ladder fires synchronously on the click, before the host re-render.
    const focusedNext = await chips(page).first().locator(".attachment-remove").evaluate(el => {
      (el as HTMLElement).click();
      return document.activeElement?.getAttribute("aria-label") ?? null;
    });
    expect(focusedNext).toBe("Remove second.txt");

    await expect(chips(page)).toHaveCount(1, { timeout: 30_000 });
    await chips(page).first().locator(".attachment-remove").click();
    await expect.poll(
      () => page.evaluate(() => document.activeElement?.getAttribute("data-role") ?? null),
      { timeout: 10_000 },
    ).toBe("composer-attach");

    expect(errors).toEqual([]);
  } finally {
    await releaseGate(seam);
    await seam.dispose();
  }
});

test("Removing a pending copy does not disturb the source upload", async ({ page, context }) => {
  test.setTimeout(120_000);
  const seam = await seamServer(true);
  const errors = recordErrors(page);
  try {
    await openChat(page, seam.server.url, seam.project);
    await expect(attach(page)).toBeVisible({ timeout: 30_000 });
    await pick(page);
    await expect(chips(page).first().locator(".attach-pending")).toHaveText("Reading…", { timeout: 30_000 });

    const opened = context.waitForEvent("page");
    await duplicate(page).click();
    const clone = await opened;
    const cloneErrors = recordErrors(clone);
    const framesB = sentFrames<WireFrame>(clone);
    await expect(clone.locator("[data-role='timeline']")).toBeVisible({ timeout: 30_000 });
    await expect(chips(clone).first()).toHaveClass("attachment-chip pending");

    await chips(clone).first().locator(".attachment-remove").click();
    await expect(chips(clone)).toHaveCount(0, { timeout: 30_000 });
    expect(framesB.filter(frame => frame.command === "chat/attach-remove")).toHaveLength(1);

    // The source still owns its own upload, which completes ready on release.
    await expect(chips(page)).toHaveCount(1);
    await expect(chips(page).first().locator(".attach-pending")).toHaveText("Reading…");
    await releaseGate(seam);
    await expect(chips(page).locator(".attach-pending")).toHaveCount(0, { timeout: 30_000 });
    await expect(chips(page).first()).not.toHaveClass(/pending|unavailable/);

    expect(errors).toEqual([]);
    expect(cloneErrors).toEqual([]);
  } finally {
    await releaseGate(seam);
    await seam.dispose();
  }
});
