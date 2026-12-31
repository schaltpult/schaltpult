// 45-04 (LOG-03) tracer evidence: the shell-owned Diagnostics drawer exposes
// the warned, default-off traffic inspector against the real server, real
// WebSocket and real Chromium. The renderer is host-reported only: enabling
// needs an explicit acknowledged click, disable stops capture while the wire
// keeps producing, retained lines clear only through inline confirmation, and
// forged claims are answered with the explicit refusal copy.
import { SMOKE_AGENT_NAME } from "../support/agents.js";
import { expect } from "@playwright/test";
import { chooseUrl, openChat, openProject } from "./support/openChat";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { test, tempDir } from "./support/serverHarness";
import { agentServer } from "./support/agentServer";
import { probeAction } from "./support/discoveryProbe";
import { forgeProjectClaim } from "./support/frames";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";
import { closeShellDrawer, openHeaderDrawer } from "./support/headerMenu";
import { typePrompt } from "./support/composer";

const DISCOVERY_AGENT = join(process.cwd(), "test/support/discoveryFailureAgent.ts");
const DISCOVERY_PROBE = join(process.cwd(), "test/browser/webapp/support/discoveryProbeServer.ts");

const trafficServer = () => agentServer({
  configPrefix: "acp-traffic-web-",
  projectPrefix: "acp-traffic-web-project-",
  marker: { fileName: "smoke-marker.log", envName: "SMOKE_MARKER" },
  agents: [{ key: "smoke", displayName: SMOKE_AGENT_NAME, args: [SMOKE_AGENT] }],
});

async function openDrawer(page: import("@playwright/test").Page): Promise<void> {
  await openHeaderDrawer(page, "Diagnostics");
  await expect(page.locator("#diagnostics")).toBeVisible();
}

/** Capture is read from host facts on drawer open; re-open to refresh. */
async function reread(page: import("@playwright/test").Page): Promise<void> {
  await closeShellDrawer(page);
  await openDrawer(page);
}

const status = (page: import("@playwright/test").Page) => page.locator("[data-role='traffic-status']");
const toggle = (page: import("@playwright/test").Page) => page.locator("[data-role='traffic-toggle']");
const entries = (page: import("@playwright/test").Page) => page.locator("#diagnostics [data-role='traffic-entry']");
const diagnostics = (page: import("@playwright/test").Page) => page.locator("#diagnostics [data-role='diagnostic-entry']");

test("drawer warns while off, reads traffic on open, and never wipes diagnostics", async ({ page }) => {
  const ctx = await trafficServer();
  try {
    await openChat(page, ctx.server.url, ctx.project);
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
  } finally { await ctx.dispose(); }
});

// 45-07 (LOG-03): the unbound host answer replaces the constructed off copy —
// the default never lingers as a claim about a connection the host refused.
test("an unbound host answer replaces the constructed off state", async ({ page }) => {
  const ctx = await trafficServer();
  try {
    await page.goto(ctx.server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await expect(status(page)).toHaveText("Off — no traffic is captured.");
    await expect(toggle(page)).toBeDisabled();

    await openDrawer(page);
    await expect(status(page)).toHaveText("Traffic capture is unavailable on this connection.");
    await expect(status(page)).toHaveAttribute("data-result", "unavailable");
    await expect(toggle(page)).toBeDisabled();
  } finally { await ctx.dispose(); }
});

// 45-07 (LOG-03): the initial state belongs to the document, not the renderer
// bundle. A second renderer starts unclaimed even while the host ring is on,
// then takes the host's facts when its own drawer read returns.
test("a second renderer keeps its own unclaimed state until its host read", async ({ page, context }) => {
  const ctx = await trafficServer();
  const second = await context.newPage();
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await openDrawer(page);
    await toggle(page).click();
    await expect(status(page)).toHaveText("On — capturing chat and discovery traffic. Frames may contain sensitive content.");
    await expect(status(page)).toHaveAttribute("data-result", "on");

    await second.goto(chooseUrl(ctx.server.url));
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
  } finally {
    await second.close();
    await ctx.dispose();
  }
});

