// 54-05 (FILE-05/FILE-06): real Chromium + real server + real agent proof of
// retained tool details and host-captured diffs. No synthetic core-only
// evidence: every row below goes through the full webapp stack. Linux only.
import { expect, type Page, type WebSocketRoute } from "@playwright/test";
import { mkdtemp, writeFile, realpath, readdir, stat, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { sentFrames } from "./support/frames";
import { openProject, startAgent } from "./support/openChat";
import { startServerWith, test } from "./support/serverHarness";

const AGENT = join(process.cwd(), "test/browser/webapp/support/toolDetailsAgent.ts");
const HOSTILE = '<script>alert(1)</script><svg onload="alert(2)"></svg>';

type WireFrame = Record<string, unknown>;

/** Whole-flow write manifest: path + mtime + size + sha256, project-relative. */
async function manifest(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  async function walk(current: string, prefix: string): Promise<void> {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      const full = join(current, entry.name);
      const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) { await walk(full, rel); continue; }
      if (!entry.isFile()) continue;
      const info = await stat(full, { bigint: true });
      const hash = createHash("sha256").update(await readFile(full)).digest("hex");
      out[rel] = `${info.mtimeNs}|${info.size}|${hash}`;
    }
  }
  await walk(dir, "");
  return out;
}

type Ctx = Awaited<ReturnType<typeof detailsServer>>;

async function detailsServer() {
  const configDir = await mkdtemp(join(tmpdir(), "acp-details-config-"));
  const configPath = join(configDir, "agents.json");
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-details-project-")));
  await writeFile(join(project, "captured.txt"), "DISK-CURRENT\n");
  await writeFile(configPath, JSON.stringify({
    smoke: { command: process.execPath, args: [AGENT], displayName: "Tool Details Agent" },
  }));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  return { server, project, dispose: () => server.dispose() };
}

async function openChatWithToolRows(page: Page, ctx: Ctx): Promise<void> {
  await openProject(page, ctx.server.url, ctx.project);
  await startAgent(page, "smoke");
  const composer = page.locator("textarea[data-role='composer-input']");
  await composer.fill("show tool details");
  await composer.press("Enter");
  await expect(page.locator("#app .row.tool").first()).toBeVisible({ timeout: 20_000 });
  const summary = page.locator("#app .tool-run-summary").first();
  await expect(summary).toBeVisible();
  await summary.click();
  await expect(page.locator("#app .row.tool").filter({ hasText: "New file diff" })).toBeVisible();
}

const row = (page: Page, title: string) =>
  page.locator("#app .row.tool").filter({ hasText: title });

async function expandRow(page: Page, title: string): Promise<void> {
  const target = row(page, title);
  if (!await target.evaluate(el => el.classList.contains("open"))) {
    await target.locator(".tool-toggle").click();
  }
  await expect(target).toHaveClass(/open/);
}

async function openRaw(page: Page, title: string, label: "input" | "output"): Promise<void> {
  await expandRow(page, title);
  const toggle = row(page, title).locator(`.disclosure .toggle[aria-label="Details — raw ${label}"]`);
  if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
}

