// 45-06 (LOG-04) evidence: the configuration-report section against the real
// server, real WebSocket and real Chromium. Server facts render before a
// project is bound, project facts only through the bound authority, a foreign
// claim is refused with no project data, agent definition argv/env sentinels never reach
// the DOM, and copy equals exactly what the screen rendered.
import { expect } from "@playwright/test";
import { openChat as openChatShared } from "./support/openChat";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServerWith, test } from "./support/serverHarness";
import { forgeProjectClaim } from "./support/frames";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";
import { clickHeaderMenu } from "./support/headerMenu";

const ARGV_SENTINEL = "ARGV_REPORT_SENTINEL_45_06";
const ENV_SENTINEL = "ENV_REPORT_SENTINEL_45_06";

async function reportServer(opts: { env?: Record<string, string> } = {}) {
  const configDir = await mkdtemp(join(tmpdir(), "acp-report-web-"));
  const configPath = join(configDir, "agents.json");
  const markerPath = join(configDir, "smoke-marker.log");
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-report-web-project-")));
  await writeFile(configPath, JSON.stringify({
    smoke: {
      command: process.execPath,
      args: [SMOKE_AGENT, ARGV_SENTINEL],
      displayName: "Smoke Agent",
      env: { SMOKE_MARKER: markerPath, REPORT_SECRET: ENV_SENTINEL },
    },
  }));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath, ...opts.env } });
  return {
    server,
    project,
    dispose: async () => {
      await server.dispose();
      await rm(configDir, { recursive: true, force: true });
      await rm(project, { recursive: true, force: true });
    },
  };
}

async function openChat(page: import("@playwright/test").Page, ctx: { server: { url: string }; project: string }): Promise<void> {
  await openChatShared(page, ctx.server.url, ctx.project);
}

async function openDrawer(page: import("@playwright/test").Page): Promise<void> {
  if (await page.locator("#diagnostics").isVisible()) {
    await page.locator("#shell-drawer-close").click();
    await expect(page.locator("#diagnostics")).toBeHidden();
  }
  await clickHeaderMenu(page, "Diagnostics");
  await expect(page.locator("#diagnostics")).toBeVisible();
}

const body = (page: import("@playwright/test").Page) => page.locator("[data-role='report-body']");
const read = (page: import("@playwright/test").Page) => page.locator("[data-role='report-read']");

