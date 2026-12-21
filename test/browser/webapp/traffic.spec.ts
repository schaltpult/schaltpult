// 45-04 (LOG-03) tracer evidence: the shell-owned Diagnostics drawer exposes
// the warned, default-off traffic inspector against the real server, real
// WebSocket and real Chromium. The renderer is host-reported only: enabling
// needs an explicit acknowledged click, disable stops capture while the wire
// keeps producing, retained lines clear only through inline confirmation, and
// forged claims are answered with the explicit refusal copy.
import { expect } from "@playwright/test";
import { openChat as openChatShared, openProject } from "./support/openChat";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServerWith, test } from "./support/serverHarness";
import { probeAction } from "./support/discoveryProbe";
import { forgeProjectClaim } from "./support/frames";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";
import { clickHeaderMenu } from "./support/headerMenu";

const DISCOVERY_AGENT = join(process.cwd(), "test/support/discoveryFailureAgent.ts");
const DISCOVERY_PROBE = join(process.cwd(), "test/browser/webapp/support/discoveryProbeServer.ts");

async function trafficServer() {
  const configDir = await mkdtemp(join(tmpdir(), "acp-traffic-web-"));
  const configPath = join(configDir, "agents.json");
  const markerPath = join(configDir, "smoke-marker.log");
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-traffic-web-project-")));
  await writeFile(configPath, JSON.stringify({
    smoke: {
      command: process.execPath,
      args: [SMOKE_AGENT],
      displayName: "Smoke Agent",
      env: { SMOKE_MARKER: markerPath },
    },
  }));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  return { server, project, dispose: () => server.dispose() };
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

/** Capture is read from host facts on drawer open; re-open to refresh. */
async function reread(page: import("@playwright/test").Page): Promise<void> {
  await page.locator("#shell-drawer-close").click();
  await expect(page.locator("#diagnostics")).toBeHidden();
  await openDrawer(page);
}

const send = async (page: import("@playwright/test").Page, text: string) => {
  const composer = page.locator("textarea[data-role='composer-input']");
  await composer.fill(text);
  await composer.press("Enter");
};

const status = (page: import("@playwright/test").Page) => page.locator("[data-role='traffic-status']");
const toggle = (page: import("@playwright/test").Page) => page.locator("[data-role='traffic-toggle']");
const entries = (page: import("@playwright/test").Page) => page.locator("#diagnostics [data-role='traffic-entry']");
const diagnostics = (page: import("@playwright/test").Page) => page.locator("#diagnostics [data-role='diagnostic-entry']");

// 45-07 (LOG-03): before the host answers, the section already states the off
// copy and offers no actionable control. The absent `data-result` is the
// observable "unclaimed" state; the host's bound frame is what enables capture.
test("the off state renders unclaimed until the host read returns", async ({ page }) => {
  const ctx = await trafficServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx);
    // No drawer interaction yet: no traffic/read has been posted.
    await expect(status(page)).toHaveText("Off — no traffic is captured.");
    await expect(status(page)).not.toHaveAttribute("data-result");
    await expect(toggle(page)).toBeDisabled();
    await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
    await expect(toggle(page)).toHaveText("Enable traffic capture");

    await openDrawer(page);
    // The host's bound answer supplies the enabled state; construction did not.
    await expect(toggle(page)).toBeEnabled();
    await expect(status(page)).toHaveText("Off — no traffic is captured.");
    await expect(status(page)).toHaveAttribute("data-result", "off");
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("drawer warns while off, reads traffic on open, and never wipes diagnostics", async ({ page }) => {
  const ctx = await trafficServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx);
    await openDrawer(page);
    await expect(page.locator("[data-role='traffic-warning']")).toBeVisible();
    await expect(page.locator("[data-role='traffic-warning']")).toContainText("Capture is never saved and turns off when the server restarts.");
    await expect(status(page)).toHaveText("Off — no traffic is captured.");
    await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
    await expect(toggle(page)).toHaveText("Enable traffic capture");
    await expect(entries(page)).toHaveCount(0);
    await expect(page.locator("[data-role='traffic-empty']")).toContainText("No traffic lines captured.");
    await expect(page.locator("[data-role='traffic-empty']")).toContainText("Traffic lines appear here after capture is enabled.");
    await expect(diagnostics(page)).not.toHaveCount(0);
    const before = await diagnostics(page).allTextContents();

    await toggle(page).click();
    await expect(status(page)).toHaveText("On — capturing chat and discovery traffic. Frames may contain sensitive content.");
    // The traffic refresh replaces only its own section.
    expect(await diagnostics(page).allTextContents()).toEqual(before);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

// 45-07 (LOG-03): the constructed default is a starting point only. A host
// frame reporting capture on survives a close/reopen instead of being reset.
test("an enabled capture survives closing and reopening the drawer", async ({ page }) => {
  const ctx = await trafficServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx);
    await openDrawer(page);
    await toggle(page).click();
    await expect(status(page)).toHaveText("On — capturing chat and discovery traffic. Frames may contain sensitive content.");
    await expect(toggle(page)).toHaveAttribute("aria-pressed", "true");

    await page.locator("#shell-drawer-close").click();
    await expect(page.locator("#diagnostics")).toBeHidden();
    await openDrawer(page);
    await expect(status(page)).toHaveText("On — capturing chat and discovery traffic. Frames may contain sensitive content.");
    await expect(status(page)).toHaveAttribute("data-result", "on");
    await expect(toggle(page)).toHaveAttribute("aria-pressed", "true");
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

// 45-07 (LOG-03): the unbound host answer replaces the constructed off copy —
// the default never lingers as a claim about a connection the host refused.
test("an unbound host answer replaces the constructed off state", async ({ page }) => {
  const ctx = await trafficServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(ctx.server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await expect(status(page)).toHaveText("Off — no traffic is captured.");
    await expect(toggle(page)).toBeDisabled();

    await openDrawer(page);
    await expect(status(page)).toHaveText("Traffic capture is unavailable on this connection.");
    await expect(status(page)).toHaveAttribute("data-result", "unavailable");
    await expect(toggle(page)).toBeDisabled();
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

// 45-07 (LOG-03): the initial state belongs to the document, not the renderer
// bundle. A second renderer starts unclaimed even while the host ring is on,
// then takes the host's facts when its own drawer read returns.
test("a second renderer keeps its own unclaimed state until its host read", async ({ page, context }) => {
  const ctx = await trafficServer();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const second = await context.newPage();
  second.on("pageerror", (error) => errors.push(error.message));
  try {
    await openChat(page, ctx);
    await openDrawer(page);
    await toggle(page).click();
    await expect(status(page)).toHaveText("On — capturing chat and discovery traffic. Frames may contain sensitive content.");
    await expect(status(page)).toHaveAttribute("data-result", "on");

    await second.goto(ctx.server.url);
    await expect(second.locator("#app")).toHaveAttribute("data-state", "authorized");
    // Fresh document: no shared construction default, no inherited host claim.
    await expect(status(second)).toHaveText("Off — no traffic is captured.");
    await expect(status(second)).not.toHaveAttribute("data-result");
    await expect(toggle(second)).toBeDisabled();
    await expect(toggle(second)).toHaveAttribute("aria-pressed", "false");

    await openProject(second, second.url(), ctx.project);
    await expect(second.locator("#project-message[data-result='selected']")).toHaveCount(1);
    await expect(second.locator("#app [data-role='timeline']")).toHaveCount(1);
    await expect(second.locator("#stop-chat")).toBeVisible();

    // The host ring is shared per project, so B's own read reports capture on.
    await openDrawer(second);
    await expect(status(second)).toHaveText("On — capturing chat and discovery traffic. Frames may contain sensitive content.");
    await expect(status(second)).toHaveAttribute("data-result", "on");
    await expect(toggle(second)).toHaveAttribute("aria-pressed", "true");
    expect(errors).toEqual([]);
  } finally {
    await second.close();
    await ctx.dispose();
  }
});

test("warned off → on → off retains attributed chat lines and clearing needs confirmation", async ({ page }) => {
  const ctx = await trafficServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx);
    await openDrawer(page);
    await expect(status(page)).toHaveText("Off — no traffic is captured.");

    await toggle(page).click();
    await expect(toggle(page)).toHaveAttribute("aria-pressed", "true");
    await expect(toggle(page)).toHaveText("Disable traffic capture");
    await expect(status(page)).toHaveText("On — capturing chat and discovery traffic. Frames may contain sensitive content.");
    // The warning stays visible while capture is on.
    await expect(page.locator("[data-role='traffic-warning']")).toBeVisible();

    await send(page, "traffic on");
    await expect(page.locator("#app .row.md", { hasText: "Smoke stream 2." })).toHaveCount(1);
    await reread(page);
    await expect(entries(page).first()).toBeVisible();
    const first = entries(page).first();
    await expect(first).toHaveAttribute("data-connection", "chat");
    await expect(first).toHaveAttribute("data-direction", /^(client->agent|agent->client)$/);
    await expect(first).toHaveAttribute("data-class", /^(request|response|notification|raw)$/);
    await expect(first).toContainText("[chat=");
    const retained = await entries(page).count();
    expect(retained).toBeGreaterThan(0);

    await toggle(page).click();
    await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
    await expect(toggle(page)).toHaveText("Enable traffic capture");
    await expect(status(page)).toHaveText("Off — capture stopped. Lines below were captured before it was disabled.");
    await expect(entries(page)).toHaveCount(retained);

    // The chat wire keeps producing, but a disabled capture appends nothing.
    await send(page, "traffic after disable");
    await expect(page.locator("#app .row.user", { hasText: "traffic after disable" })).toHaveCount(1);
    await expect(page.locator("#app .row.md", { hasText: "Smoke stream 2." })).toHaveCount(2);
    // Re-read on open: the retained lines are unchanged and still attributed.
    await reread(page);
    await expect(status(page)).toHaveText("Off — capture stopped. Lines below were captured before it was disabled.");
    await expect(entries(page)).toHaveCount(retained);

    // Inline confirmation: Keep keeps the lines, Clear clears them without
    // re-enabling capture.
    await page.locator("[data-role='traffic-clear']").click();
    await expect(page.locator("[data-role='traffic-confirm']")).toBeVisible();
    await expect(page.locator("[data-role='traffic-confirm']")).toContainText("Clear the captured traffic lines? They cannot be recovered.");
    await expect(page.locator("[data-role='traffic-clear-confirm']")).toHaveText("Clear lines");
    await expect(page.locator("[data-role='traffic-clear-keep']")).toHaveText("Keep lines");
    await page.locator("[data-role='traffic-clear-keep']").click();
    await expect(page.locator("[data-role='traffic-confirm']")).toBeHidden();
    await expect(entries(page)).toHaveCount(retained);

    await page.locator("[data-role='traffic-clear']").click();
    await page.locator("[data-role='traffic-clear-confirm']").click();
    await expect(entries(page)).toHaveCount(0);
    await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
    await expect(status(page)).toHaveText("Off — no traffic is captured.");
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a malformed frame renders the RAW fallback on one inert line", async ({ page }) => {
  const ctx = await trafficServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx);
    await openDrawer(page);
    await toggle(page).click();
    await expect(status(page)).toHaveText("On — capturing chat and discovery traffic. Frames may contain sensitive content.");
    await send(page, "rawframe: probe");
    await expect(page.locator("#app .row.md", { hasText: "Smoke stream 2." })).toHaveCount(1);
    await reread(page);
    const raw = page.locator("#diagnostics [data-role='traffic-entry'][data-class='raw']").first();
    await expect(raw).toBeVisible();
    await expect(raw).toHaveAttribute("data-connection", "chat");
    await expect(raw).toHaveAttribute("data-direction", "agent->client");
    await expect(raw).toContainText(" RAW ");
    expect(await raw.textContent()).not.toContain("\n");
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a forged project claim renders the explicit refusal with no lines", async ({ page }) => {
  const ctx = await trafficServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  // A real server, but the browser's own traffic/read claim is rewritten to a
  // forged project id: the refusal must reach the renderer unchanged.
  await forgeProjectClaim(page, "traffic/read", "forged-project-id");
  try {
    await openChat(page, ctx);
    await openDrawer(page);
    await expect(status(page)).toHaveText("Refused: traffic capture is unavailable for this project.");
    await expect(entries(page)).toHaveCount(0);
    await expect(toggle(page)).toBeDisabled();
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("an unbound connection renders the unavailable state with capture disabled", async ({ page }) => {
  const ctx = await trafficServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(ctx.server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await openDrawer(page);
    await expect(status(page)).toHaveText("Traffic capture is unavailable on this connection.");
    await expect(toggle(page)).toBeDisabled();
    await expect(entries(page)).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

// 45-05 (PAR-095 discovery half): a real consent-gated discovery operation
// rides the same traffic inspector and stops appending the moment capture is
// disabled. The probe is the test-only composition entry.
async function discoveryTrafficServer() {
  const configDir = await mkdtemp(join(tmpdir(), "acp-traffic-discovery-"));
  const configPath = join(configDir, "agents.json");
  const probeDir = await mkdtemp(join(tmpdir(), "acp-traffic-discovery-probe-"));
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-traffic-discovery-project-")));
  await writeFile(configPath, JSON.stringify({
    smoke: {
      command: process.execPath,
      args: [SMOKE_AGENT],
      displayName: "Smoke Agent",
      env: { SMOKE_MARKER: join(configDir, "smoke-marker.log") },
    },
    "discovery-fixture": {
      command: process.execPath,
      args: [DISCOVERY_AGENT],
      displayName: "Discovery Fixture",
      env: { DISCOVERY_MODE: "session-list", DISCOVERY_MARKER: join(configDir, "discovery-marker.log") },
    },
  }));
  const server = await startServerWith({
    script: DISCOVERY_PROBE,
    scriptArgs: ["--port", "0"],
    env: { SCHALTPULT_CONFIG: configPath, ACP_PROBE_DIR: probeDir },
  });
  return {
    server,
    project,
    probeDir,
    dispose: async () => {
      await server.dispose();
      await rm(configDir, { recursive: true, force: true });
      await rm(probeDir, { recursive: true, force: true });
      await rm(project, { recursive: true, force: true });
    },
  };
}

test("discovery traffic lines are attributed and stop immediately on disable", async ({ page }) => {
  const ctx = await discoveryTrafficServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx);
    await openDrawer(page);
    await toggle(page).click();
    await expect(status(page)).toHaveText("On — capturing chat and discovery traffic. Frames may contain sensitive content.");

    const first = await probeAction(ctx, "discovery-fixture", true);
    expect(first.ok).toBe(true);
    expect(first.status).toBe("ok");
    const firstOperation = first.operationId as string;
    await reread(page);
    const discoveryLines = page.locator("#diagnostics [data-role='traffic-entry'][data-connection='discovery']");
    await expect(discoveryLines.first()).toBeVisible();
    await expect(discoveryLines.filter({ hasText: `[discovery agent=discovery-fixture op=${firstOperation}]` }).first()).toHaveCount(1);
    const retained = await entries(page).count();
    expect(retained).toBeGreaterThan(0);

    await toggle(page).click();
    await expect(status(page)).toHaveText("Off — capture stopped. Lines below were captured before it was disabled.");
    await expect(entries(page)).toHaveCount(retained);

    // A new real operation while capture is off appends nothing.
    const second = await probeAction(ctx, "discovery-fixture", true);
    expect(second.ok).toBe(true);
    expect(second.status).toBe("ok");
    await reread(page);
    await expect(status(page)).toHaveText("Off — capture stopped. Lines below were captured before it was disabled.");
    await expect(entries(page)).toHaveCount(retained);
    await expect(page.locator("#diagnostics [data-role='traffic-entry']").filter({ hasText: String(second.operationId) })).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});
