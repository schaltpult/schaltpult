// 21-06 (INSP-02/AC-07, Plan 03/04 shapes): the restricted child Chat view in
// a real Chromium page — the header strip (designation, breadcrumb, pinned
// notice, cancel hint), the timeline rendering the child's own items, and the
// PHYSICAL ABSENCE of every forbidden control (no disabled ghost chrome).
import { designationFor } from "./support/copy.js";
import { expect, testWithOptions } from "./support/fixtures.js";
import { openChildView, showChild } from "./support/rendererHarness.js";
import { visibleIntents } from "./support/rendererAssertions.js";

// Plan 03 payload shape (protocol.ts show-child).
const CHILD_ITEMS = [
  { type: "agent", id: "m1", html: "<p>Child asks for the go-ahead</p>" },
  { type: "agent", id: "m2", html: "<p>Second child item</p>" },
];

testWithOptions("child view: cancel posts the authorized cancel-work intent; cancelPermitted=false renders no cancel", { viewport: { width: 480, height: 400 } }, async ({ renderer: r }) => {
  await openChildView(r, { items: CHILD_ITEMS });
  await r.page.locator("[data-role='child-cancel']").click();
  const intents = await visibleIntents(r);
  expect(intents.some((m) => m.command === "child/cancel-work" && m.chatId === "root1" && m.childId === "ch-1")).toBe(true);
  // Capability-gated: an unauthorized child shows no cancel control at all.
  await r.receive(showChild({ childId: "ch-2", cancelPermitted: false, designation: designationFor("Quiet") }));
  await expect(r.page.locator("[data-role='child-cancel']")).toHaveCount(0);
  expect(r.pageErrors()).toEqual([]);
});