test("before binding, the report shows server facts and the unbound note", async ({ page }) => {
  const ctx = await reportServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(ctx.server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await openDrawer(page);
    // No automatic fetch on drawer open: the section keeps its empty state.
    await expect(body(page)).toContainText("No report has been read yet.");
    await expect(body(page)).toContainText("Choose Read configuration report to add sanitized troubleshooting facts.");

    await read(page).click();
    await expect(body(page)).toContainText(/Platform: .+ \(.+\)/);
    await expect(body(page)).toContainText("Client version:");
    await expect(body(page)).toContainText(/PATH directories \(\d+\):/);
    await expect(body(page)).toContainText("Select a project to include effective layers, launch shapes and the last agentInfo.");
    await expect(body(page)).not.toContainText("Effective layers:");
    await expect(page.locator("[data-role='report-layers']")).toHaveCount(0);
    await expect(page.locator("[data-role='report-launch-shapes']")).toHaveCount(0);
    await expect(page.locator("[data-role='report-agent-info']")).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a bound project adds effective layers, launch shapes and the last agentInfo", async ({ page }) => {
  const ctx = await reportServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx);
    await openDrawer(page);
    await read(page).click();
    await expect(body(page)).toContainText("Effective layers:");
    await expect(page.locator("[data-role='report-layer']")).toHaveCount(2);
    await expect(body(page)).toContainText("Global: present");
    await expect(body(page)).toContainText("Project: not present");
    await expect(body(page)).not.toContainText("Built-in");
    await expect(body(page)).toContainText("Launch shapes:");
    await expect(page.locator("[data-role='report-launch-shape']").filter({ hasText: "smoke —" })).toHaveCount(1);
    await expect(body(page)).not.toContainText("Select a project to include effective layers");
    // The report is a snapshot: re-read until initialize has been mirrored.
    await expect(async () => {
      await read(page).click();
      await expect(page.locator("[data-role='report-agent-info-row']")).toHaveCount(1);
    }).toPass({ timeout: 15_000 });
    await expect(body(page)).toContainText("Last agentInfo:");
    await expect(page.locator("[data-role='report-agent-info-row']")).toHaveText("smoke — installed-smoke 1 — ACP v1");
    // The drawer reads diagnostics once on open; reopen it now that initialize
    // has completed so the handshake entry names the negotiated protocol.
    await page.locator("#shell-drawer-close").click();
    await expect(page.locator("#diagnostics")).toBeHidden();
    await clickHeaderMenu(page, "Diagnostics");
    await expect(page.locator("#diagnostics")).toBeVisible();
    await expect(
      page.locator("#diagnostics [data-role='diagnostic-entry'][data-kind='handshake']")
        .filter({ hasText: "initialized — ACP v1" }),
    ).toHaveCount(1);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a foreign project claim renders the refusal with server facts and no project data", async ({ page }) => {
  const ctx = await reportServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  // A real server, but the browser's own report claim is rewritten to a
  // foreign project id: the refusal reaches the renderer unchanged.
  await forgeProjectClaim(page, "report/read", "forged-report-project");
  try {
    await openChat(page, ctx);
    await openDrawer(page);
    await read(page).click();
    await expect(page.locator("[data-role='report-refused']")).toHaveText("Refused: this connection is not authorized for the requested project's report.");
    await expect(body(page)).not.toContainText("Effective layers:");
    await expect(body(page)).not.toContainText("Launch shapes:");
    await expect(page.locator("[data-role='report-layers']")).toHaveCount(0);
    await expect(page.locator("[data-role='report-launch-shape']")).toHaveCount(0);
    // Server facts still render.
    await expect(body(page)).toContainText(/Platform: .+ \(.+\)/);
    await expect(body(page)).toContainText("Client version:");
    await expect(body(page)).toContainText(/PATH directories \(\d+\):/);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("agent definition argument and environment sentinels never reach the report DOM", async ({ page }) => {
  const ctx = await reportServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx);
    await openDrawer(page);
    await read(page).click();
    const shape = page.locator("[data-role='report-launch-shape']").filter({ hasText: "smoke —" });
    await expect(shape).toHaveCount(1);
    await expect(shape).toContainText("2 argument(s), env present, display name present");
    await expect(page.locator("#diagnostics")).not.toContainText(ARGV_SENTINEL);
    await expect(page.locator("#diagnostics")).not.toContainText(ENV_SENTINEL);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("copy writes exactly the rendered report body and confirms visibly", async ({ page, context }) => {
  const ctx = await reportServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(ctx.server.url).origin });
  try {
    await openChat(page, ctx);
    await openDrawer(page);
    await read(page).click();
    await expect(body(page)).toContainText("Effective layers:");
    const rendered = (await body(page).textContent()) ?? "";
    await page.locator("[data-role='report-copy']").click();
    await expect(page.locator("[data-role='report-status']")).toHaveText("Report copied.");
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toBe(rendered);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("copy failure is reported visibly", async ({ page }) => {
  const ctx = await reportServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: () => Promise.reject(new Error("clipboard denied")) },
    });
    // The helper falls back to the legacy copy command when the async write
    // rejects, and headless Chromium lets that succeed; refuse it too so the
    // whole copy path is denied.
    document.execCommand = () => false;
  });
  try {
    await openChat(page, ctx);
    await openDrawer(page);
    await read(page).click();
    await expect(body(page)).toContainText("Effective layers:");
    await page.locator("[data-role='report-copy']").click();
    await expect(page.locator("[data-role='report-status']")).toHaveText("Copy failed — select the report text and copy it manually.");
    await expect(page.locator("[data-role='report-status']")).toHaveAttribute("data-result", "failed");
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("zero PATH directories render an empty bounded list", async ({ page }) => {
  // A login shell that reports no environment yields no PATH directories.
  const ctx = await reportServer({ env: { SHELL: "/bin/true" } });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(ctx.server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await openDrawer(page);
    await read(page).click();
    await expect(page.locator("[data-role='report-path-heading']")).toHaveText("PATH directories (0):");
    await expect(page.locator("[data-role='report-path-entry']")).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("the explicit read shows the reading state while in flight", async ({ page }) => {
  const ctx = await reportServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.routeWebSocket(/\/api\/stream$/, ws => {
    const server = ws.connectToServer();
    ws.onMessage(message => {
      const text = typeof message === "string" ? message : message.toString("utf8");
      let report = false;
      try {
        const frame = JSON.parse(text) as Record<string, unknown> | null;
        report = frame !== null && typeof frame === "object" && frame.command === "report/read";
      } catch { /* non-JSON frames are forwarded verbatim */ }
      if (report) setTimeout(() => server.send(text), 1000);
      else server.send(text);
    });
  });
  try {
    await page.goto(ctx.server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await openDrawer(page);
    await read(page).click();
    await expect(body(page)).toContainText("Reading the configuration report…");
    await expect(body(page)).toContainText("Client version:", { timeout: 5000 });
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});