test("warned off → on → off retains attributed chat lines and clearing needs confirmation", async ({ page }) => {
  const ctx = await trafficServer();
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await openDrawer(page);
    await expect(status(page)).toHaveText("Off — no traffic is captured.");

    await toggle(page).click();
    await expect(toggle(page)).toHaveAttribute("aria-pressed", "true");
    await expect(toggle(page)).toHaveText("Disable traffic capture");
    await expect(status(page)).toHaveText("On — capturing chat and discovery traffic. Frames may contain sensitive content.");
    // The warning stays visible while capture is on.
    await expect(page.locator("[data-role='traffic-warning']")).toBeVisible();

    await typePrompt(page, "traffic on");
    await expect(page.locator("#app [data-role='row-md']", { hasText: "Smoke stream 2." })).toHaveCount(1);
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
    await typePrompt(page, "traffic after disable");
    await expect(page.locator("#app [data-role='row-user']", { hasText: "traffic after disable" })).toHaveCount(1);
    await expect(page.locator("#app [data-role='row-md']", { hasText: "Smoke stream 2." })).toHaveCount(2);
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
  } finally { await ctx.dispose(); }
});

test("a malformed frame renders the RAW fallback on one inert line", async ({ page }) => {
  const ctx = await trafficServer();
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await openDrawer(page);
    await toggle(page).click();
    await expect(status(page)).toHaveText("On — capturing chat and discovery traffic. Frames may contain sensitive content.");
    await typePrompt(page, "rawframe: probe");
    await expect(page.locator("#app [data-role='row-md']", { hasText: "Smoke stream 2." })).toHaveCount(1);
    await reread(page);
    const raw = page.locator("#diagnostics [data-role='traffic-entry'][data-class='raw']").first();
    await expect(raw).toBeVisible();
    await expect(raw).toHaveAttribute("data-connection", "chat");
    await expect(raw).toHaveAttribute("data-direction", "agent->client");
    await expect(raw).toContainText(" RAW ");
    expect(await raw.textContent()).not.toContain("\n");
  } finally { await ctx.dispose(); }
});

test("a forged project claim renders the explicit refusal with no lines", async ({ page }) => {
  const ctx = await trafficServer();
  // A real server, but the browser's own traffic/read claim is rewritten to a
  // forged project id: the refusal must reach the renderer unchanged.
  await forgeProjectClaim(page, "traffic/read", "forged-project-id");
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await openDrawer(page);
    await expect(status(page)).toHaveText("Refused: traffic capture is unavailable for this project.");
    await expect(entries(page)).toHaveCount(0);
    await expect(toggle(page)).toBeDisabled();
  } finally { await ctx.dispose(); }
});

// 45-05 (PAR-095 discovery half): a real consent-gated discovery operation
// rides the same traffic inspector and stops appending the moment capture is
// disabled. The probe is the test-only composition entry.
async function discoveryTrafficServer() {
  const probeDir = await tempDir("acp-traffic-discovery-probe-");
  const ctx = await agentServer({
    configPrefix: "acp-traffic-discovery-",
    projectPrefix: "acp-traffic-discovery-project-",
    script: DISCOVERY_PROBE,
    scriptArgs: ["--port", "0"],
    env: { ACP_PROBE_DIR: probeDir },
    rawAgents: (configDir) => ({
      smoke: {
        command: process.execPath,
        args: [SMOKE_AGENT],
        displayName: SMOKE_AGENT_NAME,
        env: { SMOKE_MARKER: join(configDir, "smoke-marker.log") },
      },
      "discovery-fixture": {
        command: process.execPath,
        args: [DISCOVERY_AGENT],
        displayName: "Discovery Fixture",
        env: { DISCOVERY_MODE: "session-list", DISCOVERY_MARKER: join(configDir, "discovery-marker.log") },
      },
    }),
  });
  return {
    server: ctx.server,
    project: ctx.project,
    probeDir,
    dispose: async () => {
      await ctx.dispose();
      await rm(probeDir, { recursive: true, force: true });
    },
  };
}

test("discovery traffic lines are attributed and stop immediately on disable", async ({ page }) => {
  const ctx = await discoveryTrafficServer();
  try {
    await openChat(page, ctx.server.url, ctx.project);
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
  } finally { await ctx.dispose(); }
});
