// 47-06: the one launch path for every webapp spec. The launcher replaced the
// old welcome launch list; specs must not re-implement the consent
// handshake. Real server + real Chromium only — no shortcuts.
import { expect, type Page } from "@playwright/test";

/** Navigate (unless already on the app) and open a project from the Projects drawer. */
export async function openProject(page: Page, url: string, dir: string): Promise<void> {
  if (!page.url().startsWith("http")) await page.goto(url);
  await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
  if (await page.locator("#shell-drawer").isHidden()) await page.locator("#projects-toggle").click();
  await page.locator("#directory").fill(dir);
  await page.locator("#select-project").click();
  await expect(page.locator("#project-message")).toHaveAttribute("data-result", "selected");
  // R2-7 (F7): a successful open closes the drawer (and, unless the project
  // re-presents a live chat, lands on the launcher).
  await expect(page.locator("#shell-drawer")).toBeHidden();
}

/** The chat head's New action: the visible button on desktop, the overflow menu at ≤600px. */
export async function openLauncher(page: Page): Promise<void> {
  const newButton = page.locator("#new-conversation");
  if (await newButton.isVisible()) {
    await newButton.click();
    return;
  }
  await expect(page.locator("#chat-head-more")).toBeVisible();
  await page.locator("#chat-head-more").click();
  await page.getByRole("menuitem", { name: "New", exact: true }).click();
}

/** Open the launcher, choose an agent and start it; leaves the consent card. */
export async function launchAgent(page: Page, agentName = "smoke"): Promise<void> {
  if (await page.locator("#shell-drawer").isVisible()) await page.locator("#shell-drawer-close").click();
  if (await page.locator('[data-role="launcher"]').isHidden()) await openLauncher(page);
  await expect(page.locator("#launcher-agent")).toBeVisible();
  await page.locator("#launcher-agent").selectOption(agentName);
  await expect(page.locator("#launcher-start")).toBeEnabled();
  await page.locator("#launcher-start").click();
}

/**
 * Start an agent and resolve consent. When the exact grant already exists the
 * host goes straight to the chat, so this path is conditional.
 */
export async function startAgent(page: Page, agentName = "smoke"): Promise<void> {
  const cards = page.locator("#running-region .card");
  const title = page.locator("#chat-region-title");
  const cardsBefore = await cards.count();
  const titleBefore = await title.textContent().catch(() => null);
  await launchAgent(page, agentName);
  const consent = page.locator("#app .consent .btn-primary");
  let sawConsent = false;
  // The consent shell also renders a timeline, so "live" is #stop-chat only.
  // A chat that is already live also shows #stop-chat, and it stays on screen
  // until the new agent's consent card renders; so "live" must be a NEW chat:
  // either the consent card was seen and resolved, or the rail grew or the
  // chat title moved on (the exact grant already existed).
  await expect(async () => {
    if (await consent.count() > 0) {
      sawConsent = true;
      await consent.click({ timeout: 2_000 }).catch(() => {});
    }
    expect(await consent.count(), "consent card resolved").toBe(0);
    // The End control moves into the chat-head menu at ≤600px; "live" is the
    // control's own visibility fact, not CSS paint.
    const stopShown = await page.locator("#stop-chat")
      .evaluate(el => el.isConnected && !(el as HTMLElement).hidden).catch(() => false);
    expect(stopShown).toBe(true);
    const moved = (await cards.count()) > cardsBefore || (await title.textContent().catch(() => null)) !== titleBefore;
    expect(sawConsent || moved, "a new chat started").toBe(true);
  }).toPass({ timeout: 20_000 });
}

/** Open a project and reach its live chat in one call. */
export async function openChat(page: Page, url: string, dir: string, agentName = "smoke"): Promise<void> {
  await openProject(page, url, dir);
  await startAgent(page, agentName);
}

/** The launcher closes itself once a card opens the chat; a click can race that close. */
export async function dismissLauncher(page: Page): Promise<void> {
  const cancel = page.locator("#launcher-cancel");
  if (!(await cancel.isVisible())) return;
  await cancel.click({ timeout: 2_000 }).catch(() => { /* launcher already closed */ });
}

/** Present the root at `index` in the running region by choosing it from the launcher. */
export async function presentRoot(page: Page, index = 0): Promise<void> {
  const cards = page.locator("#running-region .card");
  if (await page.locator("#shell-drawer").isVisible()) await page.locator("#shell-drawer-close").click();
  await openLauncher(page);
  await expect(page.locator("[data-role='launcher']")).toBeVisible();
  await expect(cards.nth(index)).toBeVisible();
  await cards.nth(index).locator(".card-main").click();
  await dismissLauncher(page);
  await expect(page.locator("[data-role='launcher']")).toBeHidden();
  // Round 3: End/Duplicate belong to a shown conversation, not the launcher.
  await expect(page.locator("#stop-chat")).toBeVisible();
}

/**
 * Start one more smoke root from the rail's "new conversation" button and wait
 * until the rail shows `expectedCards` cards, resolving a consent card on the
 * way. Callers wait for the previous root to settle first (the host refuses a
 * second launch of an agent that is still establishing).
 */
export async function launchSmokeRoot(page: Page, expectedCards: number): Promise<void> {
  const cards = page.locator("#running-region .card");
  await openLauncher(page);
  await expect(page.locator("#launcher-agent")).toBeVisible();
  await page.locator("#launcher-agent").selectOption("smoke");
  await expect(page.locator("#launcher-start")).toBeEnabled();
  await page.locator("#launcher-start").click();
  await expect(async () => {
    const consent = page.locator("#app .consent .btn-primary");
    if (await consent.count() > 0) await consent.click({ timeout: 2_000 }).catch(() => {});
    await expect(cards).toHaveCount(expectedCards, { timeout: 1_000 });
  }).toPass({ timeout: 25_000 });
}
