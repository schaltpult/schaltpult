// "Review changes" in the VS Code chat view: files, diffs, the editor button,
// live updates, and the way back.
import { expect, test } from "@playwright/test";
import { openRenderer } from "./support/rendererHarness.js";

const tool = (id: string, path: string, newText: string, status = "done"): Record<string, unknown> => ({
  type: "tool", id, toolCallId: `call_${id}`, title: `Edit ${path}`, kind: "edit", status, content: "", html: "",
  diffs: [{ path, oldText: "old line\n", newText, oldTruncated: false, newTruncated: false, oldHtml: "", newHtml: "", previewHtml: "" }],
  blocks: [{ kind: "diff", index: 0 }],
});

test("lists every changed file with its diffs, follows new edits and returns to the chat", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 700, height: 800 } });
  const r = await openRenderer(ctx);
  try {
    await r.showChat();
    let rev = 1;
    const push = (item: Record<string, unknown>) => r.receive({ t: "op", chatId: "c1", rev: rev++, op: { kind: "append", item } });
    await push(tool("t1", "/ws/src/a.ts", "new line\n"));
    await push(tool("t2", "/ws/src/b.ts", "other\n"));
    await push(tool("t3", "/ws/src/never.ts", "x\n", "failed"));
    await r.page.locator("[data-role=view-menu-toggle]").first().click();
    await r.page.locator("[data-role=review-changes]").click();
    const panel = r.page.locator("[data-role=review-panel]");
    await expect(panel.locator("[data-role=review-back]")).toBeFocused();
    await expect(r.page.locator("[data-role=view-menu]").first()).toBeHidden();
    await expect(panel.locator(".review-file")).toHaveCount(2);
    await expect(panel).toContainText("1 edit of failed tools is left out.");
    const first = panel.locator(".review-file").first();
    await expect(first.locator(".diff-line[data-op='+']")).toHaveText(/new line/);

    // The user's own folding survives another file's arrival.
    await first.locator(".review-file-toggle").click();
    await expect(first.locator(".review-file-body")).toBeHidden();
    await push(tool("t4", "/ws/src/c.ts", "third\n"));
    await expect(panel.locator(".review-file")).toHaveCount(3);
    await expect(first.locator(".review-file-body")).toBeHidden();
    await push(tool("t5", "/ws/src/a.ts", "again\n"));
    await expect(first.locator(".review-file-body")).toBeHidden();
    await first.locator(".review-file-toggle").click();
    await expect(first.locator(".review-edit")).toHaveCount(2);

    if (process.env.REVIEW_SHOT) await r.page.screenshot({ path: process.env.REVIEW_SHOT });
    await r.page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(r.page.locator("[data-role=timeline]")).not.toHaveAttribute("inert", /.*/);
    await expect(r.page.locator("[data-role=composer-input], textarea").first()).toBeFocused();
    expect(r.pageErrors()).toEqual([]);
  } finally { await ctx.close(); }
});

test("keeps an open comment form's focus, caret and selection when its file redraws", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 700, height: 800 } });
  const r = await openRenderer(ctx);
  try {
    await r.showChat();
    let rev = 1;
    const push = (item: Record<string, unknown>) => r.receive({ t: "op", chatId: "c1", rev: rev++, op: { kind: "append", item } });
    await push(tool("t1", "/ws/src/a.ts", "new line\n"));
    await r.page.locator("[data-role=view-menu-toggle]").first().click();
    await r.page.locator("[data-role=review-changes]").click();
    const panel = r.page.locator("[data-role=review-panel]");
    await panel.locator(".diff-line[data-op='+']").first().click();
    const textarea = panel.locator("[data-role=review-comment-form] textarea");
    await expect(textarea).toBeFocused();
    await r.page.keyboard.type("rename this");
    for (let i = 0; i < 4; i++) await r.page.keyboard.press("Shift+ArrowLeft");
    const before = await textarea.evaluate((el) => {
      const area = el as HTMLTextAreaElement;
      return { start: area.selectionStart, end: area.selectionEnd };
    });
    expect(before).toEqual({ start: 7, end: 11 });

    await r.receive({
      t: "op", chatId: "c1", rev: rev++,
      op: { kind: "patch", id: "t1", patch: tool("t1", "/ws/src/a.ts", "changed line\n") },
    });
    await expect(panel.locator(".diff-line[data-op='+']").first()).toHaveText(/changed line/);
    await expect(textarea).toHaveValue("rename this");
    await expect(textarea).toBeFocused();
    const after = await textarea.evaluate((el) => {
      const area = el as HTMLTextAreaElement;
      return { start: area.selectionStart, end: area.selectionEnd };
    });
    expect(after).toEqual(before);
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});
