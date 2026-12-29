// Round 3 item 14: the Projects drawer's add-project field starts empty with
// the shared path placeholder and completion, and the row's "Open in new tab"
// is a labelled external-link icon revealed on hover/focus.
import { expect } from "@playwright/test";
import { realpath, rm } from "node:fs/promises";
import { openProject } from "./support/openChat";
import { test, startServerWith, tempDir } from "./support/serverHarness";
import { SHORT } from "./support/timeouts";

// File-level Playwright timeout budget; per-test outliers keep a named override.
test.describe.configure({ timeout: SHORT });

test("Projects drawer opens the add field empty with path completion and a labelled hover new-tab icon", async ({ page }) => {
  const server = await startServerWith();
  const dir = await realpath(await tempDir("acp-drawer-project-"));
  try {
    await page.goto(server.url);
    await openProject(page, server.url, dir);
    await page.locator("#projects-toggle").click();
    await expect(page.locator("#shell-drawer")).toBeVisible();
    const row = page.locator("#recents li[data-project-id]").first();
    await expect(row).toHaveCount(1);

    const input = page.locator("#directory");
    await expect(input).toHaveValue("");
    await expect(input).toHaveAttribute("placeholder", "Absolute path, e.g. /home/you/code/my-project");
    await expect(input).toHaveAttribute("list", "project-directory-list");
    const options = page.locator("#project-directory-list option");
    await expect(options).toHaveCount(1);
    expect(await options.first().getAttribute("value")).toBe(dir);

    const name = (await row.locator("[data-role='recents-name']").textContent()) ?? "";
    const openTab = row.locator("[data-role='open-in-new-tab']");
    await expect(openTab).toHaveCount(1);
    await expect(openTab).toHaveAttribute("aria-label", `Open ${name} in new tab`);
    await expect(openTab).toHaveAttribute("title", `Open ${name} in new tab`);
    await expect(openTab.locator("svg")).toHaveCount(1);

    // Positioned in the row's top-right corner.
    const geometry = await row.evaluate(el => {
      const rowRect = el.getBoundingClientRect();
      const button = el.querySelector("[data-role='open-in-new-tab']")!.getBoundingClientRect();
      return {
        topGap: button.top - rowRect.top,
        rightGap: rowRect.right - button.right,
        width: button.width,
      };
    });
    expect(geometry.topGap).toBeGreaterThanOrEqual(0);
    expect(geometry.topGap).toBeLessThanOrEqual(16);
    expect(geometry.rightGap).toBeGreaterThanOrEqual(0);
    expect(geometry.rightGap).toBeLessThanOrEqual(16);
    expect(geometry.width).toBeLessThanOrEqual(32);

    // Hidden at rest, revealed by row hover and focus-within.
    const opacity = () => openTab.evaluate(el => getComputedStyle(el).opacity);
    await page.mouse.move(2, 2);
    expect(await opacity()).toBe("0");
    await row.hover();
    await expect.poll(opacity).toBe("1");
    await page.mouse.move(2, 2);
    await expect.poll(opacity).toBe("0");
    await openTab.focus();
    await expect.poll(opacity).toBe("1");
    await openTab.evaluate(el => (el as HTMLElement).blur());
  } finally {
    await server.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});
