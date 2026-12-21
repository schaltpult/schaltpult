// Round 2 (F23/D9): the built-in theme registry in the real browser. Six
// palettes apply before first paint, System follows the OS scheme live, the
// swatch grid is keyboard operable, and the command palette lists every theme.
import { expect, type Page } from "@playwright/test";
import { startServerWith, test } from "./support/serverHarness";
import { clickHeaderMenu } from "./support/headerMenu";

const CASES = [
  ["mocha", "none", "rgb(30, 30, 46)"],
  ["macchiato", "macchiato", "rgb(36, 39, 58)"],
  ["frappe", "frappe", "rgb(48, 52, 70)"],
  ["latte", "latte", "rgb(239, 241, 245)"],
  ["tokyo-night", "tokyo-night", "rgb(26, 27, 38)"],
  ["tokyo-day", "tokyo-day", "rgb(225, 226, 231)"],
] as const;

const root = (page: Page) => page.locator("html");

const themeAtReady = (page: Page): Promise<string> =>
  page.evaluate(() => (window as unknown as { __themeAtReady?: string }).__themeAtReady ?? "missing");

const readyProbe = (): void => {
  document.addEventListener("DOMContentLoaded", () => {
    (window as unknown as { __themeAtReady?: string }).__themeAtReady =
      document.documentElement.dataset.theme ?? "none";
  });
};

async function authorized(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
}

async function openSettings(page: Page): Promise<void> {
  if (await page.locator("#settings-panel").isHidden()) await clickHeaderMenu(page, "Settings");
  await expect(page.locator("#appearance-panel")).toBeVisible();
}

test("every built-in theme is on the root before first paint after a reload", async ({ page }) => {
  const server = await startServerWith();
  try {
    await authorized(page, server.url);
    await page.addInitScript(readyProbe);
    for (const [choice, attribute, surface] of CASES) {
      await page.evaluate(value => localStorage.setItem("schaltpult.theme", value), choice);
      await page.reload();
      await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
      expect(await themeAtReady(page), `${choice} at DOMContentLoaded`).toBe(attribute);
      if (attribute === "none") expect(await page.evaluate(() => document.documentElement.dataset.theme ?? null)).toBeNull();
      else await expect(root(page)).toHaveAttribute("data-theme", attribute);
      await expect(page.locator("#app")).toHaveCSS("background-color", surface);
    }
  } finally { await server.dispose(); }
});

test("System follows the OS scheme live and persists its dark/light mapping", async ({ page }) => {
  const server = await startServerWith();
  try {
    await page.emulateMedia({ colorScheme: "dark" });
    await authorized(page, server.url);
    await openSettings(page);
    await page.getByRole("radio", { name: "System" }).click();
    await expect(page.getByRole("radio", { name: "System" })).toHaveAttribute("aria-checked", "true");
    await expect(page.locator("#appearance-system")).toBeVisible();
    // Defaults: Mocha for dark (attribute absent), Latte for light.
    expect(await page.evaluate(() => document.documentElement.dataset.theme ?? null)).toBeNull();
    expect(await page.evaluate(() => localStorage.getItem("schaltpult.theme"))).toBe("system");

    await page.locator("#appearance-theme-dark").selectOption("tokyo-night");
    await expect(root(page)).toHaveAttribute("data-theme", "tokyo-night");
    expect(await page.evaluate(() => localStorage.getItem("schaltpult.theme.dark"))).toBe("tokyo-night");
    await page.locator("#appearance-theme-light").selectOption("tokyo-day");

    await page.emulateMedia({ colorScheme: "light" });
    await expect(root(page)).toHaveAttribute("data-theme", "tokyo-day");
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(root(page)).toHaveAttribute("data-theme", "tokyo-night");

    // The pre-paint bootstrap resolves the same mapping on reload.
    await page.addInitScript(readyProbe);
    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    expect(await themeAtReady(page)).toBe("tokyo-night");
  } finally { await server.dispose(); }
});

test("the swatch grid is keyboard operable and previews each palette", async ({ page }) => {
  const server = await startServerWith();
  try {
    await authorized(page, server.url);
    await openSettings(page);
    const choices = page.locator("#appearance-theme .appearance-choice");
    await expect(choices).toHaveCount(7);
    const mocha = page.getByRole("radio", { name: "Catppuccin Mocha" });
    await expect(mocha.locator(".appearance-swatch")).toHaveCount(5);
    await expect(mocha.locator(".appearance-swatch").first()).toHaveCSS("background-color", "rgb(30, 30, 46)");
    await expect(page.getByRole("radio", { name: "System" }).locator(".appearance-swatch")).toHaveCount(0);

    await page.getByRole("radio", { name: "Catppuccin Macchiato" }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("radio", { name: "Catppuccin Frappé" })).toHaveAttribute("aria-checked", "true");
    await expect(root(page)).toHaveAttribute("data-theme", "frappe");

    await page.keyboard.press("End");
    await expect(page.getByRole("radio", { name: "System" })).toHaveAttribute("aria-checked", "true");
    await expect(page.locator("#appearance-system")).toBeVisible();
  } finally { await server.dispose(); }
});