test("retained details: capped raw output shows marker, disabled Copy and inert hostile text", async ({ page }) => {
  const ctx = await detailsServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChatWithToolRows(page, ctx);
    const capped = row(page, "Capped output");
    await openRaw(page, "Capped output", "output");
    const outputDetail = capped.locator(".raw-detail").filter({ hasText: "truncated at 100 KB" });
    await expect(outputDetail).toBeVisible();
    const outputCopy = capped.locator(".tool-body > .disclosure").nth(1).locator(".copy-btn");
    await expect(outputCopy).toBeDisabled();
    await expect(outputCopy).toHaveAttribute("aria-disabled", "true");
    await expect(outputCopy).toHaveAttribute("title", "Raw output was truncated at 100 KB and cannot be copied in full.");
    const inputCopy = capped.locator(".tool-body > .disclosure").nth(0).locator(".copy-btn");
    await expect(inputCopy).toBeEnabled();

    const failed = row(page, "Inspect hostile payload");
    await expandRow(page, "Inspect hostile payload");
    await openRaw(page, "Inspect hostile payload", "output");
    await expect(row(page, "Inspect hostile payload").locator(".disclosure").filter({ hasText: "Details — raw output" }).locator(".raw-detail")).toContainText("alert(1)");
    expect(errors).toEqual([]);
    expect(await page.evaluate(() => ({
      scripts: document.querySelectorAll("#app .row.tool script").length,
      onloadNodes: document.querySelectorAll("#app [onload]").length,
      active: document.querySelectorAll("#app .row.tool iframe, #app .row.tool object, #app .row.tool embed").length,
    }))).toEqual({ scripts: 0, onloadNodes: 0, active: 0 });
  } finally { await ctx.dispose(); }
});

test("the inline diff keeps captured text after a disk change, with no files/read and no writes", async ({ page }) => {
  const ctx = await detailsServer();
  const frames = sentFrames<WireFrame>(page);
  try {
    await openChatWithToolRows(page, ctx);
    await expandRow(page, "Inspect hostile payload");
    // Change the file on disk after capture. The viewer must keep captured text.
    await writeFile(join(ctx.project, "captured.txt"), "MUTATED-ON-DISK\n");
    // The spec owns this external edit; the zero-write assertion starts here.
    const before = await manifest(ctx.project);

    const target = row(page, "Inspect hostile payload");
    const viewer = target.locator("[data-role='diff-viewer']");
    await expect(viewer).toHaveAttribute("data-state", "ready");
    await expect(viewer.locator("[data-role='diff-side-old'] .diff-side-body")).toHaveText(`OLD-CAPTURED ${HOSTILE}`);
    await expect(viewer.locator("[data-role='diff-side-new'] .diff-side-body")).toHaveText(`NEW-CAPTURED ${HOSTILE}`);
    const oldNodes = await viewer.locator("[data-role='diff-side-old'] .diff-side-body").evaluate(el => el.childNodes.length);
    expect(oldNodes).toBeGreaterThanOrEqual(1);

    expect(frames.filter(f => f.command === "files/read"), "zero files/read frames").toEqual([]);
    expect(await manifest(ctx.project)).toEqual(before);
  } finally { await ctx.dispose(); }
});

test("new-file and truncated-side diffs refuse explicitly without a partial body", async ({ page }) => {
  const ctx = await detailsServer();
  const frames = sentFrames<WireFrame>(page);
  try {
    await openChatWithToolRows(page, ctx);
    const newFile = row(page, "New file diff");
    await expandRow(page, "New file diff");
    const viewer = newFile.locator("[data-diff-index='0'] [data-role='diff-viewer']");
    await expect(viewer).toHaveAttribute("data-state", "ready");
    await expect(viewer.locator("[data-role='diff-side-old']")).toBeHidden();
    await expect(viewer.locator("[data-role='diff-side-new'] .diff-side-body")).toHaveText("CREATED-AT-CAPTURE");

    const refused = newFile.locator("[data-diff-index='1'] .diff-note");
    await expect(refused).toHaveText("Captured diff unavailable. The stored diff content is missing or truncated.");
    expect(await newFile.locator("[data-diff-index='1'] [data-role='diff-viewer']").count()).toBe(0);
    expect(frames.filter(f => f.command === "files/read"), "zero files/read frames").toEqual([]);
  } finally { await ctx.dispose(); }
});

