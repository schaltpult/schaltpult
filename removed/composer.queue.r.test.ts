// Extracted from ./composer.queue.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 17-01 Task 1 (QUEUE-02 send-path slice): the composer's accepted-send
// boundary during a BUSY host turn — Enter still clears the input at the same
// boundary and emits chat/send (the HOST decides queue-vs-send); the
// crashed/not-ready gates still block. fakeDom harness, composer.test analog.

import assert from "node:assert/strict";
import { renderer, textOf } from "./support/fakeDom.js";

function chat(r: ReturnType<typeof renderer>, extra: Record<string, unknown> = {}): void {
  r.receive({
    t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "nobs",
    sessionOptions: { source: "none" }, ...extra,
  });
}

// 17-03 Task 3 (QUEUE-08): determinism — the chip/strip/badge DOM is
// byte-identical across live render, reload-style re-present, and
// session/load replay (all three are the same pushed state; no view-local
// queue facts). fakeDom serializeTree, Phase-16 methodology.
describe("queue surface determinism (17-03 QUEUE-08)", () => {
  const ITEMS = [
    { id: "q-1", preview: "first queued item", attachments: 0 },
    { id: "q-2", preview: "second with files", attachments: 2 },
  ];

  function pushQueue(r: ReturnType<typeof renderer>): void {
    r.receive({ t: "queued-prompts", chatId: "c", count: ITEMS.length, items: ITEMS } as never);
  }

  it("no skeleton/spinner code path: the strip is pure pushed state (loading consideration)", () => {
    const r = renderer(false);
    chat(r);
    pushQueue(r);
    const strip = r.root.find((e) => e.dataset.role === "queue-preview")!;
    assert.ok(!strip.textContent.includes("…") || textOf(strip).includes("queued item"),
      "no loading placeholder copy — rows render synchronously from the push");
    assert.equal(strip.children.filter((e) => e.classList.contains("queue-item")).length, 2,
      "all rows present in the same tick as the push");
  });
});
