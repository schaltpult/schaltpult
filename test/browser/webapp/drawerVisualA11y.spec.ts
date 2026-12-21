// 45-09 (G-45-2): the drawer applies the UI-SPEC 14/12/15 type scale, renders
// the diagnostic attribution as its own description-foreground label above a
// monospace event line, keeps monospace only on the four line tiers, renders
// report prose as body copy, and never strands keyboard focus on BODY after a
// confirmed Clear lines. Measured against the real server, real WebSocket and
// real Chromium.
import { expect } from "@playwright/test";
import { openChat as openChatShared, openProject } from "./support/openChat";
import { mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServerWith, test } from "./support/serverHarness";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";
import { clickHeaderMenu } from "./support/headerMenu";


async function smokeServer() {
  const configDir = await mkdtemp(join(tmpdir(), "acp-drawer-a11y-web-"));
  const configPath = join(configDir, "agents.json");
  const markerPath = join(configDir, "smoke-marker.log");
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-drawer-a11y-project-")));
  await writeFile(configPath, JSON.stringify({
    smoke: {
      command: process.execPath,
      args: [SMOKE_AGENT],
      displayName: "Smoke Agent",
      env: { SMOKE_MARKER: markerPath },
    },
  }));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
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

const toggle = (page: import("@playwright/test").Page) => page.locator("[data-role='traffic-toggle']");
const status = (page: import("@playwright/test").Page) => page.locator("[data-role='traffic-status']");

// R2-1 (F19): only discovery entries carry an attribution label, so the label
// styling is measured on a real consent-refused discovery diagnostic (the same
// probe server diagnostics.spec.ts PAR-094 drives).
async function discoveryDiagnosticServer() {
  const configDir = await mkdtemp(join(tmpdir(), "acp-drawer-a11y-discovery-"));
  const configPath = join(configDir, "agents.json");
  const probeDir = await mkdtemp(join(tmpdir(), "acp-drawer-a11y-probe-"));
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-drawer-a11y-disco-project-")));
  await writeFile(configPath, JSON.stringify({
    "discovery-setup": {
      command: process.execPath,
      args: [join(process.cwd(), "test/support/discoveryFailureAgent.ts")],
      displayName: "Discovery Setup",
      env: { DISCOVERY_MODE: "session-list", DISCOVERY_MARKER: join(configDir, "setup.log") },
    },
  }));
  const server = await startServerWith({
    script: join(process.cwd(), "test/browser/webapp/support/discoveryProbeServer.ts"),
    scriptArgs: ["--port", "0"],
    env: { SCHALTPULT_CONFIG: configPath, ACP_PROBE_DIR: probeDir },
  });
  /** Refuse consent for one discovery: a setup diagnostic with an operation id. */
  const refuseDiscovery = async (): Promise<void> => {
    const staged = join(probeDir, "action.tmp");
    const result = join(probeDir, "result.json");
    await writeFile(staged, JSON.stringify({ dir: project, agentName: "discovery-setup", seedConsent: false }));
    await rename(staged, join(probeDir, "action.json"));
    await expect(async () => {
      JSON.parse(await readFile(result, "utf8"));
    }).toPass({ timeout: 20_000 });
  };
  return {
    server,
    project,
    refuseDiscovery,
    dispose: async () => {
      await server.dispose();
      await rm(configDir, { recursive: true, force: true });
      await rm(probeDir, { recursive: true, force: true });
      await rm(project, { recursive: true, force: true });
    },
  };
}

const RATIO_TOLERANCE = 0.02;

test("the drawer applies the declared 14/15 body and heading scale", async ({ page }) => {
  const ctx = await smokeServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx);
    await openDrawer(page);
    await expect(page.locator("[data-role='traffic-status'][data-result='off']")).toHaveCount(1);

    const measured = await page.evaluate(() => {
      const ratio = (style: CSSStyleDeclaration): number => parseFloat(style.lineHeight) / parseFloat(style.fontSize);
      const read = (selector: string) => {
        const element = document.querySelector(selector);
        if (element === null) throw new Error(`missing ${selector}`);
        const style = getComputedStyle(element);
        return { fontSize: parseFloat(style.fontSize), ratio: ratio(style) };
      };
      const heading = document.querySelector("#diagnostics section > h2");
      if (heading === null) throw new Error("missing drawer section heading");
      const headingStyle = getComputedStyle(heading);
      return {
        drawer: read("#diagnostics"),
        warning: read("[data-role='traffic-warning']"),
        status: read("[data-role='traffic-status']"),
        heading: {
          fontSize: parseFloat(headingStyle.fontSize),
          weight: headingStyle.fontWeight,
          ratio: ratio(headingStyle),
        },
      };
    });

    expect(measured.drawer.fontSize).toBe(14);
    expect(Math.abs(measured.drawer.ratio - 1.5)).toBeLessThanOrEqual(RATIO_TOLERANCE);
    expect(measured.warning.fontSize).toBe(14);
    expect(Math.abs(measured.warning.ratio - 1.5)).toBeLessThanOrEqual(RATIO_TOLERANCE);
    expect(measured.status.fontSize).toBe(14);
    expect(Math.abs(measured.status.ratio - 1.5)).toBeLessThanOrEqual(RATIO_TOLERANCE);
    expect(measured.heading.fontSize).toBe(15);
    expect(measured.heading.weight).toBe("600");
    expect(Math.abs(measured.heading.ratio - 1.3)).toBeLessThanOrEqual(RATIO_TOLERANCE);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a diagnostic entry renders a separated description-tier label above its monospace line", async ({ page }) => {
  const ctx = await discoveryDiagnosticServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(ctx.server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await openProject(page, page.url(), ctx.project);
    await expect(page.locator("#project-message")).toHaveAttribute("data-result", "selected");
    await ctx.refuseDiscovery();
    await openDrawer(page);
    await expect(page.locator("#diagnostics [data-role='diagnostic-entry'][data-attribution='discovery']").first()).toBeVisible();

    const measured = await page.evaluate(() => {
      const drawer = document.querySelector("#diagnostics");
      if (drawer === null) throw new Error("missing drawer");
      const item = drawer.querySelector("[data-role='diagnostic-entry'][data-attribution='discovery']");
      if (item === null) throw new Error("missing diagnostic entry");
      const attribution = item.querySelector("[data-role='diagnostic-attribution']");
      const line = item.querySelector("[data-role='diagnostic-line']");
      if (attribution === null || line === null) throw new Error("missing attribution or line");
      // Resolve the description token against the live cascade rather than
      // hardcoding a theme value the browser may serialize differently.
      const probe = document.createElement("span");
      probe.style.color = "var(--vscode-descriptionForeground)";
      drawer.append(probe);
      const descriptionColor = getComputedStyle(probe).color;
      probe.remove();
      const ratio = (style: CSSStyleDeclaration): number => parseFloat(style.lineHeight) / parseFloat(style.fontSize);
      const attributionStyle = getComputedStyle(attribution);
      const lineStyle = getComputedStyle(line);
      const attributionRect = attribution.getBoundingClientRect();
      const lineRect = line.getBoundingClientRect();
      return {
        display: attributionStyle.display,
        attribution: {
          fontSize: parseFloat(attributionStyle.fontSize),
          ratio: ratio(attributionStyle),
          family: attributionStyle.fontFamily,
          color: attributionStyle.color,
        },
        line: {
          fontSize: parseFloat(lineStyle.fontSize),
          ratio: ratio(lineStyle),
          family: lineStyle.fontFamily,
          color: lineStyle.color,
        },
        descriptionColor,
        gap: lineRect.top - attributionRect.bottom,
        leftDelta: lineRect.left - attributionRect.left,
      };
    });

    expect(measured.display).toBe("block");
    expect(measured.attribution.fontSize).toBe(12);
    expect(Math.abs(measured.attribution.ratio - 1.4)).toBeLessThanOrEqual(RATIO_TOLERANCE);
    expect(measured.attribution.family).not.toContain("monospace");
    expect(measured.attribution.color).toBe(measured.descriptionColor);
    expect(measured.attribution.color).not.toBe(measured.line.color);

    expect(measured.line.fontSize).toBe(12);
    expect(Math.abs(measured.line.ratio - 1.5)).toBeLessThanOrEqual(RATIO_TOLERANCE);
    expect(measured.line.family).toContain("monospace");

    expect(measured.gap).toBeGreaterThanOrEqual(4 - 0.5);
    expect(measured.leftDelta).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("monospace stays on the four line tiers while report prose reads as body copy", async ({ page }) => {
  const ctx = await smokeServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx);
    await openDrawer(page);
    await toggle(page).click();
    await expect(status(page)).toHaveAttribute("data-result", "on");
    await send(page, "typography tiers");
    await expect(page.locator("#app .row.md", { hasText: "Smoke stream 2." })).toHaveCount(1);
    // Capture is read from host facts on drawer open; re-open to serve lines.
    await reread(page);
    const trafficEntries = page.locator("#diagnostics [data-role='traffic-entry']");
    await expect(trafficEntries.first()).toBeVisible();
    expect(await trafficEntries.count()).toBeGreaterThan(0);

    await page.locator("[data-role='report-read']").click();
    await expect(page.locator("[data-role='report-platform']")).toBeVisible();
    await expect(page.locator("[data-role='report-shapes-heading']")).toBeVisible();
    expect(await page.locator("[data-role='report-launch-shape']").count()).toBeGreaterThan(0);

    const measured = await page.evaluate(() => {
      const ratio = (style: CSSStyleDeclaration): number => parseFloat(style.lineHeight) / parseFloat(style.fontSize);
      const read = (element: Element) => {
        const style = getComputedStyle(element);
        return { fontSize: parseFloat(style.fontSize), ratio: ratio(style), family: style.fontFamily };
      };
      const all = (selector: string) => Array.from(document.querySelectorAll(selector)).map(read);
      const drawer = document.querySelector("#diagnostics");
      if (drawer === null) throw new Error("missing drawer");
      const pathEntries = all("[data-role='report-path-entry']");
      const pathHeading = drawer.querySelector("[data-role='report-path-heading']");
      return {
        traffic: all("[data-role='traffic-entry']"),
        pathEntries,
        pathHeadingText: pathHeading === null ? "" : pathHeading.textContent ?? "",
        platform: all("[data-role='report-platform']"),
        intro: all("[data-role='report-intro']"),
        launchShapes: all("[data-role='report-launch-shape']"),
        layers: all("[data-role='report-layer']"),
      };
    });

    const expectLineTier = (tiers: typeof measured.traffic, label: string): void => {
      for (const tier of tiers) {
        expect(tier.fontSize, label).toBe(12);
        expect(Math.abs(tier.ratio - 1.5), label).toBeLessThanOrEqual(RATIO_TOLERANCE);
        expect(tier.family, label).toContain("monospace");
      }
    };
    const expectBodyTier = (tiers: typeof measured.platform, label: string): void => {
      for (const tier of tiers) {
        expect(tier.fontSize, label).toBe(14);
        expect(Math.abs(tier.ratio - 1.5), label).toBeLessThanOrEqual(RATIO_TOLERANCE);
        expect(tier.family, label).not.toContain("monospace");
      }
    };

    expectLineTier(measured.traffic, "traffic entry");
    expectLineTier(measured.launchShapes, "launch shape");
    // PATH directories are environment-dependent: an empty list is asserted
    // through its own (0) heading rather than treated as a failure.
    if (measured.pathEntries.length === 0) {
      expect(measured.pathHeadingText).toBe("PATH directories (0):");
    } else {
      expectLineTier(measured.pathEntries, `PATH entry (observed ${measured.pathEntries.length})`);
    }
    expectBodyTier(measured.platform, "report platform");
    expectBodyTier(measured.intro, "report intro");
    expectBodyTier(measured.layers, "report layer");
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("confirming Clear lines leaves focus on the traffic toggle and preserves capture state", async ({ page }) => {
  const ctx = await smokeServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx);
    await openDrawer(page);
    await toggle(page).click();
    await expect(toggle(page)).toHaveAttribute("aria-pressed", "true");
    await send(page, "clear focus");
    await expect(page.locator("#app .row.md", { hasText: "Smoke stream 2." })).toHaveCount(1);
    await reread(page);
    await expect(page.locator("#diagnostics [data-role='traffic-entry']").first()).toBeVisible();

    await toggle(page).click();
    await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
    await expect(status(page)).toHaveAttribute("data-result", "off-retained");
    const preClearState = await toggle(page).getAttribute("aria-pressed");
    expect(preClearState).toBe("false");

    await page.locator("[data-role='traffic-clear']").click();
    await expect(page.locator("[data-role='traffic-confirm']")).toBeVisible();
    await page.locator("[data-role='traffic-clear-confirm']").click();

    await expect(page.locator("#diagnostics [data-role='traffic-entry']")).toHaveCount(0);
    await expect(toggle(page)).toHaveAttribute("aria-pressed", preClearState!);
    const focused = await page.evaluate(() => {
      const active = document.activeElement;
      return {
        isToggle: active !== null && (active as HTMLElement).dataset.role === "traffic-toggle",
        isBody: active === document.body,
      };
    });
    expect(focused.isToggle).toBe(true);
    expect(focused.isBody).toBe(false);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});