test("delimiter diff: a separator inside both captured sides renders each side exactly", async ({ page }) => {
  const ctx = await detailsServer();
  const frames = sentFrames<WireFrame>(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChatWithToolRows(page, ctx);
    const target = row(page, "Delimiter diff");
    await expandRow(page, "Delimiter diff");
    const viewer = target.locator("[data-diff-index='0'] [data-role='diff-viewer']");
    await expect(viewer).toHaveAttribute("data-state", "ready");
    const oldSide = viewer.locator("[data-role='diff-side-old'] .diff-side-body");
    const newSide = viewer.locator("[data-role='diff-side-new'] .diff-side-body");
    await expect(oldSide).toHaveText("OLD-A\n---\nOLD-B");
    await expect(newSide).toHaveText("NEW-A\n---\nNEW-B");
    const oldText = await oldSide.textContent() ?? "";
    const newText = await newSide.textContent() ?? "";
    expect(oldText.includes("NEW-"), "the old side never borrows new-side markers").toBe(false);
    expect(newText.includes("OLD-"), "the new side never borrows old-side markers").toBe(false);

    expect(errors).toEqual([]);
    expect(frames.filter(f => f.command === "files/read" || f.command === "files/list"),
      "no filesystem command for a captured diff").toEqual([]);
  } finally { await ctx.dispose(); }
});

test("wire discipline: every sent tool/captured-body command carries bounded ids only", async ({ page, context }) => {
  const ctx = await detailsServer();
  const frames = sentFrames<WireFrame>(page);
  const forbidden = ["path", "oldText", "newText", "text"];
  // Every command this flow can send, keyed by its exact wire name. A key that
  // is not listed here (body text above all) fails instead of being tolerated.
  const shared = ["command", "projectId", "tabId", "chatId", "toolCallId"];
  const allowedKeys: Record<string, string[]> = {
    "captured/body": [...shared, "field", "diffIndex"],
    "captured/copy": [...shared, "token", "field"],
    "captured/resolve": [...shared, "token", "diffIndex"],
    "captured/copy-result": [...shared, "field", "outcome"],
  };
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(ctx.server.url).origin });
  try {
    await openChatWithToolRows(page, ctx);
    await expandRow(page, "Capped output");
    const target = row(page, "Capped output");
    const copy = target.locator(".tool-body > .disclosure").nth(0).locator(".copy-btn");
    await openRaw(page, "Capped output", "input");
    await copy.click();
    await expect(copy).toHaveText("Copied");
    await expandRow(page, "New file diff");
    await expect(row(page, "New file diff").locator("[data-role='diff-viewer'][data-state='ready']")).toBeVisible();

    const bodies = frames.filter(f =>
      typeof f.command === "string" &&
      (String(f.command).startsWith("tool/") || String(f.command).startsWith("captured/")));
    expect(bodies.length).toBeGreaterThan(0);
    for (const frame of bodies) {
      const command = String(frame.command);
      const allowed = allowedKeys[command];
      expect(allowed, `unexpected command ${command}`).toBeDefined();
      for (const key of Object.keys(frame)) {
        expect(forbidden.includes(key), `forbidden key ${key} on ${command}`).toBe(false);
        expect(allowed.includes(key), `unexpected key ${key} on ${command}`).toBe(true);
      }
    }
  } finally { await ctx.dispose(); }
});

