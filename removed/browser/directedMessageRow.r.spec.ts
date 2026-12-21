// Extracted from ./directedMessageRow.spec.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 35-04 (SC-1/SC-2/SC-3/SC-5): the directed-message row in a real Chromium
// page against the packaged bundle (dist/webview.js) — painted markdown body,
// row-kind class list, node identity across a live patch, snapshot parity,
// and the two navigation-emission paths (directed/open from root, childless
// child/select from a child view). Fake-DOM covers structure; only a real
// browser proves node identity and actual message posts (phase 31 rule).
import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { openRenderer, type Renderer } from "./support/rendererHarness.js";

function directedItem(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: "sessionMessage",
    id: "dm-1",
    messageId: "m-1",
    participants: { sender: "research" },
    references: { state: "none" },
    content: "Findings: the parser handles nested lists.",
    html: "<p>Findings: the parser handles nested lists.</p>",
    label: "From research",
    identity: "known",
    ...over,
  };
}

async function openRoot(ctx: BrowserContext, items: Record<string, unknown>[]): Promise<Renderer> {
  const r = await openRenderer(ctx);
  await r.showChat();
  await r.receive({ t: "snapshot", chatId: "c1", rev: 1, items });
  return r;
}

/** Marks a live element with an expando so a later query proves identity. */
async function mark(page: Page, selector: string): Promise<void> {
  await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (el) (el as unknown as Record<string, unknown>).__b35mark = true;
  }, selector);
}

async function isMarked(page: Page, selector: string): Promise<boolean> {
  return page.evaluate((sel) =>
    (document.querySelector(sel) as unknown as { __b35mark?: boolean } | null)?.__b35mark === true, selector);
}

function userIntents(r: Renderer): Promise<Record<string, unknown>[]> {
  return r.sent().then((msgs) =>
    msgs.filter((m) => (m as { command?: string }).command !== undefined));
}

function assertNoErrors(r: Renderer): void {
  expect(r.pageErrors(), r.pageErrors().join("\n")).toEqual([]);
}

test("a live op patch keeps the SAME row node and updates the label; a snapshot replacement reproduces the structure (SC-2/SC-3)", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 480, height: 400 } });
  const r = await openRoot(ctx, [directedItem()]);
  try {
    await expect(r.page.locator(".row.directed")).toHaveCount(1);
    await mark(r.page, ".row.directed");

    await r.receive({
      t: "op", chatId: "c1", rev: 2,
      op: { kind: "patch", id: "dm-1", patch: directedItem({ label: "From research (2)" }) },
    });
    await expect(r.page.locator(".row.directed")).toHaveCount(1);
    expect(await isMarked(r.page, ".row.directed"), "live patch keeps the same DOM node").toBe(true);
    await expect(r.page.locator(".row.directed .directed-label")).toHaveText("From research (2)");
    await expect(r.page.locator(".row.directed .directed-body p")).toHaveText("Findings: the parser handles nested lists.");

    // Snapshot replacement of the same message → structurally identical row.
    await r.receive({
      t: "snapshot", chatId: "c1", rev: 3,
      items: [directedItem()],
    });
    await expect(r.page.locator(".row.directed")).toHaveCount(1);
    await expect(r.page.locator(".row.directed .directed-label")).toHaveText("From research");
    await expect(r.page.locator(".row.directed .directed-body p")).toHaveText("Findings: the parser handles nested lists.");
    const structure = await r.page.locator(".row.directed").evaluate((el) => ({
      classes: el.className,
      dataId: (el as HTMLElement).dataset.id,
      childTags: Array.from(el.children).map((c) => c.tagName + "." + (c as HTMLElement).className),
    }));
    expect(structure.classes).toBe("row directed");
    expect(structure.dataId).toBe("dm-1");
    expect(structure.childTags).toEqual(["DIV.directed-label directed-muted", "DIV.directed-body md"]);
    assertNoErrors(r);
  } finally {
    await ctx.close();
  }
});

test("root view: clicking a linked label posts directed/open with chatId + messageId (SC-2/SC-5)", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 480, height: 400 } });
  const r = await openRoot(ctx, [directedItem({ link: { linkable: true, linkTitle: "" } })]);
  try {
    const label = r.page.locator(".row.directed .directed-label");
    await expect(label).toHaveCount(1);
    expect(await label.evaluate((el) => el.tagName)).toBe("BUTTON");
    await label.click();
    const intents = await userIntents(r);
    expect(intents.some((m) => m.command === "directed/open" && m.chatId === "c1" && m.messageId === "m-1")).toBe(true);
    assertNoErrors(r);
  } finally {
    await ctx.close();
  }
});

test("root view: a non-linked item renders the inert muted label with the host title attribute and no button (SC-2)", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 480, height: 400 } });
  const r = await openRoot(ctx, [
    directedItem({ id: "dm-x", messageId: "m-x", link: { linkable: false, linkTitle: "The other conversation is gone." } }),
  ]);
  try {
    const label = r.page.locator(".row.directed .directed-label");
    await expect(label).toHaveCount(1);
    expect(await label.evaluate((el) => el.tagName)).toBe("DIV");
    await expect(label).toHaveClass(/directed-muted/);
    await expect(label).toHaveAttribute("title", "The other conversation is gone.");
    expect(await r.page.locator(".row.directed button").count()).toBe(0);
    assertNoErrors(r);
  } finally {
    await ctx.close();
  }
});
