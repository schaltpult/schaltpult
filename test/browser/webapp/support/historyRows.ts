// Stable locators for the Agents pane rows and the Projects drawer's recents.
// The hooks are data-role/data-action attributes emitted by the renderer.
import type { Locator, Page } from "@playwright/test";

export type AgentsAction =
  | "refresh-sessions"
  | "choose-history-folder"
  | "row-menu"
  | "copy-session-id"
  | "forget-session"
  | "delete-session";

export const rowLabel = (row: Locator): Locator => row.locator("[data-role='row-label']");
export const rowStatus = (row: Locator): Locator => row.locator("[data-role='row-status']");
export const rowAction = (row: Locator, action: AgentsAction): Locator =>
  row.locator(`[data-action='${action}']`);

export const inlineBlock = (page: Page): Locator => page.locator("#agents-region [data-role='agents-inline']");
export const inlinePrompt = (block: Locator): Locator => block.locator("[data-role='agents-inline-prompt']");
export const inlineAction = (block: Locator): Locator => block.locator("[data-role='agents-inline-action']");
export const inlineCancel = (block: Locator): Locator => block.locator("[data-role='agents-inline-cancel']");

export const recentsRow = (page: Page, projectId: string): Locator =>
  page.locator(`#recents li[data-project-id="${projectId}"]`);
export const recentsName = (row: Locator): Locator => row.locator("[data-role='recents-name']");
export const recentsPath = (row: Locator): Locator => row.locator("[data-role='recents-path']");
export const recentsLastOpened = (row: Locator): Locator => row.locator("[data-role='recents-last-opened']");
export const recentsCurrent = (row: Locator): Locator => row.locator("[data-role='recents-current']");
export const openRecent = (row: Locator): Locator => row.locator("[data-role='open-recent']");
export const openInNewTab = (row: Locator): Locator => row.locator("[data-role='open-in-new-tab']");
export const forgetProject = (row: Locator): Locator => row.locator("[data-role='forget-project']");
