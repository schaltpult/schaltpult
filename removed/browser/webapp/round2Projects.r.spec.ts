// Extracted from ./round2Projects.spec.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// R2-7 (F6/F7/F8, D2): project flows and the consent card. A successful add
// lands on the launcher; a pinned tab is honest about new-tab-only switching;
// the consent card is a centred, refreshed surface with no composer under it.
import { expect, type Page } from "@playwright/test";
import { mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openChat } from "./support/openChat";
import { startServerWith, test } from "./support/serverHarness";

const SMOKE_AGENT = join(process.cwd(), "test/support/installedSmokeAgent.ts");

async function projectServer() {
  const configDir = await mkdtemp(join(tmpdir(), "acp-r2-projects-"));
  const configPath = join(configDir, "agents.json");
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-r2-projects-project-")));
  await writeFile(configPath, JSON.stringify({
    smoke: { command: process.execPath, args: [SMOKE_AGENT], displayName: "Smoke Agent" },
  }));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  return { server, project, configPath, dispose: () => server.dispose() };
}

type Ctx = Awaited<ReturnType<typeof projectServer>>;

async function resolvedVar(page: Page, name: string): Promise<string> {
  return page.evaluate(token => {
    const probe = document.createElement("div");
    probe.style.backgroundColor = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
    document.body.append(probe);
    const value = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return value;
  }, name);
}

test("in a conversation the drawer leads with the rule, offers new tabs and collapses the add form", async ({ page }) => {
  const ctx: Ctx = await projectServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await page.locator("#projects-toggle").click();

    // One sentence, above the saved rows.
    const lock = page.locator("#project-form-lock");
    await expect(lock).toBeVisible();
    await expect(lock).toHaveText("This tab is in a conversation. Open another project in a new tab.");
    const rows = page.locator("#recents li[data-project-id]");
    await expect(rows).toHaveCount(1);
    const lockBox = (await lock.boundingBox())!;
    const listBox = (await rows.first().boundingBox())!;
    expect(lockBox.y).toBeLessThan(listBox.y);

    // New tab is the row's only project action and looks primary.
    await expect(rows.first().locator(".open-in-new-tab")).toHaveAttribute("data-variant", "primary");
    await expect(rows.first().locator(".open-recent")).toHaveCount(0);
    await expect(rows.first()).toHaveAttribute("data-current", "true");
    await expect(rows.first().locator(".recents-current")).toHaveText("Current");

    // The add form starts collapsed behind its disclosure.
    const form = page.locator("#project-form");
    const toggle = page.locator("#project-form-toggle");
    await expect(form).toBeHidden();
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveText("Add a project");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(form).toBeVisible();
    await expect(page.locator("#project-form-heading")).toBeHidden();

    // A disabled Open never keeps the accent fill.
    const open = page.locator("#select-project");
    await expect(open).toBeDisabled();
    await expect(open).toHaveCSS("cursor", "not-allowed");
    await expect(open).toHaveCSS("background-color", await resolvedVar(page, "--acp-surface-2"));
    expect(await open.evaluate(el => getComputedStyle(el).backgroundColor))
      .not.toBe(await rows.first().locator(".open-in-new-tab").evaluate(el => getComputedStyle(el).backgroundColor));

    // A later overview snapshot must not collapse the form the user opened.
    const other = await page.context().newPage();
    await openChat(other, ctx.server.url, ctx.project);
    await expect(page.locator("#running-region .card")).toHaveCount(2);
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(form).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});