test("copy success: requires Copied and the exact retained text on the clipboard", async ({ page, context }) => {
  const ctx = await detailsServer();
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(ctx.server.url).origin });
  try {
    await openChatWithToolRows(page, ctx);
    await expandRow(page, "Capped output");
    const target = row(page, "Capped output");
    const disclosure = target.locator(".tool-body > .disclosure").nth(0);
    const copy = disclosure.locator(".copy-btn");
    await openRaw(page, "Capped output", "input");
    // The exact body the host retained and released for this field.
    const retained = (await disclosure.locator(".raw-detail").textContent()) ?? "";
    expect(retained.length).toBeGreaterThan(0);
    await copy.evaluate(button => {
      (window as unknown as { __copyStates: string[] }).__copyStates = [];
      const record = () => (window as unknown as { __copyStates: string[] }).__copyStates.push(`${button.textContent}:${button.getAttribute("data-copy-state")}`);
      new MutationObserver(record).observe(button, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ["data-copy-state", "disabled"] });
      record();
    });
    await copy.click();
    // `Copy failed` never satisfies this row: a permanently failing copy must
    // turn the suite red.
    await expect(copy).toHaveAttribute("data-copy-state", "copied", { timeout: 10_000 });
    await expect(copy).toHaveText("Copied");
    const states = await page.evaluate(() => (window as unknown as { __copyStates: string[] }).__copyStates);
    const pendingAt = states.indexOf("Copy…:pending");
    const copiedAt = states.indexOf("Copied:copied");
    expect(pendingAt, `pending seen: ${states.join(" | ")}`).toBeGreaterThanOrEqual(0);
    expect(copiedAt, `copied seen after pending: ${states.join(" | ")}`).toBeGreaterThan(pendingAt);
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(retained);
  } finally { await ctx.dispose(); }
});

test("copy failure: a rejected clipboard write reports Copy failed and re-enables the control", async ({ page }) => {
  const ctx = await detailsServer();
  // The page bridge is the only clipboard authority. Both paths must refuse:
  // a rejected async write alone is rescued by the legacy fallback.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: () => Promise.reject(new Error("clipboard denied")) },
    });
    Object.defineProperty(Document.prototype, "execCommand", {
      configurable: true,
      value: () => false,
    });
  });
  try {
    await openChatWithToolRows(page, ctx);
    await expandRow(page, "Capped output");
    const target = row(page, "Capped output");
    const copy = target.locator(".tool-body > .disclosure").nth(0).locator(".copy-btn");
    await openRaw(page, "Capped output", "input");
    await copy.click();
    await expect(copy).toHaveText("Copy failed", { timeout: 10_000 });
    await expect(copy).toHaveAttribute("data-copy-state", "failed");
    await expect(copy).toBeEnabled();
  } finally { await ctx.dispose(); }
});

test("copy fallback: a missing clipboard API still copies through the legacy command", async ({ page }) => {
  const ctx = await detailsServer();
  // The insecure-origin case: no async Clipboard API at all. The page must
  // still copy through the legacy path and report the observed result.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
  });
  try {
    await openChatWithToolRows(page, ctx);
    await expandRow(page, "Capped output");
    const disclosure = row(page, "Capped output").locator(".tool-body > .disclosure").nth(0);
    const copy = disclosure.locator(".copy-btn");
    await openRaw(page, "Capped output", "input");
    const retained = (await disclosure.locator(".raw-detail").textContent()) ?? "";
    expect(retained.length).toBeGreaterThan(0);
    await copy.click();
    await expect(copy).toHaveText("Copied", { timeout: 10_000 });
    await expect(copy).toHaveAttribute("data-copy-state", "copied");
  } finally { await ctx.dispose(); }
});

