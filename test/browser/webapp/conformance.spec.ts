// 40-16-01 (G-BROWSER/G-CLOSEOUT): real-Chromium conformance over the
// DELIVERED workflow, not a synthetic renderer injection. Covers the literal
// escaped argv disclosure, CSP + keyboard focus, and the phase-sized
// image-bearing workload re-mounted through the real server snapshot path at
// a load-tolerant p95 ceiling (IMAGE_SWITCH_P95_MS) in ordinary and
// forced-high-contrast modes.
// Linux/Chromium here is not native editor or Windows evidence.

import { expect } from "@playwright/test";
import { mkdtemp, writeFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServerWith, test } from "./support/serverHarness";
import { launchAgent, openProject } from "./support/openChat";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";
import { clickHeaderMenu } from "./support/headerMenu";

const IMAGE_ITEMS = 500;
const REMOUNT_RUNS = 20;
// Load-tolerant ceiling: under the 4-worker webapp suite the remount p95
// measured up to 1,047 ms on unchanged code. The strict 500 ms image-heavy
// budget is enforced by test/browser/soakBudgets.spec.ts, which runs alone.
const IMAGE_SWITCH_P95_MS = 2000;

async function smokeServer(args: string[] = [], env: Record<string, string> = {}) {
  const configDir = await mkdtemp(join(tmpdir(), "acp-conf-"));
  const configPath = join(configDir, "agents.json");
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-conf-project-")));
  await writeFile(configPath, JSON.stringify({
    smoke: {
      command: process.execPath,
      args: [SMOKE_AGENT, ...args],
      displayName: "Smoke Agent",
      env,
    },
  }));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  return { server, project, dispose: () => server.dispose() };
}

async function openChat(page: import("@playwright/test").Page, ctx: { server: { url: string }; project: string }): Promise<void> {
  await openProject(page, ctx.server.url, ctx.project);
  await launchAgent(page, "smoke");
  await expect(page.locator("#app .consent")).toHaveCount(1);
}

const composer = (page: import("@playwright/test").Page) => page.locator("textarea[data-role='composer-input']");

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(0.95 * sorted.length))]!;
}

