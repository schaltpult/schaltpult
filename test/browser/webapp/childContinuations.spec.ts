// 56-11 (SUB-03, SUB-05, SUB-13, AM-09, AM-14): real-Chromium proof of the
// child transcript's continuation surfaces. A real server, the real webapp
// bundle and a real agent child: Open file under the receipt-time cwd,
// captured diff and raw bodies through the inert viewer, honest truncation,
// cross-scope refusal and byte isolation. No DOM stubs, no route interception.
import { expect, type Page } from "@playwright/test";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sentFrames } from "./support/frames";
import { openProject, startAgent } from "./support/openChat";
import WebSocket from "ws";
import { startServerWith, test } from "./support/serverHarness";
import { expectStatusNot, statusLine } from "../support/messageBar";
import { createMarkerReader } from "../../support/serverWaits.js";

const SUBAGENT_AGENT = join(process.cwd(), "test/browser/webapp/support/subagentSmokeAgent.ts");
const INSIDE_BODY = "inside body line one\n<script>alert('captured')</script>\n";
const LATE_BODY = "late notes body\n";
const RAW_INPUT = '{"path":"src/inside.ts"}';
const CAPTURED_OLD = "old captured line";
const CAPTURED_NEW = "new captured line";

type WireFrame = { command?: string; [key: string]: unknown };

async function childServer() {
  const configDir = await mkdtemp(join(tmpdir(), "acp-child-continuations-"));
  const configPath = join(configDir, "agents.json");
  const markerPath = join(configDir, "subagent-marker.log");
  const project = await mkdtemp(join(tmpdir(), "acp-child-continuations-project-"));
  await mkdir(join(project, "src"));
  await writeFile(join(project, "src", "inside.ts"), INSIDE_BODY);
  await mkdir(join(project, "late"));
  await writeFile(join(project, "late", "notes.txt"), LATE_BODY);
  await writeFile(configPath, JSON.stringify({
    smoke: {
      command: process.execPath,
      args: [SUBAGENT_AGENT],
      displayName: "Subagent Agent",
      env: { SUB_MARKER: markerPath, UPLOAD_MARKER: markerPath },
    },
  }));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  const markerLines = createMarkerReader(markerPath);
  return { server, project, markerLines, dispose: () => server.dispose() };
}

type Ctx = Awaited<ReturnType<typeof childServer>>;

const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");
const childRows = (page: Page) => page.locator("#running-region .card .child-row[data-child-id]");
const childTimeline = (page: Page) => page.locator("[data-role='timeline'][aria-label='Subagent conversation']");
const designation = (page: Page) => page.locator("[data-role='child-designation']");
const filesBody = (page: Page) => page.locator("#files-content .files-body");
const filesAnnouncer = (page: Page) => page.locator("#files-announcer");