test("local backstop: a socket that is not OPEN while the connection reads live refuses Copy locally and it retries", async ({ page, context }) => {
  const ctx = await detailsServer();
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(ctx.server.url).origin });
  const frames = sentFrames<WireFrame>(page);
  try {
    await openChatWithToolRows(page, ctx);
    const capped = row(page, "Capped output");
    const disclosure = capped.locator(".tool-body > .disclosure").nth(0);
    const copy = disclosure.locator(".copy-btn");
    await openRaw(page, "Capped output", "input");
    // The exact body the host retained and released for this field.
    const retained = (await disclosure.locator(".raw-detail").textContent()) ?? "";
    expect(retained.length).toBeGreaterThan(0);
    await expandRow(page, "Inspect hostile payload");
    const before = frames.length;
    // The connection machine learns its state from socket events, never from
    // `readyState`; reporting CLOSING here keeps the shell `live` (so the gate
    // stays open) while the synchronous backstop handles the dropped command.
    await page.evaluate(() => {
      const original = Object.getOwnPropertyDescriptor(WebSocket.prototype, "readyState");
      (window as unknown as { __readyStateDescriptor?: PropertyDescriptor }).__readyStateDescriptor = original;
      Object.defineProperty(WebSocket.prototype, "readyState", { configurable: true, get: () => 2 });
    });
    try {
      await copy.click();
      // 3 s is far below the 54-10 deadline: only the local backstop can reach it.
      await expect(copy).toHaveText("Copy failed", { timeout: 3_000 });
      await expect(copy).toBeEnabled();
    } finally {
      await page.evaluate(() => {
        const host = window as unknown as { __readyStateDescriptor?: PropertyDescriptor };
        if (host.__readyStateDescriptor !== undefined) {
          Object.defineProperty(WebSocket.prototype, "readyState", host.__readyStateDescriptor);
        }
        delete host.__readyStateDescriptor;
      });
    }
    const sentOffline = frames.slice(before).filter(frame =>
      typeof frame.command === "string" &&
      (String(frame.command).startsWith("captured/") || String(frame.command).startsWith("tool/")));
    expect(sentOffline, "no captured or tool frame reached the wire").toEqual([]);
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live");

    await copy.click();
    await expect(copy).toHaveText("Copied", { timeout: 10_000 });
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(retained);
  } finally { await ctx.dispose(); }
});

test("offline gate: Copy is inert while the connection is not live; the inline diff stays local", async ({ page, context }) => {
  const ctx = await detailsServer();
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(ctx.server.url).origin });
  const frames = sentFrames<WireFrame>(page);
  const streams: WebSocketRoute[] = [];
  const upstreams: WebSocketRoute[] = [];
  let held: WebSocketRoute | undefined;
  // Split the two halves of the socket: the second stream is held so the
  // offline window is deterministic (reconnect.spec.ts pattern).
  await page.routeWebSocket(/\/api\/stream$/, ws => {
    streams.push(ws);
    if (streams.length === 1) {
      const upstream = ws.connectToServer();
      upstreams.push(upstream);
      ws.onMessage(message => upstream.send(message));
      upstream.onMessage(message => ws.send(message));
    } else {
      held = ws;
    }
  });
  try {
    await openChatWithToolRows(page, ctx);
    const capped = row(page, "Capped output");
    const disclosure = capped.locator(".tool-body > .disclosure").nth(0);
    const copy = disclosure.locator(".copy-btn");
    await openRaw(page, "Capped output", "input");
    const retained = (await disclosure.locator(".raw-detail").textContent()) ?? "";
    await expandRow(page, "Inspect hostile payload");
    await expect(copy).toBeEnabled();
    const inline = row(page, "Inspect hostile payload").locator("[data-role='diff-viewer']");
    await expect(inline).toHaveAttribute("data-state", "ready");

    await streams[0].close({ code: 1011, reason: "transient test close" });
    await upstreams[0]?.close();
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "reconnecting", { timeout: 5_000 });
    await expect(copy).toHaveAttribute("aria-disabled", "true");
    await expect(copy).toHaveAttribute("data-connection-inert", "true");
    expect(await copy.evaluate(el => (el as HTMLButtonElement).disabled), "not DOM-disabled").toBe(false);

    const before = frames.length;
    await copy.click({ force: true });
    await page.waitForTimeout(300);
    await expect(copy).toHaveAttribute("data-copy-state", "idle");
    await expect(copy).toHaveText("Copy");
    // The inline diff needs no wire: it stays readable and its local toggle works.
    await expect(inline).toBeVisible();
    const toggle = row(page, "Inspect hostile payload").locator(".diff-view-mode");
    await toggle.click();
    await expect(inline.locator("[data-role='diff-side-new']")).toBeVisible();
    expect(frames.slice(before).filter(frame =>
      typeof frame.command === "string" &&
      (String(frame.command).startsWith("captured/") || String(frame.command).startsWith("tool/"))),
    "no command escaped the gate").toEqual([]);

    await expect.poll(() => held !== undefined, { timeout: 5_000 }).toBe(true);
    held!.connectToServer();
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 10_000 });
    await expect(copy).not.toHaveAttribute("aria-disabled", "true");
    await expect(copy).not.toHaveAttribute("data-connection-inert", "true");

    // A resume may re-render the rows, so re-open the same surfaces.
    await openRaw(page, "Capped output", "input");
    await copy.click();
    await expect(copy).toHaveText("Copied", { timeout: 10_000 });
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(retained);
  } finally { await ctx.dispose(); }
});

