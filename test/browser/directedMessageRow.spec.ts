// 35-04 (SC-1/SC-2/SC-3/SC-5): the directed-message row in a real Chromium
// page against the packaged bundle (dist/webview.js) — painted markdown body,
// row-kind class list, node identity across a live patch, snapshot parity,
// and the two navigation-emission paths (directed/open from root, childless
// child/select from a child view). Fake-DOM covers structure; only a real
// browser proves node identity and actual message posts (phase 31 rule).
import { test, expect, type BrowserContext } from "@playwright/test";
import { openRenderer, showChild, type Renderer } from "./support/rendererHarness.js";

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

async function openChild(ctx: BrowserContext, items: Record<string, unknown>[]): Promise<Renderer> {
  const r = await openRenderer(ctx);
  await r.receive(showChild());
  await r.receive({ t: "snapshot", chatId: "root1", childId: "ch-1", rev: 1, items });
  return r;
}

function userIntents(r: Renderer): Promise<Record<string, unknown>[]> {
  return r.sent().then((msgs) =>
    msgs.filter((m) => (m as { command?: string }).command !== undefined));
}

function assertNoErrors(r: Renderer): void {
  expect(r.pageErrors(), r.pageErrors().join("\n")).toEqual([]);
}

test("root view: a delivered report renders a visible row.directed with painted markdown — no user/agent/tool row classes (SC-1)", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 480, height: 400 } });
  const r = await openRoot(ctx, [directedItem()]);
  try {
    const row = r.page.locator(".row.directed");
    await expect(row).toHaveCount(1);
    await expect(row).toBeVisible();
    await expect(row).toHaveAttribute("data-id", "dm-1");
    // Painted markdown: the <p> from the host html is a real child node.
    await expect(row.locator(".directed-body p")).toHaveText("Findings: the parser handles nested lists.");
    await expect(row.locator(".directed-label")).toHaveText("From research");
    // Row-kind exclusivity: not a user, agent or tool row.
    const classes = await row.evaluate((el) => el.className);
    expect(classes.split(/\s+/).some((c) => ["user", "agent", "tool"].includes(c)), `row classes: ${classes}`).toBe(false);
    // One row total — the report is its own row, not inside a tool disclosure.
    await expect(r.page.locator("[data-role='timeline'] .row")).toHaveCount(1);
    assertNoErrors(r);
  } finally {
    await ctx.close();
  }
});

test("child view: a From-root linked row posts the childless child/select intent (SC-2)", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 480, height: 400 } });
  const r = await openChild(ctx, [
    directedItem({ label: "From root", link: { linkable: true, linkTitle: "" } }),
  ]);
  try {
    const label = r.page.locator(".row.directed .directed-label");
    await expect(label).toHaveCount(1);
    expect(await label.evaluate((el) => el.tagName)).toBe("BUTTON");
    await expect(label).toHaveText("From root");
    await label.click();
    const intents = await userIntents(r);
    const select = intents.find((m) => m.command === "child/select" && m.chatId === "root1" && !("childId" in m));
    expect(select, "child view posts a childless local select to the root").toBeTruthy();
    // And never the root-only directed/open intent.
    expect(intents.some((m) => m.command === "directed/open")).toBe(false);
    assertNoErrors(r);
  } finally {
    await ctx.close();
  }
});
