// 21-06 (INSP-02/AC-07, Plan 03/04 shapes): the restricted child Chat view in
// a real Chromium page — the header strip (designation, breadcrumb, pinned
// notice, cancel hint), the timeline rendering the child's own items, and the
// PHYSICAL ABSENCE of every forbidden control (no disabled ghost chrome).
import { test, expect, type BrowserContext } from "@playwright/test";
import { openRenderer, showChild, type Renderer } from "./support/rendererHarness.js";

/** Plan 03 payload shape (protocol.ts show-child). */
async function childItems(r: Renderer): Promise<void> {
  await r.receive({
    t: "snapshot", chatId: "root1", childId: "ch-1", rev: 1,
    items: [
      { type: "agent", id: "m1", html: "<p>Child asks for the go-ahead</p>" },
      { type: "agent", id: "m2", html: "<p>Second child item</p>" },
    ],
  });
}

function userIntents(r: Renderer): Promise<Record<string, unknown>[]> {
  return r.sent().then((msgs) =>
    msgs.filter((m) => (m as { command?: string }).command !== undefined));
}

async function openChild(ctx: BrowserContext): Promise<Renderer> {
  const r = await openRenderer(ctx);
  await r.receive(showChild());
  await childItems(r);
  return r;
}

test("child view: cancel posts the authorized cancel-work intent; cancelPermitted=false renders no cancel", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 480, height: 400 } });
  const r = await openChild(ctx);
  try {
    await r.page.locator("[data-role='child-cancel']").click();
    const intents = await userIntents(r);
    expect(intents.some((m) => m.command === "child/cancel-work" && m.chatId === "root1" && m.childId === "ch-1")).toBe(true);
    // Capability-gated: an unauthorized child shows no cancel control at all.
    await r.receive(showChild({ childId: "ch-2", cancelPermitted: false, designation: "Subagent · Quiet" }));
    expect(await r.page.locator("[data-role='child-cancel']").count()).toBe(0);
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});