test("no host answer: a pending Copy lands on its fixed failure state at the deadline and retries", async ({ page, context }) => {
  test.setTimeout(90_000);
  const ctx = await detailsServer();
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(ctx.server.url).origin });
  const frames = sentFrames<WireFrame>(page);
  const streams: WebSocketRoute[] = [];
  const upstreams: WebSocketRoute[] = [];
  let held: WebSocketRoute | undefined;
  let dropCaptured = false;
  await page.routeWebSocket(/\/api\/stream$/, ws => {
    streams.push(ws);
    if (streams.length === 1) {
      const upstream = ws.connectToServer();
      upstreams.push(upstream);
      ws.onMessage(message => {
        if (dropCaptured && typeof message === "string") {
          try {
            if ((JSON.parse(message) as { command?: unknown }).command === "captured/body") return;
          } catch { /* non-JSON frames are never captured commands */ }
        }
        upstream.send(message);
      });
      upstream.onMessage(message => ws.send(message));
    } else {
      held = ws;
    }
  });
  try {
    await openChatWithToolRows(page, ctx);
    const capped = row(page, "Capped output");
    const disclosure = capped.locator(".tool-body > .disclosure").nth(0);
    const copy = disclosure.locator(".copy-btn");
    await openRaw(page, "Capped output", "input");
    const retained = (await disclosure.locator(".raw-detail").textContent()) ?? "";
    await expandRow(page, "Inspect hostile payload");
    await expect(copy).toBeEnabled();

    // The request reaches the wire and is lost; no host answer ever comes back.
    dropCaptured = true;
    await copy.click();
    await expect(copy).toHaveText("Copy…");
    await expect(copy).toBeDisabled();
    await streams[0].close({ code: 1011, reason: "no host answer" });
    await upstreams[0]?.close();
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "reconnecting", { timeout: 5_000 });

    // The pending control owns its disabled state, so the gate must not mark it.
    await expect(copy).toHaveAttribute("aria-disabled", "true");
    expect(await copy.evaluate(el => el.hasAttribute("data-connection-inert")), "pending Copy is never gated").toBe(false);

    await expect(copy).toHaveText("Copy failed", { timeout: 20_000 });
    // §7.3 disables by attribute only: the deadline clears the DOM property,
    // and the gate may still carry `aria-disabled` while the tab is offline.
    expect(await copy.evaluate(el => (el as HTMLButtonElement).disabled), "deadline re-enables the control").toBe(false);
    // A host outcome is a chat message in the bar, but this deadline has no host
    // frame, so the sr-only polite live region of the failed control announces it.
    await expect(capped.locator(".copy-status").filter({ hasText: "Copy failed" })).toHaveCount(1);
    await expect(capped.locator(".copy-status").first()).toHaveClass(/\bsr-only\b/);
    await expect(copy).toHaveText("Copy failed");

    const before = frames.length;
    await copy.click({ force: true });
    await page.waitForTimeout(300);
    await expect(copy).toHaveText("Copy failed");
    expect(frames.slice(before).filter(frame => frame.command === "captured/body"),
      "offline activations send no captured/body").toEqual([]);

    dropCaptured = false;
    await expect.poll(() => held !== undefined, { timeout: 5_000 }).toBe(true);
    held!.connectToServer();
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 10_000 });
    await expect(copy).not.toHaveAttribute("aria-disabled", "true");
    await expect(copy).not.toHaveAttribute("data-connection-inert", "true");

    await openRaw(page, "Capped output", "input");
    await copy.click();
    await expect(copy).toHaveText("Copied", { timeout: 10_000 });
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(retained);
  } finally { await ctx.dispose(); }
});

