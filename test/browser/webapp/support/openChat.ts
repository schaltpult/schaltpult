// 47-06: the one launch path for every webapp spec. The launcher replaced the
// old welcome launch list; specs must not re-implement the consent
// handshake. Real server + real Chromium only — no shortcuts.
import { expect, type Page } from "@playwright/test";
import { collectSentFrames, type WireFrame } from "./frames";

/** The address of the list of projects; a plain one opens the project opened last. */
export function chooseUrl(url: string): string {
  const address = new URL(url);
  address.search = "?choose";
  return address.href;
}

/** Navigate (unless already on the app) and open a project from the Projects drawer. */
export async function openProject(page: Page, url: string, dir: string): Promise<void> {
  if (!page.url().startsWith("http")) await page.goto(chooseUrl(url));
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
  const cards = page.locator("#running-region [data-role='running-card']");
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

export const cards = (page: Page) => page.locator("#running-region [data-role='running-card']");
export const card = (page: Page, index = 0) => cards(page).nth(index);

/** Present the root at `index` in the running region: click its visible card directly,
 *  or fall back to the launcher card list when the rail card is not visible. */
export async function presentRoot(page: Page, index = 0): Promise<void> {
  const roots = cards(page);
  if (await page.locator("#shell-drawer").isVisible()) await page.locator("#shell-drawer-close").click();
  const target = roots.nth(index).locator("[data-role='card-main']");
  if (!(await target.isVisible())) {
    if (await page.locator("[data-role='launcher']").isHidden()) await openLauncher(page);
    await expect(page.locator("[data-role='launcher']")).toBeVisible();
    await expect(roots.nth(index)).toBeVisible();
  }
  await target.click();
  await dismissLauncher(page);
  await expect(page.locator("[data-role='launcher']")).toBeHidden();
  // Round 3: End/Duplicate belong to a shown conversation, not the launcher.
  await expect(page.locator("#stop-chat")).toBeVisible();
}

/**
 * Start one more root from the launcher and wait until the rail shows
 * `expectedCards` cards, resolving a consent card on the way. Callers wait for
 * the previous root to settle first: the host refuses a second launch of an
 * agent that is still establishing. `waitReady` waits for the previous card
 * and then the new card to be Ready.
 */
export async function launchSmokeRoot(
  page: Page,
  expectedCards: number,
  options: { agentName?: string; waitReady?: boolean } = {},
): Promise<void> {
  const roots = cards(page);
  if (options.waitReady === true && expectedCards > 1) {
    await expect(roots.nth(expectedCards - 2).locator("[data-role='card-state']")).toHaveAttribute("data-primary", "ready");
  }
  await openLauncher(page);
  await expect(page.locator("#launcher-agent")).toBeVisible();
  await page.locator("#launcher-agent").selectOption(options.agentName ?? "smoke");
  await expect(page.locator("#launcher-start")).toBeEnabled();
  await page.locator("#launcher-start").click();
  await expect(async () => {
    const consent = page.locator("#app .consent .btn-primary");
    if (await consent.count() > 0) await consent.click({ timeout: 2_000 }).catch(() => {});
    await expect(roots).toHaveCount(expectedCards, { timeout: 1_000 });
  }).toPass({ timeout: 25_000 });
  if (options.waitReady === true) {
    await expect(roots.nth(expectedCards - 1).locator("[data-role='card-state']")).toHaveAttribute("data-primary", "ready");
  }
}

/** Navigate to `url` and wait for the authorized shell. */
export async function openAuthorized(page: Page, url: string): Promise<void> {
  await page.goto(chooseUrl(url));
  await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
}

/** Wait until the first running root's card is Ready. */
export async function waitRootReady(page: Page, timeoutMs = 30_000): Promise<void> {
  await expect(page.locator("#running-region [data-role='running-card']").first().locator("[data-role='card-state']")).toHaveAttribute("data-primary", "ready", { timeout: timeoutMs });
}

async function closeDrawerIfVisible(page: Page): Promise<void> {
  if (await page.locator("#shell-drawer").isVisible()) await page.locator("#shell-drawer-close").click();
}

export type ProjectTabOptions = {
  /** Runs after `newPage` and before navigation (init scripts, route installs). */
  install?: (page: Page) => Promise<void>;
  /** Collect every JSON frame the tab sends into this array (listener before navigation). */
  sentFrames?: WireFrame[];
  /** Collect the tab's console errors into this array. */
  consoleErrors?: string[];
};

/** A new tab in the same browser context that has selected the project; no chat is presented yet. */
export async function openProjectTab(
  context: { newPage(): Promise<Page> },
  ctx: { server: { url: string }; project: string },
  options: ProjectTabOptions = {},
): Promise<Page> {
  const page = await context.newPage();
  if (options.install !== undefined) await options.install(page);
  if (options.sentFrames !== undefined) collectSentFrames(page, options.sentFrames);
  if (options.consoleErrors !== undefined) {
    const consoleErrors = options.consoleErrors;
    page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
  }
  // The hash token is single-use: a second tab shares this context's session
  // cookie and must not replay it (a replayed token would 401 on boot).
  await page.goto(chooseUrl(new URL(ctx.server.url).origin));
  await openProject(page, ctx.server.url, ctx.project);
  return page;
}

export type JoinChatTabOptions = ProjectTabOptions & {
  /** Close the Projects drawer after selecting the project. */
  closeDrawer?: boolean;
  /** What proves the presented chat is live (default: the composer). */
  waitReady?: "composer" | "designation";
};

/** A second tab that presents the project's existing live root through its card. */
export async function joinChatTab(
  context: { newPage(): Promise<Page> },
  ctx: { server: { url: string }; project: string },
  options: JoinChatTabOptions = {},
): Promise<Page> {
  const second = await openProjectTab(context, ctx, options);
  if (options.closeDrawer === true) await closeDrawerIfVisible(second);
  await second.locator("#new-conversation").click();
  await expect(second.locator("#running-region [data-role='running-card']")).toHaveCount(1, { timeout: 30_000 });
  await second.locator("#running-region [data-role='running-card']").first().locator("[data-role='card-main']").click();
  await dismissLauncher(second);
  if (options.waitReady === "designation") {
    await expect(second.locator("[data-role='child-designation']")).toBeVisible({ timeout: 30_000 });
  } else {
    await expect(second.locator("textarea[data-role='composer-input']")).toBeVisible({ timeout: 30_000 });
  }
  return second;
}

export type JoinRunningRootOptions = {
  /** Close the Projects drawer after selecting the project. */
  closeDrawer?: boolean;
};

/** Select the project in `page` and wait for its existing live root. */
export async function joinRunningRoot(
  page: Page,
  ctx: { server: { url: string }; project: string },
  options: JoinRunningRootOptions = {},
): Promise<void> {
  await page.goto(chooseUrl(new URL(ctx.server.url).origin));
  await openProject(page, ctx.server.url, ctx.project);
  if (options.closeDrawer === true) await closeDrawerIfVisible(page);
  await expect(page.locator("#app [data-role='timeline']")).toHaveCount(1);
  await expect(page.locator("#stop-chat")).toBeVisible();
}