test("the delivered workflow discloses exact escaped argv under CSP with keyboard focus", async ({ page }) => {
  const args = ["--flag", "value with spaces", 'quote"and\'apostrophe', "unicode-雪"];
  const ctx = await smokeServer(args);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const responses: import("@playwright/test").Response[] = [];
  page.on("response", response => { if (response.request().isNavigationRequest()) responses.push(response); });
  try {
    await openChat(page, ctx);
    const consent = page.locator("#app .consent");
    await expect(consent).toHaveCount(1);
    // Literal argv, never shell-parsed or re-joined. The renderer prefixes a
    // 1-based position to each line; values stay byte-exact.
    await consent.locator("details.consent-argv summary").click();
    const disclosed = [SMOKE_AGENT, ...args].map((value, index) => `${index + 1}.${value}`);
    await expect(consent.locator("pre.consent-argv-list .argv-line")).toHaveText(disclosed);
    // CSP is served on the real document and no script/content violation fired.
    const document = responses[responses.length - 1];
    expect(document, "document response must be observed").toBeDefined();
    const csp = document!.headers()["content-security-policy"] ?? "";
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("img-src");
    // The key hint belongs to the real composer, never to the consent card.
    const hint = page.locator("#app .composer-key-hint");
    await expect(hint).toHaveCount(1);
    await expect(hint).toBeHidden();
    // Keyboard: opening diagnostics and pressing Escape restores focus.
    await clickHeaderMenu(page, "Diagnostics");
    await expect(page.locator("#diagnostics")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("#diagnostics")).toBeHidden();
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("header-more");
    // Accepting consent mounts the real composer with its hint visible again.
    await page.locator("#app .consent .btn-primary").click();
    await expect(composer(page)).toBeVisible();
    await expect(hint).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

// Stage 2.1 (UI refresh): UA form controls do not inherit type, so an unstyled
// <button> renders in the platform UI font while every other row uses the body
// face. The reset fixes the whole shell; this audit walks the real surfaces and
// reports any visible button that still computes a different family.
async function fontDrift(page: import("@playwright/test").Page) {
  return page.evaluate(() => {
    const bodyFamily = getComputedStyle(document.body).fontFamily;
    const offenders: Array<{ id: string; text: string; family: string }> = [];
    let checked = 0;
    for (const button of document.querySelectorAll("#app button")) {
      // .stderr rows are a shared monospace tier (PANEL_STYLES); the reset must
      // not flatten the wire text they carry.
      if (button.closest(".stderr") !== null) continue;
      const style = getComputedStyle(button);
      if (style.display === "none" || style.visibility === "hidden" || button.getClientRects().length === 0) continue;
      checked += 1;
      if (style.fontFamily !== bodyFamily) {
        offenders.push({ id: button.id, text: (button.textContent ?? "").trim().slice(0, 40), family: style.fontFamily });
      }
    }
    return { bodyFamily, checked, offenders };
  });
}

test("every visible shell button uses the body font, not the platform UI font", async ({ page }) => {
  const ctx = await smokeServer();
  try {
    const audit = async (surface: string): Promise<void> => {
      const result = await fontDrift(page);
      expect(result.offenders, `${surface} buttons with a foreign font-family`).toEqual([]);
      expect(result.checked, `${surface} must expose buttons to audit`).toBeGreaterThan(3);
    };
    await openChat(page, ctx);
    // R2-7 (F8): the refreshed consent card owns the surface and hides the
    // composer until it is answered.
    await page.locator("#app .consent .btn-primary").click();
    await expect(composer(page)).toBeVisible();
    await audit("live chat");

    // Agent management is its own drawer, separate from the Projects drawer.
    await clickHeaderMenu(page, "Agent management");
    await expect(page.locator("#configuration-panel")).toBeVisible();
    await audit("agent management drawer");

    // Diagnostics: the traffic and report controls.
    await clickHeaderMenu(page, "Diagnostics");
    await expect(page.locator("#diagnostics")).toBeVisible();
    await audit("diagnostics drawer");
    await page.keyboard.press("Escape");

    // Launcher cards and their actions.
    await page.locator("#new-conversation").click();
    await expect(page.locator("#launcher-start")).toBeVisible();
    await audit("launcher");

    // Files.
    await page.locator("#files-toggle").click();
    await expect(page.locator("#files-region")).toBeVisible();
    await audit("files");

    // The primitives are unused until stage 3. Mount one here so a malformed
    // component block (which would silently drop the rest of the rule) fails
    // this gate instead of the next stage.
    const primitive = await page.evaluate(() => {
      const probe = document.createElement("button");
      probe.className = "acp-btn";
      probe.type = "button";
      probe.textContent = "probe";
      document.querySelector("#app")!.append(probe);
      const style = getComputedStyle(probe);
      const result = { radius: style.borderRadius, minHeight: style.minHeight, font: style.fontSize, weight: style.fontWeight };
      probe.remove();
      return result;
    });
    expect(primitive).toEqual({ radius: "6px", minHeight: "32px", font: "12.5px", weight: "500" });
  } finally { await ctx.dispose(); }
});

test("phase-sized image workload re-mounts within the load-tolerant p95 ceiling in both contrast modes", async ({ page }) => {
  test.setTimeout(300_000);
  const ctx = await smokeServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx);
    await page.locator("#app .consent .btn-primary").click();
    await expect(page.locator("#app [data-role='timeline']")).toHaveCount(1);
    await expect(page.locator("#stop-chat")).toBeVisible();
    await composer(page).fill("bulk: 500");
    await composer(page).press("Enter");
    await expect(page.locator("#app .row.image img.image-frame")).toHaveCount(IMAGE_ITEMS, { timeout: 60_000 });

    const measure = async (label: string): Promise<void> => {
      // one warm re-mount outside the sample set
      let t0 = Date.now();
      await page.reload();
      await expect(page.locator("#app .row.image img.image-frame")).toHaveCount(IMAGE_ITEMS, { timeout: 60_000 });
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      console.log(`[conformance] ${label} warm remount ${Date.now() - t0}ms`);
      const samples: number[] = [];
      for (let i = 0; i < REMOUNT_RUNS; i++) {
        t0 = Date.now();
        await page.reload();
        await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
        await expect(page.locator("#app [data-role='timeline']")).toHaveCount(1);
        await expect(page.locator("#stop-chat")).toBeVisible();
        await expect(page.locator("#app .row.image img.image-frame")).toHaveCount(IMAGE_ITEMS, { timeout: 60_000 });
        await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        samples.push(Date.now() - t0);
      }
      const value = p95(samples);
      console.log(`[conformance] ${label} remount p95=${value}ms samples=${samples.join(",")}`);
      expect(value, `${label}: image-heavy remount p95 ≤ ${IMAGE_SWITCH_P95_MS} ms`).toBeLessThanOrEqual(IMAGE_SWITCH_P95_MS);
    };

    await measure("ordinary");
    await page.emulateMedia({ forcedColors: "active" });
    await measure("forced-high-contrast");
    // The snapshot is the single live projection: no duplicated rows.
    expect(await page.locator("#app .row.image img.image-frame").count()).toBe(IMAGE_ITEMS);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});