test("width ladder: inline diff wraps without page overflow at 240/320/480", async ({ page }) => {
  const ctx = await detailsServer();
  try {
    await openChatWithToolRows(page, ctx);
    await expandRow(page, "Inspect hostile payload");
    const viewer = row(page, "Inspect hostile payload").locator("[data-role='diff-viewer']");
    await expect(viewer).toHaveAttribute("data-state", "ready");
    for (const width of [240, 320, 480]) {
      await page.setViewportSize({ width, height: 720 });
      const geometry = await page.evaluate(() => {
        const el = document.querySelector("[data-role='diff-viewer']") as HTMLElement;
        return {
          scrollWidth: document.documentElement.scrollWidth,
          viewport: document.documentElement.clientWidth,
          viewerHeight: el.getBoundingClientRect().height,
          wrap: getComputedStyle(el.querySelector(".diff-side-body")!).whiteSpace,
          viewerScrollWidth: el.scrollWidth,
          viewerClientWidth: el.clientWidth,
        };
      });
      expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.viewport);
      expect(geometry.viewerHeight).toBeLessThanOrEqual(321);
      expect(geometry.wrap).toBe("pre-wrap");
      expect(geometry.viewerScrollWidth).toBeLessThanOrEqual(geometry.viewerClientWidth + 1);
    }
  } finally { await ctx.dispose(); }
});

test("refreshed tool rows: kind icon, mono target and a status chip; hostile text stays inert", async ({ page }) => {
  const ctx = await detailsServer();
  try {
    await openChatWithToolRows(page, ctx);
    const done = row(page, "Capped output");
    await expect(done).toHaveAttribute("data-presentation", "refreshed");
    await expect(done.locator(".tool-target")).toHaveText("Capped output");
    await expect(done.locator(".tool-toggle > svg.acp-icon")).toHaveCount(1);
    await expect(done.locator(".tool-toggle > .toggle-glyph > svg.acp-icon")).toHaveCount(1);
    await expect(done.locator(".acp-chip")).toHaveCount(0);
    await expect(done.locator(".tool-toggle > .status-done.sr-only")).toHaveText("done");
    await expect(done.locator(".tool-toggle > svg.acp-icon")).toHaveClass(/kind-ok/);
    await expect(done.locator(".tool-toggle > .sr-only").first()).toHaveText("(execute)");

    const failed = row(page, "Inspect hostile payload");
    await expect(failed.locator(".acp-chip")).toHaveAttribute("data-tone", "bad");
    await expect(failed.locator(".acp-chip")).toHaveText("failed");
    await expect(failed.locator(".tool-toggle > .sr-only").first()).toHaveText("(read)");

    await expandRow(page, "Inspect hostile payload");
    await openRaw(page, "Inspect hostile payload", "output");
    const output = failed.locator(".disclosure").filter({ hasText: "Details — raw output" }).locator(".raw-detail");
    await expect(output).toContainText("<script>alert(1)</script>");
    await expect(output).toContainText("onload=");
    await expect(failed.locator("script")).toHaveCount(0);
    await expect(failed.locator("svg[onload]")).toHaveCount(0);
  } finally { await ctx.dispose(); }
});

