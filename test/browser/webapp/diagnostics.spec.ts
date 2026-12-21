// 40-15-01 tracer: real launch/handshake/stderr/crash failures reach the
// authorized browser diagnostics drawer — including before any successful
// chat. Diagnostics are project-scoped, render inertly under CSP and never
// carry argv/env credential values.
import { expect } from "@playwright/test";
import { launchAgent, openProject } from "./support/openChat";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServerWith, test } from "./support/serverHarness";
import { probeAction } from "./support/discoveryProbe";
import { clickHeaderMenu } from "./support/headerMenu";

const DIAG_AGENT = join(process.cwd(), "test/support/diagnosticsAgent.ts");
const BROKEN_COMMAND = "/nonexistent/acp-agent-40-15";
const ARGV_SENTINEL = "ARGV_SECRET_SENTINEL_40_15";
const ENV_SENTINEL = "ENV_SECRET_SENTINEL_40_15";
const DISCOVERY_AGENT = join(process.cwd(), "test/support/discoveryFailureAgent.ts");
const DISCOVERY_PROBE = join(process.cwd(), "test/browser/webapp/support/discoveryProbeServer.ts");

async function diagServer(opts: { crash?: boolean } = {}) {
  const configDir = await mkdtemp(join(tmpdir(), "acp-diag-"));
  const configPath = join(configDir, "agents.json");
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-diag-project-")));
  await writeFile(configPath, JSON.stringify({
    diag: {
      command: process.execPath,
      args: [DIAG_AGENT],
      displayName: "Diagnostics Agent",
      env: {
        DIAG_SECRET: ENV_SENTINEL,
        ...(opts.crash ? { DIAG_CRASH: "1" } : {}),
      },
    },
    broken: {
      command: BROKEN_COMMAND,
      args: ["--token", ARGV_SENTINEL],
      displayName: "Broken Agent",
    },
  }));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  return { server, project, dispose: () => server.dispose() };
}

async function startChat(page: import("@playwright/test").Page, ctx: { server: { url: string }; project: string }): Promise<void> {
  await page.goto(ctx.server.url);
  await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
  await openProject(page, page.url(), ctx.project);
  await expect(page.locator("#project-message")).toHaveAttribute("data-result", "selected");
  await launchAgent(page, "diag");
  await page.locator("#app .consent .btn-primary").click();
  await expect(page.locator("#app [data-role='timeline']")).toHaveCount(1);
  await expect(page.locator("#stop-chat")).toBeVisible();
}

