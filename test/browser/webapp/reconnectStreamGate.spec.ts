// 49-10: real-Chromium evidence for stream revision handling — a duplicated
// root op renders once, a revision gap asks for one silent resync and joins the
// rows, and a failed resync goes stale and read-only until reload.
import { expect } from "@playwright/test";
import { sentFrames } from "./support/frames";
import { openChat as openChatShared } from "./support/openChat";
import { test } from "./support/serverHarness";
import { statusGlyph, statusLine, statusText } from "../support/messageBar";
import { timeline } from "./support/readPosition";
import { composer, typePrompt, composerButton } from "./support/composer";
import { MEDIUM } from "./support/timeouts";
import {
  STALE_COPY,
  isRootAppend,
  proxyStream,
  resumeServer,
  type WireFrame,
} from "./support/reconnectFixture";

// File-level Playwright timeout budget; per-test outliers keep a named override.
test.describe.configure({ timeout: MEDIUM });

test("a duplicated root op renders once", async ({ page }) => {
  const ctx = await resumeServer();
  const frames = sentFrames<WireFrame>(page);
  let duplicatedId: string | undefined;
  let armed = false;
  let doubled = false;
  await proxyStream(page, {
    duplicate: frame => {
      if (!armed || doubled || !isRootAppend(frame)) return false;
      doubled = true;
      duplicatedId = (frame.op as { item: { id: string } }).item.id;
      return true;
    },
  });
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(composer(page)).toBeEnabled({ timeout: 30_000 });
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 30_000 });
    armed = true;
    await typePrompt(page, "hello duplication");
    await expect.poll(() => doubled, { timeout: 30_000 }).toBe(true);
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live");
    // The duplicate carried an already-applied revision: exactly one row.
    const rows = await timeline(page).evaluate((el, id) =>
      el.querySelectorAll(`[data-id="${CSS.escape(id)}"]`).length, duplicatedId!);
    expect(rows).toBe(1);
    expect(frames.some(frame => frame.command === "chat/resync")).toBe(false);
  } finally { await ctx.dispose(); }
});

test("a revision gap asks for one silent resync and joins the rows", async ({ page }) => {
  const ctx = await resumeServer();
  const frames = sentFrames<WireFrame>(page);
  let armed = false;
  let withheld = false;
  await proxyStream(page, {
    drop: frame => {
      if (!armed || withheld || !isRootAppend(frame)) return false;
      withheld = true;
      return true;
    },
  });
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(composer(page)).toBeEnabled({ timeout: 30_000 });
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 30_000 });
    armed = true;
    await typePrompt(page, "please gap");
    await expect.poll(() => withheld, { timeout: 30_000 }).toBe(true);
    await expect.poll(
      () => frames.filter(frame => frame.command === "chat/resync").length,
      { timeout: 30_000 },
    ).toBe(1);
    const resync = frames.find(frame => frame.command === "chat/resync")!;
    expect(typeof resync.projectId).toBe("string");
    expect(typeof resync.chatId).toBe("string");
    // Silent: no resync sentence, no spinner, no focus change. 49-14 (§9.1)
    // lets the still-in-flight submission's receipt line stand here.
    expect(["", "Sending…"]).toContain(await statusText(page));
    // The resync snapshot restores the withheld content exactly once.
    await expect(timeline(page)).toContainText("Smoke stream 1.");
    await expect(timeline(page)).toContainText("Smoke stream 2.");
    expect(await page.locator("#app [data-role='row-user']").count()).toBe(1);
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live");
  } finally { await ctx.dispose(); }
});

test("a failed resync goes stale, read-only, and a reload recovers", async ({ page }) => {
  const ctx = await resumeServer();
  // The launch stream can carry a root op before the chat is presented; the
  // withdrawal starts only once this test owns the live view.
  let armed = false;
  let withheld = false;
  await proxyStream(page, {
    drop: frame => {
      if (!armed || withheld || !isRootAppend(frame)) return false;
      withheld = true;
      return true;
    },
    answer: frame => armed && frame.command === "chat/resync"
      ? [
          { t: "resync-failed", chatId: frame.chatId },
          // The host raises the stale sentence from its center (4C); this
          // proxy stands in for that host, so it answers with both frames.
          {
            t: "message/set",
            message: {
              key: "tab:proxy",
              code: "tab.stale",
              scope: { kind: "app" },
              severity: "error",
              lifetime: "sticky",
              text: STALE_COPY,
              dismissible: false,
              needsAction: true,
              createdAt: 1,
            },
          },
        ]
      : undefined,
  });
  try {
    await openChatShared(page, ctx.server.url, ctx.project);
    await expect(composer(page)).toBeEnabled({ timeout: 30_000 });
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 30_000 });
    armed = true;
    await typePrompt(page, "please stale");
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "stale", { timeout: 30_000 });
    const status = statusLine(page);
    await expect(status).toHaveText(STALE_COPY);
    await expect(statusGlyph(page)).toHaveAttribute("data-severity", "error");
    // The last view stays; it is read-only, and reload is the only recovery.
    await expect(timeline(page)).toBeVisible();
    expect(await timeline(page).locator("[data-id]").count()).toBeGreaterThan(0);
    await expect(composer(page)).toHaveAttribute("readonly", "");
    await expect(composerButton(page)).toHaveAttribute("data-connection-inert", "true");
    // 57-12: the stale view offers no recovery control in the Chat region. The
    // Agents region legitimately carries its own per-agent "Refresh Sessions"
    // icon buttons since the history listing shipped (57-05); they are not a
    // recovery path for this chat, so the check is scoped to the chat region.
    expect(await page.locator("#chat-region").getByRole("button", { name: /retry|refresh/i }).count()).toBe(0);

    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 30_000 });
    // 49-14 (§9.1): the stale sentence is gone; a still-in-flight submission
    // may leave its receipt line, which is the only allowed sentence here.
    expect(["", "Sending…"]).toContain(await statusText(page));
  } finally { await ctx.dispose(); }
});
