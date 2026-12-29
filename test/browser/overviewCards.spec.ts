// UI round 3 item 20: the VS Code Running agents view uses the compact card
// layout and its card list does not scroll when one card fits the view.
import { expect, testWithOptions } from "./support/fixtures.js";
import { makeCard, makeSnapshot } from "./support/overviewHarness.js";

const TEXT_SELECTORS = [
  "[data-role='card-title']",
  "[data-role='card-agent']",
  "[data-role='card-state']",
  ".card-time",
  "[data-role='card-detail']",
  "[data-role='card-health']",
  "[data-role='card-descendant']",
  "[data-role='card-draft']",
  ".card-queued",
].join(", ");

testWithOptions("compact card: one card fits the screenshot height, the list does not scroll and the card takes two text lines", { viewport: { width: 760, height: 145 } }, async ({ overview: r }) => {
  // The Running agents webview pane in the 1920x1080 VS Code screenshot is ~145px tall.
  const card = r.page.locator("[data-role='running-card'][data-chat-id='a']");
  await r.snapshot(makeSnapshot(1, [makeCard("a", {
    primary: "needs-input",
    lastActivityAt: Date.now() - 5 * 60_000,
  })]));
  await expect(card.locator(".card-time")).toBeVisible();

  const list = r.page.locator("[data-role='overview-list']");
  const sizing = await list.evaluate(el => ({ scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }));
  expect(sizing.scrollHeight, "the card list does not scroll when the card fits")
    .toBeLessThanOrEqual(sizing.clientHeight);

  const textLines = (): Promise<number> => card.evaluate((el, selector) => {
    const tops = Array.from(el.querySelectorAll<HTMLElement>(selector))
      .filter((node) => {
        const rect = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
      })
      .map((node) => node.getBoundingClientRect().top)
      .sort((a, b) => a - b);
    return tops.filter((top, index) => index === 0 || Math.abs(top - tops[index - 1]!) > 2).length;
  }, TEXT_SELECTORS);

  expect(await textLines(), "title on line 1, agent/project/state/time on line 2").toBeLessThanOrEqual(2);
  await expect(card.locator("[data-role='card-title']")).toHaveText("Conversation a");
  await expect(card.locator("[data-role='card-agent']")).toContainText("demo-agent · ws");
  await expect(card.locator("[data-role='card-state']")).toHaveText("Needs input");

  // An extra line such as "1 permission" appears only when the host supplies it.
  await r.snapshot(makeSnapshot(2, [makeCard("a", {
    primary: "needs-input",
    lastActivityAt: Date.now() - 5 * 60_000,
    detail: "1 permission",
  })]));
  await expect(card.locator("[data-role='card-detail']")).toBeVisible();
  expect(await textLines(), "the optional detail stays within a third line").toBeLessThanOrEqual(3);
  expect(await list.evaluate(el => el.scrollHeight <= el.clientHeight), "the detail card still fits").toBe(true);
  expect(r.pageErrors()).toEqual([]);
});