// 45-05: the probe is its own composition entry; it starts the real server and
// drives ProjectRuntime.discovery from an out-of-process action file.
async function discoveryServer() {
  const configDir = await mkdtemp(join(tmpdir(), "acp-discovery-web-"));
  const configPath = join(configDir, "agents.json");
  const probeDir = await mkdtemp(join(tmpdir(), "acp-discovery-probe-"));
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-discovery-project-")));
  await writeFile(configPath, JSON.stringify({
    "discovery-handshake": {
      command: process.execPath,
      args: [DISCOVERY_AGENT],
      displayName: "Discovery Handshake",
      env: { DISCOVERY_MODE: "exit-before-init", DISCOVERY_MARKER: join(configDir, "handshake.log") },
    },
    "discovery-setup": {
      command: process.execPath,
      args: [DISCOVERY_AGENT],
      displayName: "Discovery Setup",
      env: { DISCOVERY_MODE: "session-list", DISCOVERY_MARKER: join(configDir, "setup.log") },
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

async function reread(page: import("@playwright/test").Page): Promise<void> {
  if (await page.locator("#diagnostics").isVisible()) {
    await page.locator("#shell-drawer-close").click();
    await expect(page.locator("#diagnostics")).toBeHidden();
  }
  await openDrawer(page);
}

async function waitReady(page: import("@playwright/test").Page): Promise<void> {
  // The composer is enabled at chat-shell mount too, so its enabled state is
  // not a readiness signal. `lifecycle: initialized` is recorded before this
  // spec's stderr assertions; the drawer is a snapshot, so re-read it until
  // the entry lands.
  await expect(async () => {
    if (await page.locator("#diagnostics").isVisible()) {
      await page.locator("#shell-drawer-close").click();
      await expect(page.locator("#diagnostics")).toBeHidden();
    }
    await clickHeaderMenu(page, "Diagnostics");
    await expect(page.locator("#diagnostics")).toBeVisible();
    await expect(entries(page, "lifecycle").filter({ hasText: "initialized" })).toHaveCount(1);
  }).toPass();
  await page.locator("#shell-drawer-close").click();
  await expect(page.locator("#diagnostics")).toBeHidden();
}

async function openDrawer(page: import("@playwright/test").Page): Promise<void> {
  if (await page.locator("#diagnostics").isVisible()) {
    await page.locator("#shell-drawer-close").click();
    await expect(page.locator("#diagnostics")).toBeHidden();
  }
  await clickHeaderMenu(page, "Diagnostics");
  await expect(page.locator("#diagnostics")).toBeVisible();
  await expect(page.locator("#shell-drawer")).toHaveAttribute("aria-label", "Diagnostics");
  // The rail strip's Diagnostics button is the drawer trigger that tracks expanded state.
  await expect(page.locator("#strip-diagnostics")).toHaveAttribute("aria-expanded", "true");
}

const entries = (page: import("@playwright/test").Page, kind: string) =>
  page.locator(`#diagnostics [data-role='diagnostic-entry'][data-kind='${kind}']`);

test("missing executable and failed handshake are visible before any successful chat", async ({ page }) => {
  const ctx = await diagServer();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.goto(ctx.server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await openProject(page, page.url(), ctx.project);
    await expect(page.locator("#project-message")).toHaveAttribute("data-result", "selected");
    await launchAgent(page, "broken");
    await page.locator("#app .consent .btn-primary").click();
    // No chat exists: the launch itself failed.
    await expect(page.locator("#app [data-role='timeline']")).toHaveCount(0);
    await openDrawer(page);
    await expect(entries(page, "launch")).toHaveCount(1);
    await expect(entries(page, "launch")).toContainText(BROKEN_COMMAND);
    await expect(entries(page, "launch")).toContainText("2 argument(s)");
    // R2-1 (F19): the group heading carries the project name, never the id;
    // the launch's cwd stays in its own line.
    const projectName = ctx.project.split(/[\\/]/).filter(Boolean).pop()!;
    await expect(page.locator("#diagnostics [data-role='diagnostic-project']")).toHaveText(projectName);
    await expect(entries(page, "launch")).toContainText(ctx.project);
    await expect(entries(page, "handshake")).toHaveCount(1);
    await expect(entries(page, "handshake")).toHaveAttribute("data-filter", "errors");
    const handshakeChip = entries(page, "handshake").locator("[data-role='diagnostic-level']");
    await expect(handshakeChip).toHaveText("Handshake");
    await expect(handshakeChip).toHaveAttribute("data-tone", "bad");
    // The Errors filter keeps the failed handshake and hides the launch row.
    await page.locator("[data-role='diagnostics-filter'][data-filter='errors']").click();
    await expect(entries(page, "handshake")).toBeVisible();
    await expect(entries(page, "launch")).toBeHidden();
    // 40-WR-05: a failed launch is never reported as a stopped conversation.
    await expect(page.locator("#stop-ended")).toBeHidden();
    await expect(page.locator("#stopped-work")).toBeHidden();
    // Authorized consent preview showed argv; diagnostics never do.
    await expect(page.locator("#diagnostics")).not.toContainText(ARGV_SENTINEL);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("diagnostics remain readable after a refresh (restored project authority)", async ({ page }) => {
  const ctx = await diagServer();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await startChat(page, ctx);
    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    // D-02: a launch the reload interrupted resets to the launcher surface;
    // the completed root stays reachable from the Running rail.
    await expect(page.locator("[data-role='chat-empty']")).toBeVisible();
    const card = page.locator("#running-region .card").first();
    await expect(card.locator(".card-state")).toHaveText("Ready", { timeout: 20_000 });
    await card.locator(".card-main").click();
    await expect(page.locator("#app [data-role='timeline']")).toHaveCount(1);
    await expect(page.locator("#stop-chat")).toBeVisible();
    await openDrawer(page);
    await expect(entries(page, "lifecycle")).not.toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("real stderr (fragmented UTF-8, control bytes) and hostile HTML render inertly", async ({ page }) => {
  const ctx = await diagServer();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await startChat(page, ctx);
    await waitReady(page);
    await openDrawer(page);
    await expect(async () => {
      await expect(entries(page, "stderr").filter({ hasText: "café 🎉" })).toHaveCount(1);
    }).toPass();
    const hostile = entries(page, "stderr").filter({ hasText: "onerror" });
    await expect(hostile).toHaveCount(1);
    // Inert text only: no element, no handler, no navigation surface.
    await expect(page.locator("#diagnostics img")).toHaveCount(0);
    await expect(page.locator("#diagnostics a[href]")).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
    // Clicking diagnostic content is inert: no navigation, no command intent.
    const before = page.url();
    await hostile.click();
    await page.waitForTimeout(150);
    expect(page.url()).toBe(before);
    // Control bytes are escaped, never injected as line structure.
    await expect(entries(page, "stderr").filter({ hasText: "control" })).toHaveCount(1);
    // The env credential echoed by the agent to stderr is redacted.
    await expect(page.locator("#diagnostics")).not.toContainText(ENV_SENTINEL);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

// 45-08 (LOG-02/LOG-03, UI E1/E4 long-text): a hostile unbroken token must
// wrap inside its entry, never truncate and never push the page sideways.
test("an unbroken long diagnostic token wraps with no truncation or horizontal overflow", async ({ page }) => {
  const ctx = await diagServer();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.setViewportSize({ width: 900, height: 320 });
    await startChat(page, ctx);
    await waitReady(page);
    await openDrawer(page);
    const entry = entries(page, "stderr").filter({ hasText: "longtoken:" });
    await expect(entry).toHaveCount(1);
    // The drawer re-renders its entries as lines arrive; a computed style read
    // from a node that was just replaced comes back empty. Re-locate until the
    // live node reports its wrap rule.
    const measure = () => entry.evaluate((el) => ({
      textLength: el.textContent?.length ?? 0,
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      wrap: getComputedStyle(el).overflowWrap,
    }));
    await expect.poll(async () => (await measure()).wrap).not.toBe("");
    const metrics = await measure();
    // Full 600-char token present: no renderer-side truncation or ellipsis.
    expect(metrics.textLength).toBeGreaterThanOrEqual("longtoken:".length + 600);
    expect(metrics.wrap).toBe("anywhere");
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a crash is reported with its real context", async ({ page }) => {
  const ctx = await diagServer({ crash: true });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await startChat(page, ctx);
    const composer = page.locator("textarea[data-role='composer-input']");
    await composer.fill("crash please");
    await composer.press("Enter");
    // The drawer pulls once on open and has no live push, so open it only after
    // the crash was recorded: the timeline's crash row carries the same stderr.
    await expect(page.locator("#app [data-role='timeline']")).toContainText("fatal before reply", { timeout: 30_000 });
    await openDrawer(page);
    await expect(entries(page, "crash")).toHaveCount(1);
    await expect(entries(page, "crash")).toContainText("fatal before reply");
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a different project's diagnostics are never exposed", async ({ page, context }) => {
  const ctx = await diagServer();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.goto(ctx.server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await openProject(page, page.url(), ctx.project);
    await launchAgent(page, "broken");
    await page.locator("#app .consent .btn-primary").click();
    await openDrawer(page);
    await expect(entries(page, "launch")).toHaveCount(1);

    // Same session cookie, second tab, a different project: empty ring.
    const other = await realpath(await mkdtemp(join(tmpdir(), "acp-diag-other-")));
    const second = await context.newPage();
    second.on("pageerror", (error) => errors.push(error.message));
    await second.goto(new URL(ctx.server.url).origin);
    await expect(second.locator("#app")).toHaveAttribute("data-state", "authorized");
    await openProject(second, second.url(), other);
    await expect(second.locator("#project-message")).toHaveAttribute("data-result", "selected");
    await clickHeaderMenu(second, "Diagnostics");
    await expect(second.locator("#diagnostics")).toBeVisible();
    await expect(second.locator("#diagnostics [data-role='diagnostic-entry']")).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("the drawer is accessible: labelled region, Escape closes and restores focus", async ({ page }) => {
  const ctx = await diagServer();
  try {
    await startChat(page, ctx);
    await openDrawer(page);
    await expect(page.locator("#diagnostics")).toHaveAttribute("role", "region");
    await expect(page.locator("#diagnostics")).toHaveAttribute("aria-label", /diagnostic/i);
    await page.keyboard.press("Escape");
    await expect(page.locator("#diagnostics")).toBeHidden();
    await expect(page.locator("#shell-drawer")).toBeHidden();
    await expect(page.locator("#strip-diagnostics")).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("#header-more")).toBeFocused();
  } finally { await ctx.dispose(); }
});

test("the drawer is one bounded scroll region at a short viewport", async ({ page }) => {
  const ctx = await diagServer();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.setViewportSize({ width: 900, height: 320 });
    await startChat(page, ctx);
    await waitReady(page);
    await openDrawer(page);
    await page.locator("#diagnostics").scrollIntoViewIfNeeded();
    const metrics = await page.evaluate(() => {
      const drawer = document.querySelector<HTMLElement>("#diagnostics")!;
      const shellDrawer = document.querySelector<HTMLElement>("#shell-drawer")!;
      // Stage 6.5: the drawer head owns the one close control.
      const close = document.querySelector<HTMLElement>("#shell-drawer-close")!;
      const style = getComputedStyle(drawer);
      const box = drawer.getBoundingClientRect();
      const drawerBox = shellDrawer.getBoundingClientRect();
      const closeBox = close.getBoundingClientRect();
      return {
        overflowY: style.overflowY,
        maxHeight: style.maxHeight,
        clientHeight: drawer.clientHeight,
        scrollHeight: drawer.scrollHeight,
        box: { top: box.top, bottom: box.bottom, left: box.left, right: box.right, height: box.height },
        drawerBox: { top: drawerBox.top, bottom: drawerBox.bottom, left: drawerBox.left, right: drawerBox.right, height: drawerBox.height },
        closeBox: { top: closeBox.top, bottom: closeBox.bottom, left: closeBox.left, right: closeBox.right },
        viewport: { width: window.innerWidth, height: window.innerHeight },
        doc: { scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth },
      };
    });
    expect(metrics.overflowY).toBe("auto");
    // 47-06: the shell drawer is the bounded scroll surface; #diagnostics fills it.
    expect(metrics.drawerBox.height).toBeGreaterThan(0);
    expect(metrics.drawerBox.height).toBeLessThanOrEqual(320);
    expect(metrics.box.height).toBeLessThanOrEqual(metrics.drawerBox.height);
    expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);
    expect(metrics.box.height).toBeLessThanOrEqual(320);
    expect(metrics.closeBox.top).toBeGreaterThanOrEqual(metrics.drawerBox.top);
    expect(metrics.closeBox.bottom).toBeLessThanOrEqual(metrics.drawerBox.bottom);
    expect(metrics.closeBox.left).toBeGreaterThanOrEqual(metrics.drawerBox.left);
    expect(metrics.closeBox.right).toBeLessThanOrEqual(metrics.drawerBox.right);
    expect(metrics.closeBox.top).toBeGreaterThanOrEqual(0);
    expect(metrics.closeBox.bottom).toBeLessThanOrEqual(metrics.viewport.height);
    expect(metrics.closeBox.left).toBeGreaterThanOrEqual(0);
    expect(metrics.closeBox.right).toBeLessThanOrEqual(metrics.viewport.width);
    expect(metrics.doc.scrollWidth).toBeLessThanOrEqual(metrics.doc.clientWidth);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

// Stage 6.5 (proposal bug P§13 #3): one visible close per drawer. D4 keeps the
// shell drawer head's control and removes the duplicate in the panel body.
test("the diagnostics drawer exposes exactly one visible close control", async ({ page }) => {
  const ctx = await diagServer();
  try {
    await startChat(page, ctx);
    await openDrawer(page);
    await expect(page.locator("#shell-drawer-close")).toBeVisible();
    await expect(page.locator("#diagnostics [data-role='diagnostics-close']")).toHaveCount(0);
    const closeControls = await page.evaluate(() => {
      const drawer = document.querySelector("#shell-drawer") as HTMLElement;
      return Array.from(drawer.querySelectorAll<HTMLElement>("button"))
        .filter(button => {
          const label = (button.getAttribute("aria-label") ?? button.textContent ?? "").trim();
          return /^close\b/i.test(label) && button.getClientRects().length > 0;
        })
        .map(button => button.id);
    });
    expect(closeControls).toEqual(["shell-drawer-close"]);
    // The source chip shows the tail of the id (the part that differs between chats).
    const sources = await page.locator("#diagnostics [data-role='diagnostic-source']")
      .evaluateAll(chips => chips.map(chip => ({ text: chip.textContent ?? "", full: chip.getAttribute("title") ?? "" })));
    expect(sources.length).toBeGreaterThan(0);
    for (const source of sources) expect(source.full.endsWith(source.text)).toBe(true);
  } finally { await ctx.dispose(); }
});

test("traffic and report PATH lists keep independent scroll bounds inside the bounded drawer", async ({ page }) => {
  const ctx = await diagServer();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.setViewportSize({ width: 900, height: 320 });
    await startChat(page, ctx);
    await waitReady(page);
    await openDrawer(page);
    await page.locator("[data-role='report-read']").click();
    await expect(page.locator("[data-role='report-body'] [data-role='report-path-list']")).toHaveCount(1);
    await page.locator("#diagnostics").scrollIntoViewIfNeeded();
    const metrics = await page.evaluate(() => {
      const read = (selector: string) => {
        const el = document.querySelector<HTMLElement>(selector)!;
        const style = getComputedStyle(el);
        return { maxHeight: style.maxHeight, overflowY: style.overflowY };
      };
      const drawer = document.querySelector<HTMLElement>("#diagnostics")!;
      return {
        path: read("[data-role='report-path-list']"),
        traffic: read("[data-role='traffic-list']"),
        drawerOverflowY: getComputedStyle(drawer).overflowY,
        drawerScrolls: drawer.scrollHeight > drawer.clientHeight,
        wraps: Array.from(document.querySelectorAll<HTMLElement>("[data-role='diagnostic-entry']"))
          .map((el) => getComputedStyle(el).overflowWrap),
        doc: { scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth },
      };
    });
    expect(metrics.path).toEqual({ maxHeight: "200px", overflowY: "auto" });
    expect(metrics.traffic).toEqual({ maxHeight: "320px", overflowY: "auto" });
    expect(metrics.drawerOverflowY).toBe("auto");
    expect(metrics.drawerScrolls).toBe(true);
    expect(metrics.wraps.length).toBeGreaterThan(0);
    expect(metrics.wraps.every((wrapped) => wrapped === "anywhere")).toBe(true);
    expect(metrics.doc.scrollWidth).toBeLessThanOrEqual(metrics.doc.clientWidth);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("consent-gated discovery setup and handshake failures are attributed (PAR-094)", async ({ page }) => {
  const ctx = await discoveryServer();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.goto(ctx.server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await openProject(page, page.url(), ctx.project);
    await expect(page.locator("#project-message")).toHaveAttribute("data-result", "selected");

    // A REAL consent-gated operation dies before initialize: the handshake
    // failure is attributed to the project runtime's operation.
    const handshake = await probeAction(ctx, "discovery-handshake", true);
    expect(handshake.ok).toBe(true);
    expect(handshake.status).toBe("error");
    const handshakeOperation = handshake.operationId as string;
    await openDrawer(page);
    const handshakeEntry = page.locator("#diagnostics [data-role='diagnostic-entry'][data-kind='discovery-handshake']")
      .filter({ hasText: handshakeOperation });
    await expect(handshakeEntry).toHaveCount(1);
    await expect(handshakeEntry).toHaveAttribute("data-attribution", "discovery");
    await expect(handshakeEntry.locator("[data-role='diagnostic-attribution']"))
      .toContainText(`Discovery discovery-handshake (operation ${handshakeOperation})`);
    await expect(handshakeEntry.locator("[data-role='diagnostic-line']")).toContainText("discovery handshake: initialize-failed");
    // The failed handshake's listing error is its own Errors row, never dropped.
    const failureListing = page.locator("#diagnostics [data-role='diagnostic-entry'][data-kind='discovery-listing']")
      .filter({ hasText: handshakeOperation });
    await expect(failureListing).toHaveCount(1);
    await expect(failureListing).toHaveAttribute("data-filter", "errors");
    await expect(failureListing.locator("[data-role='diagnostic-line']")).toContainText("discovery listing: error");
    const listingChip = failureListing.locator("[data-role='diagnostic-level']");
    await expect(listingChip).toHaveText("Discovery");
    await expect(listingChip).toHaveAttribute("data-tone", "bad");

    // Consent refusal is a setup failure that still carries the pre-gate id.
    const setup = await probeAction(ctx, "discovery-setup", false);
    expect(setup.ok).toBe(true);
    expect(setup.status).toBe("consent-required");
    const setupOperation = setup.operationId as string;
    await reread(page);
    const setupEntry = page.locator("#diagnostics [data-role='diagnostic-entry'][data-kind='discovery-setup']")
      .filter({ hasText: setupOperation });
    await expect(setupEntry).toHaveCount(1);
    await expect(setupEntry).toHaveAttribute("data-attribution", "discovery");
    await expect(setupEntry.locator("[data-role='diagnostic-line']")).toHaveText("discovery setup: consent-required");
    await expect(setupEntry.locator("[data-role='diagnostic-attribution']"))
      .toContainText("(operation " + setupOperation + ")");

    // A hostile agent name cannot forge a second record: it is one sanitized
    // `unknown-agent` setup entry, never a split line.
    const before = await page.locator("#diagnostics [data-role='diagnostic-entry']").count();
    const hostile = await probeAction(ctx, "discovery\nforged", false);
    expect(hostile.ok).toBe(true);
    expect(hostile.status).toBe("unknown-agent");
    const hostileOperation = hostile.operationId as string;
    await reread(page);
    await expect(page.locator("#diagnostics [data-role='diagnostic-entry']")).toHaveCount(before + 1);
    const hostileEntry = page.locator("#diagnostics [data-role='diagnostic-entry'][data-kind='discovery-setup']")
      .filter({ hasText: hostileOperation });
    await expect(hostileEntry).toHaveCount(1);
    await expect(hostileEntry.locator("[data-role='diagnostic-attribution']")).toContainText("discovery\\nforged");
    await expect(hostileEntry.locator("[data-role='diagnostic-line']")).toHaveText("discovery setup: unknown-agent");

    // A successful consent-gated discovery of the same working agent is
    // Lifecycle (never Errors): setup started, handshake initialized, listing complete.
    const success = await probeAction(ctx, "discovery-setup", true);
    expect(success.ok).toBe(true);
    expect(success.status).toBe("ok");
    const successOperation = success.operationId as string;
    await reread(page);
    const successSetup = page.locator("#diagnostics [data-role='diagnostic-entry'][data-kind='discovery-setup']")
      .filter({ hasText: successOperation });
    const successHandshake = page.locator("#diagnostics [data-role='diagnostic-entry'][data-kind='discovery-handshake']")
      .filter({ hasText: successOperation });
    const successListing = page.locator("#diagnostics [data-role='diagnostic-entry'][data-kind='discovery-listing']")
      .filter({ hasText: successOperation });
    await expect(successSetup).toHaveCount(1);
    await expect(successHandshake).toHaveCount(1);
    await expect(successListing).toHaveCount(1);
    await expect(successSetup).toHaveAttribute("data-filter", "lifecycle");
    await expect(successHandshake).toHaveAttribute("data-filter", "lifecycle");
    await expect(successListing).toHaveAttribute("data-filter", "lifecycle");
    await expect(successSetup.locator("[data-role='diagnostic-level']")).toHaveText("Discovery");
    await expect(successHandshake.locator("[data-role='diagnostic-level']")).toHaveText("Discovery");
    await expect(successListing.locator("[data-role='diagnostic-level']")).toHaveText("Discovery");
    await expect(successSetup.locator("[data-role='diagnostic-level'][data-tone]")).toHaveCount(0);
    await expect(successHandshake.locator("[data-role='diagnostic-level'][data-tone]")).toHaveCount(0);
    await expect(successListing.locator("[data-role='diagnostic-level'][data-tone]")).toHaveCount(0);

    // A closed registry records a cancelled setup row: Lifecycle, neutral tone.
    const cancelled = await probeAction(ctx, "discovery-setup", false, { closeDiscovery: true });
    expect(cancelled.ok).toBe(true);
    expect(cancelled.status).toBe("cancelled");
    const cancelledOperation = cancelled.operationId as string;
    await reread(page);
    const cancelledEntry = page.locator("#diagnostics [data-role='diagnostic-entry'][data-kind='discovery-setup']")
      .filter({ hasText: cancelledOperation });
    await expect(cancelledEntry).toHaveCount(1);
    await expect(cancelledEntry.locator("[data-role='diagnostic-line']")).toHaveText("discovery setup: cancelled");
    await expect(cancelledEntry).toHaveAttribute("data-filter", "lifecycle");
    await expect(cancelledEntry.locator("[data-role='diagnostic-level']")).toHaveText("Discovery");
    await expect(cancelledEntry.locator("[data-role='diagnostic-level'][data-tone]")).toHaveCount(0);

    // Failure rows are Errors with bad tone.
    await expect(handshakeEntry).toHaveAttribute("data-filter", "errors");
    await expect(hostileEntry).toHaveAttribute("data-filter", "errors");
    const failureChip = handshakeEntry.locator("[data-role='diagnostic-level']");
    await expect(failureChip).toHaveText("Discovery");
    await expect(failureChip).toHaveAttribute("data-tone", "bad");
    await expect(hostileEntry.locator("[data-role='diagnostic-level']")).toHaveAttribute("data-tone", "bad");
    // consent-required setup stays Lifecycle with neutral tone.
    await expect(setupEntry).toHaveAttribute("data-filter", "lifecycle");
    await expect(setupEntry.locator("[data-role='diagnostic-level']")).toHaveText("Discovery");
    await expect(setupEntry.locator("[data-role='diagnostic-level'][data-tone]")).toHaveCount(0);

    // The Errors filter shows failed handshakes, their failed listings and
    // unknown-agent setups only; consent-required and successful discovery rows stay hidden.
    await page.locator("[data-role='diagnostics-filter'][data-filter='errors']").click();
    await expect(handshakeEntry).toBeVisible();
    await expect(failureListing).toBeVisible();
    await expect(hostileEntry).toBeVisible();
    await expect(setupEntry).toBeHidden();
    await expect(cancelledEntry).toBeHidden();
    await expect(successSetup).toBeHidden();
    await expect(successHandshake).toBeHidden();
    await expect(successListing).toBeHidden();

    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});
