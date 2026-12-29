import type { Page } from "@playwright/test";

/** Ad-hoc screenshot: capture only when `envName` names a non-empty output path. */
export async function screenshotIfEnv(page: Page, envName: string): Promise<void> {
  const path = process.env[envName];
  if (path !== undefined && path !== "") await page.screenshot({ path });
}
