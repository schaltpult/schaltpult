// Reset-all dialog (spec 10.3, 10.4, 10.6.3). Real server, real Chromium. The
// first two cases prove the guard never sends `app/reset-all` before the exact
// phrase; the last runs a real reset through the shipped restart path
// (dist/server/main.js wrapper + forked child on the same port).
import { expect, type Page } from "@playwright/test";
import { readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sentFrames, receivedFrames } from "./support/frames";
import { startServerWith, test, tempDir } from "./support/serverHarness";
import { clickHeaderMenu } from "./support/headerMenu";
import { openAuthorized } from "./support/openChat";
import { SHORT } from "./support/timeouts";

const PHRASE = "Yes, I want  to reset";

const dialog = (page: Page) => page.getByRole("alertdialog", { name: "Reset Schaltpult settings and state" });
const phraseInput = (page: Page) => dialog(page).getByLabel("Confirmation phrase");
const confirmButton = (page: Page) => dialog(page).getByRole("button", { name: "Reset settings and state" });

async function openFromPalette(page: Page): Promise<void> {
  await page.keyboard.press("Control+k");
  await page.locator("#palette-input").fill("reset");
  await expect(page.locator("#palette-listbox .palette-option").first()).toContainText("Reset settings and state…");
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toBeVisible();
}

test("the palette opens the reset dialog; only the exact phrase enables confirm, and Escape sends nothing", async ({ page }) => {
  const server = await startServerWith();
  try {
    const sent = sentFrames(page);
    await openAuthorized(page, server.url);
    await page.locator("#files-toggle").focus();
    await openFromPalette(page);

    // Copy shown before anything is typed: the restart/stop warning and the phrase with its two-space note.
    await expect(dialog(page)).toContainText("The Schaltpult server restarts at the end. If the restart fails, the server stops");
    await expect(dialog(page).locator("code.reset-phrase")).toHaveText(PHRASE, { useInnerText: false });
    await expect(dialog(page)).toContainText('two spaces between "want" and "to"');

    await expect(phraseInput(page)).toBeFocused();
    await expect(phraseInput(page)).toHaveValue("");
    await expect(phraseInput(page)).toHaveAttribute("autocomplete", "off");
    await expect(phraseInput(page)).toHaveAttribute("spellcheck", "false");
    await expect(phraseInput(page)).not.toHaveAttribute("placeholder", /.+/);
    await expect(confirmButton(page)).toBeDisabled();

    for (const wrong of ["Yes, I want to reset", "yes, I want  to reset", ` ${PHRASE}`, `${PHRASE} `, "Yes, I want  to rese"]) {
      await phraseInput(page).fill(wrong);
      await expect(confirmButton(page)).toBeDisabled();
      await phraseInput(page).press("Enter");
    }
    await phraseInput(page).fill(PHRASE);
    await expect(confirmButton(page)).toBeEnabled();

    await page.keyboard.press("Escape");
    await expect(dialog(page)).toBeHidden();
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("files-toggle");
    expect(sent.filter(frame => frame.command === "app/reset-all")).toEqual([]);
  } finally { await server.dispose(); }
});

test("the settings drawer item opens the same dialog; Cancel and the backdrop close it without a reset", async ({ page }) => {
  const server = await startServerWith();
  try {
    const sent = sentFrames(page);
    await openAuthorized(page, server.url);
    await clickHeaderMenu(page, "Settings");
    await expect(page.locator("#settings-panel")).toBeVisible();
    const item = page.locator("[data-role='settings-reset']");
    await expect(item).toHaveText("Reset settings and state…");

    await item.click();
    await expect(dialog(page)).toBeVisible();
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    await expect(dialog(page)).toBeHidden();

    await item.click();
    await expect(dialog(page)).toBeVisible();
    await phraseInput(page).fill(PHRASE);
    await page.locator(".reset-backdrop").click({ position: { x: 8, y: 8 } });
    await expect(dialog(page)).toBeHidden();

    expect(sent.filter(frame => frame.command === "app/reset-all")).toEqual([]);
  } finally { await server.dispose(); }
});

test("the exact phrase resets: named files go, the server restarts on the same URL and every tab reloads", async ({ page }) => {
  test.setTimeout(SHORT);
  const configDir = await tempDir("acp-reset-config-");
  const agentsPath = join(configDir, "agents.json");
  await writeFile(agentsPath, JSON.stringify({ custom: { command: "custom-agent", args: [] } }));
  await writeFile(join(configDir, "settings.json"), JSON.stringify({ version: 1, settings: { inactivityWarningSeconds: 42 } }));
  await writeFile(join(configDir, "notes.txt"), "not Schaltpult's");
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: agentsPath } });
  try {
    const sent = sentFrames(page);
    const received = receivedFrames(page);
    await openAuthorized(page, server.url);
    await page.evaluate(() => {
      localStorage.setItem("schaltpult.theme", "light");
      localStorage.setItem("schaltpult.folds", JSON.stringify(["plan"]));
      localStorage.setItem("other.app.key", "keep");
      sessionStorage.setItem("schaltpult.shell.drawer", "settings");
    });

    const other = await page.context().newPage();
    await openAuthorized(other, server.url);
    const loads = { page: 0, other: 0 };
    page.on("load", () => { loads.page += 1; });
    other.on("load", () => { loads.other += 1; });

    await openFromPalette(page);
    await phraseInput(page).fill(PHRASE);
    await confirmButton(page).click();

    // The initiating tab reloads into the restarted server (same host, port and session).
    await expect.poll(() => server.stderr().some(line => line.includes("restarted after reset")), { timeout: 30_000 }).toBe(true);
    await expect.poll(() => loads, { timeout: 30_000 }).toEqual({ page: 1, other: 1 });
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized", { timeout: 30_000 });
    await expect(other.locator("#app")).toHaveAttribute("data-state", "authorized", { timeout: 30_000 });
    await expect(other.locator(".reset-notice")).toHaveText("Schaltpult was reset from another tab");
    await expect(page.locator(".reset-notice")).toHaveCount(0);

    expect(sent.filter(frame => frame.command === "app/reset-all")).toEqual([{ command: "app/reset-all", phrase: PHRASE }]);
    expect(received.some(frame => frame.t === "app/reset-done" || frame.command === "app/reset-done")).toBe(true);

    // Named files only: agents.json and settings.json are gone, the unrelated sibling stays.
    expect((await readdir(configDir)).sort()).toEqual(["notes.txt"]);

    // Listed browser keys are cleared, unrelated keys on the origin survive.
    const storage = await page.evaluate(() => ({
      theme: localStorage.getItem("schaltpult.theme"),
      folds: localStorage.getItem("schaltpult.folds"),
      other: localStorage.getItem("other.app.key"),
      drawer: sessionStorage.getItem("schaltpult.shell.drawer"),
    }));
    expect(storage).toEqual({ theme: null, folds: null, other: "keep", drawer: null });
    await other.close();
  } finally {
    await server.dispose();
    await rm(configDir, { recursive: true, force: true });
  }
});
