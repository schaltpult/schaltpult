// The VS Code chat view's side of earlier messages, the Markdown file and the
// message in an editor tab: the host does the work, the view asks for it.
import { expect, testWithOptions } from "./support/fixtures.js";
import { screenshotIfEnv } from "./support/screenshot.js";


testWithOptions("asks the host, and puts the chosen earlier message into the box", { viewport: { width: 420, height: 700 } }, async ({ renderer: r }) => {
  await r.showChat();
  const menu = async (role: string): Promise<void> => {
    await r.page.locator("[data-role=view-menu-toggle]").first().click();
    await r.page.locator(`[data-role=${role}]`).click();
  };
  await menu("search-prompts");
  const search = r.page.locator("[data-role=prompt-search]");
  await expect(search).toBeVisible();
  await r.receive({ t: "chat-prompts", chatId: "c1", saving: true, prompts: [{ text: "second <b>text</b>", at: 2, title: "Chat B" }, { text: "first text", at: 1 }] });
  await expect(search.locator("[role=option]")).toHaveCount(2);
  await screenshotIfEnv(r.page, "COMFORT_SHOT");
  await r.page.keyboard.press("ArrowDown");
  await r.page.keyboard.press("Enter");
  await expect(r.page.locator("textarea").first()).toHaveValue("first text");
  await menu("search-prompts");
  await r.receive({ t: "chat-prompts", chatId: "c1", saving: false, prompts: [] });
  await expect(search).toContainText("turned off");
  await r.page.keyboard.press("Escape");
  await expect(search).toBeHidden();
  expect(r.pageErrors()).toEqual([]);
});
