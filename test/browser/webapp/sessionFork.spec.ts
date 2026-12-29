// Forking on a real page with the real server and the v2 fake agent: the whole
// chat from the View menu, then one message from its row in the replayed copy.

import { expect } from "@playwright/test";
import { join } from "node:path";
import { agentServer } from "./support/agentServer";
import { openChat } from "./support/openChat";
import { test } from "./support/serverHarness";
import { composer } from "./support/composer";
import { SHORT } from "./support/timeouts";

// File-level Playwright timeout budget; per-test outliers keep a named override.
test.describe.configure({ timeout: SHORT });

test("Fork chat opens a replayed copy, and Edit in new chat carries the prompt into the composer; Edit here goes back in place", async ({ page }) => {
  const ctx = await agentServer({
    configPrefix: "acp-fork-config-",
    projectPrefix: "acp-fork-project-",
    cleanup: true,
    agents: [{
      key: "v2", displayName: "V2 Agent", protocol: "v2",
      args: ["--no-warnings", join(process.cwd(), "test/support/v2Agent.ts")],
      env: { ACP_V2_AGENT_CHILD: "1", V2_AGENT_FORK: "1" },
    }],
  });
  const input = composer(page);
  try {
    await openChat(page, ctx.server.url, ctx.project, "v2");
    await expect(input).toBeEnabled();
    await input.fill("hello there");
    await input.press("Enter");
    await expect(page.locator("#app [data-role='row-user']", { hasText: "hello there" })).toHaveCount(1);

    const viewMenu = page.getByRole("button", { name: /^View/ });
    const fork = page.locator("[data-role='fork-chat']");
    await expect(fork).toHaveCount(1);
    await viewMenu.click();
    await fork.click();
    await expect(fork).toBeHidden();
    await expect(page.locator("#app [data-role='row-md']", { hasText: "Replayed answer" })).toHaveCount(1);
    await expect(page.locator("#app [data-role='row-user']", { hasText: "hello there" })).toHaveCount(0);

    // Both actions are visible without hovering.
    await page.mouse.move(0, 0);
    const reply = page.locator("#app [data-role='row-md']", { hasText: "Replayed answer" });
    await expect(reply.getByRole("button", { name: "Fork from here" })).toBeInViewport();
    const prompt = page.locator("#app [data-role='row-user']", { hasText: "Earlier question" });
    const edit = prompt.getByRole("button", { name: "Edit in new chat" });
    await expect(edit).toBeInViewport();
    // The button sits beside the bubble; the bubble stays one line high.
    const bubble = (await prompt.boundingBox())!;
    const box = (await edit.boundingBox())!;
    expect(bubble.height).toBeLessThan(48);
    expect(box.x + box.width).toBeLessThanOrEqual(bubble.x);
    await edit.hover();
    await expect(edit).toContainText("Edit in new chat", { useInnerText: true });
    await edit.click();
    await expect(input).toHaveValue("Earlier question");

    // Going back in the same chat asks first, then removes the prompt and the reply.
    await input.fill("typed before");
    await prompt.getByRole("button", { name: "Edit here" }).click();
    const question = page.locator("[data-role='row-rewind-confirm']");
    await expect(question.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(question).toHaveCount(0);
    await prompt.getByRole("button", { name: "Edit here" }).click();
    if (process.env.REWIND_SHOT !== undefined) await page.screenshot({ path: process.env.REWIND_SHOT });
    await question.getByRole("button", { name: "Remove and edit" }).click();
    await expect(prompt).toHaveCount(0);
    await expect(reply).toHaveCount(0);
    await expect(input).toHaveValue("Earlier question\ntyped before");
  } finally {
    await ctx.dispose();
  }
});
