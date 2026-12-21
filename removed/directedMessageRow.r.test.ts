// Extracted from ./directedMessageRow.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 35-01 (SC-1/SC-2/SC-3/SC-4 tracer): the directed-message row — one
// sessionMessage append renders one `row directed`, patches update it in
// place through the keyed handle, snapshot replacement replays it through
// the same builder. Shared fake-DOM harness per AGENTS.md (never a private
// Element stub).

import assert from "node:assert/strict";
import { renderer, type Element } from "./support/fakeDom.js";

function directedItem(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: "sessionMessage",
    id: "dm-1",
    messageId: "m-1",
    participants: { sender: "research" },
    references: { state: "none" },
    content: "report",
    html: "<p>report</p>",
    label: "From research",
    identity: "known",
    ...over,
  };
}

function append(r: ReturnType<typeof renderer>, item: Record<string, unknown>, rev = 1): void {
  r.receive({ t: "op", chatId: "c", rev, op: { kind: "append", item } });
}

function patch(r: ReturnType<typeof renderer>, id: string, patchObj: Record<string, unknown>, rev: number): void {
  r.receive({ t: "op", chatId: "c", rev, op: { kind: "patch", id, patch: patchObj } });
}

function directedRows(r: ReturnType<typeof renderer>): Element[] {
  return r.rows().filter((row) => row.classList.contains("directed"));
}

function rowById(r: ReturnType<typeof renderer>, id: string): Element | undefined {
  return r.rows().find((row) => row.dataset.id === id);
}

function labelOf(row: Element): Element {
  return row.children.find((c) => c.classList.contains("directed-label"))!;
}

function bodyOf(row: Element): Element {
  return row.children.find((c) => c.classList.contains("directed-body"))!;
}

describe("directed message row (35-01)", () => {

  it("a generic-tier label renders verbatim (SC-4)", () => {
    const r = renderer();
    append(r, directedItem({ id: "dm-g", label: "Inter-session message" }));
    const rows = directedRows(r);
    assert.equal(rows.length, 1);
    assert.equal(labelOf(rows[0]!).textContent, "Inter-session message");
  });

  it("a whole-message content replace re-renders the accumulated body in place (SC-3)", () => {
    const r = renderer();
    append(r, directedItem());
    const row = directedRows(r)[0]!;
    patch(r, "dm-1", { ...directedItem(), content: "report\nmore", html: "<p>report\nmore</p>" }, 2);
    assert.equal(directedRows(r)[0], row, "node identity preserved on a content replace");
    assert.equal(bodyOf(row).innerHTML, "<p>report\nmore</p>");
  });

  it("chunk-append parity: a follow-up accumulated html patch yields one row with the second accumulation (SC-3)", () => {
    const r = renderer();
    append(r, directedItem({ content: "chunk one", html: "<p>chunk one</p>" }), 1);
    patch(r, "dm-1", { ...directedItem(), content: "chunk one chunk two", html: "<p>chunk one chunk two</p>" }, 2);
    const rows = directedRows(r);
    assert.equal(rows.length, 1, "one row for one id");
    assert.equal(bodyOf(rows[0]!).innerHTML, "<p>chunk one chunk two</p>", "final html equals the second accumulation exactly");
  });

  it("WR-01: a child↔child entry (host marks linkable:false) renders the muted inert label — never a live button", () => {
    const r = renderer();
    append(r, directedItem({
      participants: { sender: "child-a", recipient: "child-b" },
      label: "Inter-session message",
      link: { linkable: false, linkTitle: "The message references do not establish a link to another conversation." },
    }));
    const label = labelOf(directedRows(r)[0]!);
    assert.equal(label.tag, "div", "no button for a bystander exchange");
    assert.ok(label.classList.contains("directed-muted"), "muted variant");
    assert.equal(label.textContent, "Inter-session message");
    assert.equal(
      label.getAttribute("title"),
      "The message references do not establish a link to another conversation.",
      "host explanatory title verbatim",
    );
  });
});