async function prompt(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

async function openChild(page: Page, ctx: Ctx, text = "child:tool"): Promise<void> {
  await openProject(page, ctx.server.url, ctx.project);
  await startAgent(page, "smoke");
  await prompt(page, text);
  await expect(childRows(page)).toHaveCount(1, { timeout: 30_000 });
  await childRows(page).first().locator(".child-row-main").click();
  await expect(designation(page)).toHaveText("Subagent · Researcher", { timeout: 20_000 });
}

function toolRow(page: Page, title: string) {
  return childTimeline(page).locator(".row.tool").filter({ hasText: title });
}

async function expandRow(page: Page, title: string): Promise<void> {
  const target = toolRow(page, title);
  const summary = target.locator("xpath=ancestor::div[@data-run-id]").locator(".tool-run-summary");
  if (await summary.count() > 0 && await summary.getAttribute("aria-expanded") !== "true") {
    await summary.click();
  }
  if (!await target.evaluate(el => el.classList.contains("open"))) {
    await target.locator(".tool-toggle").click();
  }
  await expect(target).toHaveClass(/open/);
}

/** A detached socket authorized for the same project (a forged control path). */
async function controlSocket(page: Page) {
  const cookie = (await page.context().cookies()).find(entry => entry.name === "schaltpult_session");
  const origin = new URL(page.url()).origin;
  const ws = new WebSocket(`${origin.replace("http:", "ws:")}/api/stream`, {
    headers: { origin, cookie: `${cookie!.name}=${cookie!.value}` },
  });
  const frames: Record<string, unknown>[] = [];
  ws.on("message", data => { frames.push(JSON.parse(data.toString()) as Record<string, unknown>); });
  await new Promise<void>((resolve, reject) => { ws.once("open", () => resolve()); ws.once("error", reject); });
  const send = (message: Record<string, unknown>): void => { ws.send(JSON.stringify(message)); };
  const waitFor = async (predicate: (frame: Record<string, unknown>) => boolean, label: string): Promise<Record<string, unknown>> => {
    const started = Date.now();
    for (;;) {
      const found = frames.find(predicate);
      if (found !== undefined) return found;
      if (Date.now() - started > 20_000) throw new Error(`timed out waiting for ${label}`);
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  };
  return { ws, frames, send, waitFor, close: () => ws.close() };
}

test("a child tool row opens its contained location, keeps receipt-time cwd and refuses out-of-scope opens", async ({ page }) => {
  test.setTimeout(180_000);
  const ctx = await childServer();
  const sent = sentFrames<WireFrame>(page);
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
  try {
    await openChild(page, ctx);
    await expect(toolRow(page, "Child-only locations")).toHaveCount(1, { timeout: 30_000 });
    await expandRow(page, "Edit the inside file");

    // The contained location: the Files region shows the file's text inert.
    await toolRow(page, "Edit the inside file").locator(".loc").filter({ hasText: "Open file — inside.ts:3" }).click();
    await expect(page.locator("#files-content-path")).toHaveText("src/inside.ts", { timeout: 20_000 });
    await expect(filesBody(page)).toContainText("inside body line one");
    expect(await page.evaluate(() => document.querySelectorAll("#files-content script").length)).toBe(0);
    expect(await page.evaluate(() => document.querySelectorAll("#files-content [onload], #files-content iframe").length)).toBe(0);

    // The outside location: the shipped stored-location refusal, no read and
    // no view of a file outside the project.
    await toolRow(page, "Edit the inside file").locator(".loc").filter({ hasText: "Open file — outside.txt:1" }).click();
    await expect(filesAnnouncer(page)).toHaveText("This location is outside the selected project and cannot be opened.", { timeout: 20_000 });
    await expect(page.locator("#files-content-path")).not.toHaveText("outside.txt");
    const reads = sent.filter(frame => frame.command === "files/read").map(frame => frame.path);
    expect(reads.some(path => String(path).includes("outside"))).toBe(false);
    expect(sent.filter(frame => frame.command === "tool/open-location" && frame.path !== undefined)).toEqual([]);

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("a child tool row shows captured diff and raw bodies, truncation and a host-confirmed raw copy", async ({ page }) => {
  test.setTimeout(180_000);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const ctx = await childServer();
  const pageErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  try {
    await openChild(page, ctx);
    await expect(toolRow(page, "Child-only locations")).toHaveCount(1, { timeout: 30_000 });
    const row = toolRow(page, "Edit the inside file");
    await expandRow(page, "Edit the inside file");

    // The refreshed presentation folds "previous content" into the inline
    // unified diff: both captured sides are visible without a disclosure.
    await expect(row.locator(`.toggle[aria-label="Details — previous content"]`)).toHaveCount(0);
    const inline = row.locator("[data-diff-index='0'] [data-role='diff-unified']");
    await expect(inline).toBeVisible();
    await expect(inline.locator(".diff-line[data-op='-'] .diff-text")).toHaveText(CAPTURED_OLD);
    await expect(inline.locator(".diff-line[data-op='+'] .diff-text")).toHaveText(CAPTURED_NEW);

    // R2-5 (F9): the inline diff is the review surface; both captured sides
    // render through the same inert viewer markup without a host round-trip.
    const viewer = row.locator("[data-diff-index='0'] [data-role='diff-viewer']");
    await expect(viewer).toHaveAttribute("data-state", "ready");
    await expect(viewer.locator("[data-role='diff-side-old'] .diff-side-body")).toHaveText(CAPTURED_OLD);
    await expect(viewer.locator("[data-role='diff-side-new'] .diff-side-body")).toHaveText(CAPTURED_NEW);

    // A truncated diff side is refused by the row's own gate.
    const refusedDiff = row.locator("[data-diff-index='1'] .diff-note");
    await expect(refusedDiff).toHaveText("Captured diff unavailable. The stored diff content is missing or truncated.");

    // A raw output over the capture cap: marker plus a disabled Copy.
    const outputToggle = row.locator(`.toggle[aria-label="Details — raw output"]`);
    if (await outputToggle.getAttribute("aria-expanded") !== "true") await outputToggle.click();
    await expect(row.locator(".disclosure").filter({ hasText: "Details — raw output" }).locator(".raw-detail"))
      .toContainText("truncated at 100 KB");
    const outputCopy = row.locator(".disclosure").nth(1).locator(".copy-btn");
    await expect(outputCopy).toBeDisabled();
    await expect(outputCopy).toHaveAttribute("title", "Raw output was truncated at 100 KB and cannot be copied in full.");

    // Copy raw input writes the exact captured text and reports the shipped word.
    const inputCopy = row.locator(".disclosure").nth(0).locator(".copy-btn");
    await inputCopy.click();
    await expect(row.locator(".copy-status[data-copy-status-key='input']")).toHaveText("Copied raw input.", { timeout: 20_000 });
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(RAW_INPUT);

    expect(pageErrors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("an earlier child call keeps its own receipt cwd after the child's directory changes", async ({ page }) => {
  test.setTimeout(180_000);
  const ctx = await childServer();
  try {
    await openChild(page, ctx, "child:tool:late");
    await expect(toolRow(page, "Read the late file")).toHaveCount(1, { timeout: 30_000 });
    await expandRow(page, "Read the inside file");
    await expandRow(page, "Read the late file");

    await toolRow(page, "Read the inside file").locator(".loc").click();
    await expect(page.locator("#files-content-path")).toHaveText("src/inside.ts", { timeout: 20_000 });
    await expect(filesBody(page)).toContainText("inside body line one");

    await toolRow(page, "Read the late file").locator(".loc").click();
    await expect(page.locator("#files-content-path")).toHaveText("late/notes.txt", { timeout: 20_000 });
    await expect(filesBody(page)).toContainText("late notes body");
  } finally {
    await ctx.dispose();
  }
});

test("an earlier relative child call still opens under its receipt cwd after the child changes directory (BH-9)", async ({ page }) => {
  test.setTimeout(180_000);
  const ctx = await childServer();
  const sent = sentFrames<WireFrame>(page);
  try {
    await openChild(page, ctx, "child:tool:relative-late");
    await expect(toolRow(page, "Read the late relative file")).toHaveCount(1, { timeout: 30_000 });
    await expandRow(page, "Read the early relative file");
    await expandRow(page, "Read the late relative file");

    await toolRow(page, "Read the early relative file").locator(".loc").click();
    await expect(page.locator("#files-content-path")).toHaveText("src/inside.ts", { timeout: 20_000 });
    await expect(filesBody(page)).toContainText("inside body line one");

    await toolRow(page, "Read the late relative file").locator(".loc").click();
    await expect(page.locator("#files-content-path")).toHaveText("late/notes.txt", { timeout: 20_000 });
    await expect(filesBody(page)).toContainText("late notes body");
    expect(sent.filter(frame => frame.command === "tool/open-location")).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("a root view cannot open a child-only stored location, and a child stays isolated from the root's bytes", async ({ page }) => {
  test.setTimeout(240_000);
  const ctx = await childServer();
  const sent = sentFrames<WireFrame>(page);
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
  try {
    // A root-owned chip exists before the child is opened. The prompt is sent
    // first so the chip stays a draft (a send would transfer and release it).
    await openProject(page, ctx.server.url, ctx.project);
    await startAgent(page, "smoke");
    await prompt(page, "child:tool");
    await expect(childRows(page)).toHaveCount(1, { timeout: 30_000 });
    await expect(page.locator("[data-role='composer-attach']")).toBeVisible({ timeout: 20_000 });
    await page.locator("[data-role='composer-file-input']").setInputFiles({
      name: "root.txt", mimeType: "text/plain", buffer: Buffer.from("root bytes"),
    });
    await expect(page.locator("[data-role='attachment-row'] .attachment-chip")).toHaveCount(1, { timeout: 20_000 });

    // Read the displayed child's id from the host-projected row.
    const childId = await childRows(page).first().getAttribute("data-child-id");
    expect(childId).toBeTruthy();
    await childRows(page).first().locator(".child-row-main").click();
    await expect(designation(page)).toHaveText("Subagent · Researcher", { timeout: 20_000 });

    // Forbidden surfaces are physically absent in the child frame.
    await expect(page.locator("[data-role='composer-input']")).toHaveCount(0);
    await expect(page.locator("[data-role='composer-attach']")).toHaveCount(0);
    await expect(page.locator("[data-role='attachment-row'] .attachment-chip")).toHaveCount(0);

    // The child frame's row-local notice sink gets the one sentence for a
    // forged byte intent sent from a connection displaying this child.
    const projectId = await page.evaluate(async () => {
      const payload = await fetch("/api/projects").then(response => response.json()) as { projects: { id: string; selected: boolean }[] };
      return payload.projects.find(project => project.selected)!.id;
    });
    const chatId = await page.evaluate(() => {
      try {
        const record = JSON.parse(sessionStorage.getItem("schaltpult.lastChat") ?? "null") as { chatId?: unknown } | null;
        return typeof record?.chatId === "string" ? record.chatId : undefined;
      } catch { return undefined; }
    });
    const control = await controlSocket(page);
    try {
      control.send({ command: "webview/ready", projectId });
      await control.waitFor(frame => frame.type === "session/status" || frame.t === "tab/resume", "authorized");
      if (typeof chatId === "string") {
        control.send({ command: "overview/activate", projectId, chatId });
        await control.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "the root view");
        control.send({ command: "child/select", projectId, chatId, childId });
        await control.waitFor(frame => frame.t === "view" && frame.view === "show-child", "the child view");
        control.send({
          command: "chat/attach-client-file", projectId, chatId, childId,
          bytesBase64: Buffer.from("forged bytes").toString("base64"), name: "forged.txt", mimeType: "text/plain",
        });
        const notice = await control.waitFor(
          frame => frame.t === "notice" && frame.text === "This action is not available for a subagent.",
          "the child-target sentence",
        );
        expect(notice.childId).toBe(childId);
      }
    } finally {
      control.close();
    }
    await expect(page.locator("[data-role='attachment-row'] .attachment-chip")).toHaveCount(0);

    // Returning to the root keeps the chip and a root send still embeds it.
    await page.locator("[data-role='child-breadcrumb'] .crumb").first().click();
    await expect(designation(page)).toHaveCount(0, { timeout: 20_000 });
    await expect(page.locator("[data-role='attachment-row'] .attachment-chip")).toHaveCount(1);
    await prompt(page, "root send with bytes");
    await expect.poll(async () => (await ctx.markerLines()).filter(line => line.startsWith("prompt-blocks ")).length)
      .toBeGreaterThanOrEqual(2);
    const blocks = (await ctx.markerLines())
      .filter(line => line.startsWith("prompt-blocks "))
      .map(line => JSON.parse(line.slice("prompt-blocks ".length)) as Array<{ type?: string }>);
    expect(blocks.at(-1)?.map(block => block.type)).toEqual(["text", "resource"]);

    // No captured body ever appears in a URL or in browser storage.
    const persisted = await page.evaluate(() => ({
      url: location.href,
      session: JSON.stringify(sessionStorage),
      local: JSON.stringify(localStorage),
    }));
    for (const haystack of [persisted.url, persisted.session, persisted.local]) {
      expect(haystack.includes(CAPTURED_OLD)).toBe(false);
      expect(haystack.includes(CAPTURED_NEW)).toBe(false);
      expect(haystack.includes(RAW_INPUT)).toBe(false);
    }

    // Every sent command belongs to the browser authority's known set.
    const known = new Set([
  "projects/feed-subscribe",
      "webview/ready", "welcome/click", "consent/accept", "chat/send", "chat/draft",
      "chat/anchor", "chat/stop", "chat/close-stop", "chat/close-keep", "overview/activate",
      "overview/select-child", "child/select", "tool/open-location", "captured/body",
      "captured/resolve", "captured/copy", "captured/copy-result", "chat/attach-client-file",
      "chat/attach-remove", "chat/attachment-ack", "overview/ack", "roots/ack",
      "receipt/ack", "receipt/read", "chat/resync", "overview/toggle-expand",
      "child/viewport",
    ]);
    for (const frame of sent) {
      if (typeof frame.command !== "string") continue;
      expect(known.has(frame.command), `unknown client command ${frame.command}`).toBe(true);
    }
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("a child-target notice stays row-local and never reaches the main chat head", async ({ page }) => {
  test.setTimeout(120_000);
  // Capture the page's own socket so the test can send a root-only intent
  // from the child view without forging a second connection.
  await page.addInitScript(() => {
    const Native = window.WebSocket;
    class CapturingSocket extends Native {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        (window as unknown as { __acpSocket?: WebSocket }).__acpSocket = this as unknown as WebSocket;
      }
    }
    window.WebSocket = CapturingSocket as unknown as typeof WebSocket;
  });
  const ctx = await childServer();
  const pageErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  try {
    await openChild(page, ctx);
    // A subagent view has no root stop control.
    await expect(page.locator("#stop-chat")).toBeHidden();

    const ids = await page.evaluate(async () => {
      const payload = await fetch("/api/projects").then(response => response.json()) as {
        projects: { id: string; selected: boolean }[];
      };
      const projectId = payload.projects.find(project => project.selected)?.id;
      try {
        const record = JSON.parse(sessionStorage.getItem("schaltpult.lastChat") ?? "null") as { chatId?: unknown } | null;
        return { projectId, chatId: typeof record?.chatId === "string" ? record.chatId : undefined };
      } catch {
        return { projectId, chatId: undefined };
      }
    });
    expect(ids.projectId).toBeTruthy();
    expect(ids.chatId).toBeTruthy();

    await page.evaluate(({ projectId, chatId }) => {
      const socket = (window as unknown as { __acpSocket?: WebSocket }).__acpSocket;
      socket!.send(JSON.stringify({ command: "chat/stop", projectId, chatId }));
    }, ids as { projectId: string; chatId: string });

    const row = childTimeline(page).locator(".row.notice.tone-warning");
    await expect(row).toHaveText("This action is not available for a subagent.", { timeout: 20_000 });
    // §13.4 (2D): the row-local sentence is also the child's record entry in the bar,
    // so it is on the line while that child is displayed...
    await expect(statusLine(page)).toContainText("This action is not available for a subagent.");

    // Returning to the root keeps it out of the main head too.
    await page.locator("[data-role='child-breadcrumb'] .crumb").first().click();
    await expect(designation(page)).toHaveCount(0, { timeout: 20_000 });
    await expectStatusNot(page, "This action is not available for a subagent.", { contains: true });
    await expect(page.locator("#stop-chat")).toBeVisible();
    expect(pageErrors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});
