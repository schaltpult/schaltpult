// Extracted from ./historyDiscovery.spec.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 57-10 (HIST-02..HIST-05): history discovery, consent, sign-in and two-tab
// independence in real Chromium against the real built server, bundle and a
// real stdio agent. Every case starts its own server over its own state root;
// nothing is intercepted, stubbed or called from the page to fake a result.
import { expect } from "@playwright/test";
import { join } from "node:path";
import { agentRow, commandsSince, consentRow, inlineBlock, seedEntry, seededHistoryScene, sentFrames } from "./support/historyServer";
import { test } from "./support/serverHarness";

const HISTORY_AGENT = join(process.cwd(), "test/support/historyAgent.ts");

test("no grant control exists in the Agents region before the inline block is open (HIST-02)", async ({ page }) => {
  test.setTimeout(60_000);
  const scene = await seededHistoryScene(page, {
    capabilities: { sessionList: true, loadSession: true, sessionResume: false },
    entries: [seedEntry("earlier-01", "Earlier 01", Date.now() - 60_000)],
  });
  const frames = sentFrames(page);
  try {
    await scene.open(page);
    // Before expansion: nothing named like a grant anywhere in the region.
    await expect(page.locator("#agents-region").getByText("Grant")).toHaveCount(0);
    await agentRow(page).click();
    await expect(consentRow(page)).toHaveCount(1);
    await expect(page.locator("#agents-region").getByText("Grant discovery access")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /grant/i })).toHaveCount(0);

    const mark = frames.length;
    await consentRow(page).click();
    // The block is the only place the grant exists.
    await expect(inlineBlock(page)).toBeVisible();
    await expect(page.getByRole("button", { name: "Grant discovery access" })).toHaveCount(1);
    // Activating the consent row itself never sends the grant.
    expect(commandsSince(frames, mark)).toEqual([]);
    expect(commandsSince(frames, 0)).not.toContain("agents/consent");
  } finally {
    await scene.dispose();
  }
});
