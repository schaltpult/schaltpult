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
  it("one sessionMessage append renders exactly one row.directed with verbatim label and host html (SC-1)", () => {
    const r = renderer();
    append(r, directedItem());
    const rows = directedRows(r);
    assert.equal(rows.length, 1, "exactly one directed row");
    const row = rows[0]!;
    assert.equal(row.dataset.id, "dm-1");
    assert.equal(labelOf(row).textContent, "From research", "host label verbatim via textContent");
    assert.equal(bodyOf(row).innerHTML, "<p>report</p>", "host html verbatim via innerHTML");
    assert.ok(!row.classList.contains("user") && !row.classList.contains("agent") && !row.classList.contains("tool"));
  });

  it("a label patch updates the SAME node in place — identity preserved (SC-2)", () => {
    const r = renderer();
    append(r, directedItem());
    const before = directedRows(r)[0]!;
    patch(r, "dm-1", { ...directedItem(), label: "From research (2)" }, 2);
    const rows = directedRows(r);
    assert.equal(rows.length, 1, "still exactly one row");
    assert.equal(rows[0], before, "the same DOM node — never replaceWith");
    assert.equal(labelOf(rows[0]!).textContent, "From research (2)");
    assert.equal(bodyOf(rows[0]!).innerHTML, "<p>report</p>", "body untouched by a label-only patch");
  });

  it("a metadata-only patch (html identical) skips the body innerHTML assignment (SC-3)", () => {
    const r = renderer();
    append(r, directedItem());
    // The fake DOM's innerHTML is a plain string field — count writes via an
    // instance-level property spy instead of a marker child node.
    const body = bodyOf(directedRows(r)[0]!);
    let backing = body.innerHTML;
    let writes = 0;
    Object.defineProperty(body, "innerHTML", {
      get: () => backing,
      set: (v: string) => { writes++; backing = v; },
      configurable: true,
    });
    patch(r, "dm-1", { ...directedItem(), identity: "pending" }, 2);
    assert.equal(bodyOf(directedRows(r)[0]!), body, "same body node");
    assert.equal(writes, 0, "html unchanged — the body innerHTML assignment is skipped");
    patch(r, "dm-1", { ...directedItem(), html: "<p>changed</p>" }, 3);
    assert.equal(writes, 1, "a real html change re-assigns exactly once");
    assert.equal(bodyOf(directedRows(r)[0]!).innerHTML, "<p>changed</p>");
  });

  it("a html patch re-renders the body in place with node identity preserved (SC-3)", () => {
    const r = renderer();
    append(r, directedItem());
    const row = directedRows(r)[0]!;
    patch(r, "dm-1", { ...directedItem(), html: "<p>report v2</p>" }, 2);
    assert.equal(directedRows(r)[0], row, "identity preserved");
    assert.equal(bodyOf(row).innerHTML, "<p>report v2</p>");
  });

  it("replaceSnapshot renders the same structure and later patches hit the live node (SC-3)", () => {
    const r = renderer();
    r.receive({ t: "snapshot", chatId: "c", rev: 1, items: [directedItem(), { type: "user", id: "u1", text: "hi" }] });
    const rows = directedRows(r);
    assert.equal(rows.length, 1);
    assert.equal(labelOf(rows[0]!).textContent, "From research");
    assert.equal(bodyOf(rows[0]!).innerHTML, "<p>report</p>");
    const snapshotRow = rows[0]!;
    patch(r, "dm-1", { ...directedItem(), label: "From research (2)" }, 2);
    assert.equal(directedRows(r)[0], snapshotRow, "post-snapshot patch updates the live node");
    assert.equal(labelOf(snapshotRow).textContent, "From research (2)");
  });

  it("sessionMessage rows count as real rows for syncEmpty (SC-4)", () => {
    const r = renderer();
    append(r, directedItem());
    assert.equal(r.root.querySelector("[data-role='timeline-empty']"), undefined, "no empty state with a directed row present");
  });

  it("remove() unmounts the row (SC-3 handle cleanup)", () => {
    const r = renderer();
    append(r, directedItem());
    r.receive({ t: "op", chatId: "c", rev: 2, op: { kind: "remove", id: "dm-1" } });
    assert.equal(directedRows(r).length, 0);
  });

  it("a content clear (empty html) leaves the row mounted with an empty body (SC-3)", () => {
    const r = renderer();
    append(r, directedItem());
    const row = directedRows(r)[0]!;
    patch(r, "dm-1", { ...directedItem(), content: "", html: "" }, 2);
    assert.equal(directedRows(r).length, 1, "the row survives a cleared body");
    assert.equal(directedRows(r)[0], row);
    assert.equal(bodyOf(row).innerHTML, "");
  });

  it("non-text projected content renders verbatim — no renderer-side formatting (SC-3)", () => {
    const r = renderer();
    append(r, directedItem({
      id: "dm-nt",
      content: "[Unsupported content: image]",
      html: "<p>[Unsupported content: image]</p>",
      label: "Directed message",
    }));
    const row = directedRows(r)[0]!;
    assert.equal(bodyOf(row).innerHTML, "<p>[Unsupported content: image]</p>");
  });

  it("a linked item renders the label line as a type=button link control with no inert title (35-03 SC-2)", () => {
    const r = renderer();
    append(r, directedItem({ link: { linkable: true, linkTitle: "" } }));
    const row = directedRows(r)[0]!;
    const label = labelOf(row);
    assert.equal(label.tag, "button", "the label line is a native button");
    assert.ok(label.classList.contains("directed-link"), "link styling class");
    assert.equal(label.getAttribute("type"), "button");
    assert.equal(label.textContent, "From research");
    assert.ok(!label.classList.contains("directed-muted"), "linked is not muted");
    assert.ok(!label.hasAttribute("title"), "no inert title when linkable");
  });

  it("a non-linkable item renders a muted inert div carrying the host title verbatim (35-03 D-navigation)", () => {
    const r = renderer();
    append(r, directedItem({ link: { linkable: false, linkTitle: "The other conversation is gone." } }));
    const label = labelOf(directedRows(r)[0]!);
    assert.equal(label.tag, "div", "inert states stay a div");
    assert.ok(label.classList.contains("directed-muted"), "muted variant");
    assert.equal(label.getAttribute("title"), "The other conversation is gone.", "host string verbatim");
  });

  it("a patch flipping the link state keeps row identity and swaps the label form in place — body untouched (35-03 SC-2)", () => {
    const r = renderer();
    append(r, directedItem({ link: { linkable: false, linkTitle: "not available" } }));
    const row = directedRows(r)[0]!;
    const body = bodyOf(row);
    let writes = 0;
    let backing = body.innerHTML;
    Object.defineProperty(body, "innerHTML", {
      get: () => backing,
      set: (v: string) => { writes++; backing = v; },
      configurable: true,
    });
    patch(r, "dm-1", { ...directedItem(), link: { linkable: true, linkTitle: "" } }, 2);
    assert.equal(directedRows(r)[0], row, "row node identity preserved");
    assert.equal(labelOf(row).tag, "button", "label line became a button");
    assert.equal(writes, 0, "the label-only flip never touches the body html");
    patch(r, "dm-1", { ...directedItem(), link: { linkable: false, linkTitle: "went away" } }, 3);
    assert.equal(directedRows(r)[0], row, "row node identity preserved on the way back");
    assert.equal(labelOf(row).tag, "div", "label line returned to a div");
    assert.equal(labelOf(row).getAttribute("title"), "went away");
    assert.equal(writes, 0);
  });

  it("clicking the linked label posts directed/open with chatId + messageId only (35-03 root view)", () => {
    const r = renderer();
    append(r, directedItem({ link: { linkable: true, linkTitle: "" } }));
    (labelOf(directedRows(r)[0]!) as unknown as { click(): void }).click();
    const sent = r.sent.filter((m) => m.command === "directed/open");
    assert.equal(sent.length, 1, "exactly one intent post");
    assert.deepEqual(JSON.parse(JSON.stringify(sent[0])), { command: "directed/open", chatId: "c", messageId: "m-1" }); // vm-realm object — compare as plain JSON
  });
});