test("inline unified diff: hostile text stays literal, a new file is all additions", async ({ page }) => {
  const ctx = await detailsServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChatWithToolRows(page, ctx);
    const target = row(page, "Inspect hostile payload");
    await expandRow(page, "Inspect hostile payload");
    const diffRow = target.locator("[data-diff-index='0']");
    const unified = diffRow.locator("[data-role='diff-unified']");
    await expect(unified).toBeVisible();
    await expect(unified.locator(".diff-line[data-op='-'] .diff-text")).toHaveText(`OLD-CAPTURED ${HOSTILE}`);
    await expect(unified.locator(".diff-line[data-op='+'] .diff-text")).toHaveText(`NEW-CAPTURED ${HOSTILE}`);
    await expect(unified.locator(".diff-op").first()).toHaveText("-");
    await expect(diffRow.locator(".diff-preview")).toHaveCount(0);
    await expect(diffRow.locator('.toggle[aria-label="Details — previous content"]')).toHaveCount(0);
    expect(await diffRow.evaluate(el => ({
      scripts: el.querySelectorAll("[data-role='diff-unified'] script").length,
      onload: el.querySelectorAll("[data-role='diff-unified'] [onload]").length,
      svg: el.querySelectorAll("[data-role='diff-unified'] svg").length,
    })), "the captured body is text, never markup").toEqual({ scripts: 0, onload: 0, svg: 0 });

    const newFile = row(page, "New file diff");
    await expandRow(page, "New file diff");
    const created = newFile.locator("[data-diff-index='0'] [data-role='diff-unified']");
    await expect(created.locator(".diff-line")).toHaveCount(1);
    await expect(created.locator(".diff-line[data-op='+'] .diff-text")).toHaveText("CREATED-AT-CAPTURE");
    // The truncated side keeps the host excerpt: no inline view for it.
    await expect(newFile.locator("[data-diff-index='1'] [data-role='diff-unified']")).toHaveCount(0);
    await expect(newFile.locator("[data-diff-index='1'] .diff-preview")).toHaveCount(1);

    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("inline diff: unified is the default view and the toggle restores both panes", async ({ page }) => {
  const ctx = await detailsServer();
  try {
    await openChatWithToolRows(page, ctx);
    const target = row(page, "Delimiter diff");
    await expandRow(page, "Delimiter diff");
    const diffRow = target.locator("[data-diff-index='0']");
    const viewer = diffRow.locator("[data-role='diff-viewer']");
    await expect(viewer).toHaveAttribute("data-state", "ready");
    // Both pane roles resolve inline; the unified body is what is on screen.
    await expect(viewer.locator("[data-role='diff-side-old']")).toHaveCount(1);
    await expect(viewer.locator("[data-role='diff-side-new']")).toHaveCount(1);
    await expect(viewer.locator("[data-role='diff-side-old']")).toBeHidden();
    await expect(viewer.locator("[data-role='diff-side-new']")).toBeHidden();
    const unified = viewer.locator(".diff-unified");
    await expect(unified).toBeVisible();
    await expect(unified.locator(".diff-line[data-op='-'] .diff-text")).toHaveText(["OLD-A", "OLD-B"]);
    await expect(unified.locator(".diff-line[data-op='+'] .diff-text")).toHaveText(["NEW-A", "NEW-B"]);

    const toggle = diffRow.locator(".diff-view-mode");
    await expect(toggle).toHaveText("Side by side");
    await expect(toggle).toHaveAttribute("aria-label", "Show side by side");
    await toggle.click();
    await expect(toggle).toHaveText("Unified");
    await expect(toggle).toHaveAttribute("aria-label", "Show unified");
    await expect(unified).toBeHidden();
    await expect(viewer.locator("[data-role='diff-side-old']")).toBeVisible();
    await expect(viewer.locator("[data-role='diff-side-old'] .diff-side-body")).toHaveText("OLD-A\n---\nOLD-B");
    await expect(viewer.locator("[data-role='diff-side-new'] .diff-side-body")).toHaveText("NEW-A\n---\nNEW-B");
  } finally { await ctx.dispose(); }
});
