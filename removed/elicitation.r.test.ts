// Extracted from ./elicitation.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 05-03 Task 2/3: elicitation cards (PERM-02) — the pure schema→control/
// validation module (host-side, vscode-free), the above-composer form card
// queue (renderer-level via fakeDom), and host re-validation (T-5-10).

import assert from "node:assert";
import { parseElicitationSchema } from "../src/chat/elicitationForm.js";
import { renderer, type Element } from "./support/fakeDom.js";
import type { MockAgent } from "./mocks/agent.js";

function fieldCard(r: ReturnType<typeof renderer>, extra: Record<string, unknown> = {}): Element | undefined {
  const slot = r.root.find((el) => el.dataset.role === "timeline");
  return slot?.find(el => el.classList.contains("elicitation-card"));
}

function pushElicitations(
  r: ReturnType<typeof renderer>,
  interactions: Record<string, unknown>[],
): void {
  r.receive({ t: "interactions", chatId: "c", interactions, settled: [] });
}

describe("elicitation form", () => {

  it("mounts the host messageHtml as exactly one .card-message between the title and the actions", () => {
    const r = renderer();
    const html = "<p>Pick <strong>one</strong></p>";
    pushElicitations(r, [{
      kind: "elicitation", interactionId: "i1", mode: "form",
      message: "Pick one", messageHtml: html, fields: [], required: [],
    }]);
    const card = fieldCard(r)!;
    const messages = card.querySelectorAll(".card-message");
    assert.equal(messages.length, 1, "exactly one body node");
    assert.equal(messages[0]!.innerHTML, html, "host markup assigned verbatim");
    const children = card.children;
    const titleAt = children.findIndex((el) => el.classList.contains("card-title"));
    const messageAt = children.findIndex((el) => el.classList.contains("card-message"));
    const actionsAt = children.findIndex((el) => el.classList.contains("opts"));
    assert.ok(titleAt >= 0 && messageAt === titleAt + 1, "body follows the title");
    assert.ok(actionsAt > messageAt, "body precedes the actions");
  });

  it("an optional field named toString can be left blank and Send still accepts", () => {
    const r = renderer();
    const { fields, required } = parseElicitationSchema({ properties: { toString: { type: "string" } } });
    pushElicitations(r, [{ kind: "elicitation", interactionId: "i1", mode: "form", message: "?", fields, required }]);
    const card = fieldCard(r)!;
    card.querySelectorAll("button").find((b) => b.textContent === "Send")!.click();
    assert.deepEqual(
      r.sent.filter((m) => m.command === "chat/elicitation-answer"),
      [{ command: "chat/elicitation-answer", chatId: "c", interactionId: "i1", action: "accept" }],
      "blank inherited-name field never blocks or leaks a function value",
    );
  });
});
