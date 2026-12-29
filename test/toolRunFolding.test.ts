// UI round 3 item 2b: runs of finished tool calls fold into one summary row
// in Auto-collapse / Collapsed, keeping the original row elements.

import assert from "node:assert/strict";
import { asHTMLElement, findAll, renderer, textOf, type Element } from "./support/fakeDom.js";
import { toolItemFixture } from "./support/toolFixtures.js";
import { resolveAnchorRow } from "../src/webview/toolRun.js";
import type { ToolItem } from "../src/timeline/types.js";

function tool(id: string, over: Record<string, unknown> = {}): ToolItem {
  return toolItemFixture({
    id,
    toolCallId: `tc-${id}`,
    title: `Tool ${id}`,
    html: `<p>${id}</p>`,
    ...over,
  } as Partial<ToolItem> & Record<string, unknown>);
}

function diffTool(id: string, over: Record<string, unknown> = {}): ToolItem {
  return tool(id, {
    diffs: [{ path: "/ws/a.ts", oldText: "old\n", newText: "new\n" }],
    ...over,
  });
}

function append(r: ReturnType<typeof renderer>, item: unknown): void {
  r.receive({ t: "op", chatId: "c", rev: (r.sent.length + 1), op: { kind: "append", item } });
}

function timeline(r: ReturnType<typeof renderer>): Element {
  const el = r.root.find((e) => e.dataset.role === "timeline");
  assert.ok(el, "timeline mounted");
  return el!;
}

function summary(r: ReturnType<typeof renderer>): Element | undefined {
  return r.root.find((e) => e.classList.contains("tool-run-summary"));
}

function row(r: ReturnType<typeof renderer>, id: string): Element | undefined {
  return r.root.find((e) => e.dataset.id === id);
}

function setToolMode(r: ReturnType<typeof renderer>, mode: "auto" | "collapsed" | "show" | "hide"): void {
  const toggle = r.root.find((e) => e.dataset.role === "view-menu-toggle");
  const menu = r.root.find((e) => e.dataset.role === "view-menu");
  assert.ok(toggle && menu);
  if (menu!.hidden) toggle!.click();
  const option = r.root.find((e) =>
    e.dataset.role === "visibility-option" && e.dataset.kind === "tool" && e.dataset.mode === mode);
  assert.ok(option, `${mode} option mounted`);
  option!.click();
}

describe("tool-run folding (UI round 3 item 2b)", () => {
  it("folds three finished calls into one summary with count, diff stat and kinds", () => {
    const r = renderer();
    append(r, diffTool("t1"));
    append(r, diffTool("t2"));
    append(r, diffTool("t3", { kind: "read" }));
    const box = summary(r);
    assert.ok(box, "one tool-run summary renders");
    assert.equal(textOf(box!), "3 tool calls · +3 −3 · 2 edits · 1 read");
    assert.equal(timeline(r).children.length, 1, "the run is one direct timeline row");
    assert.equal(findAll(r.root, "tool-run").length, 1, "one container holds the run");
    assert.equal(box!.getAttribute("aria-expanded"), "false", "folded by default");
    const body = r.root.find((e) => e.classList.contains("tool-run-rows"));
    assert.ok(body, "the run body exists");
    assert.equal(body!.hasAttribute("hidden"), true, "the run body is hidden while folded");
    assert.deepEqual(body!.children.map((c) => c.dataset.id), ["t1", "t2", "t3"], "original rows live inside the body");
    assert.ok(
      box!.children.some((c) => c.tag === "svg" && c.getAttribute("class") === "acp-icon"),
      "the summary carries the stack icon",
    );
    assert.ok(box!.children[0]!.classList.contains("toggle-glyph"), "the chevron leads the summary");
  });

  it("expands and collapses in place while reusing the original row elements", () => {
    const r = renderer();
    append(r, diffTool("t1"));
    const t1 = row(r, "t1")!;
    append(r, diffTool("t2"));
    const t2 = row(r, "t2")!;
    append(r, diffTool("t3"));
    const t3 = row(r, "t3")!;
    const box = summary(r)!;
    const body = r.root.find((e) => e.classList.contains("tool-run-rows"))!;
    box.click();
    assert.equal(box.getAttribute("aria-expanded"), "true");
    assert.equal(body.hasAttribute("hidden"), false, "expanded body is visible");
    assert.equal(row(r, "t1"), t1, "t1 identity survives folding and expanding");
    assert.equal(row(r, "t2"), t2, "t2 identity survives folding and expanding");
    assert.equal(row(r, "t3"), t3, "t3 identity survives folding and expanding");
    box.click();
    assert.equal(box.getAttribute("aria-expanded"), "false");
    assert.equal(body.hasAttribute("hidden"), true, "collapsing hides the original rows again");
    assert.equal(row(r, "t1"), t1, "identity survives collapsing");
  });

  it("does not fold across a failed call between finished ones", () => {
    const r = renderer();
    append(r, diffTool("t1"));
    append(r, diffTool("t2", { status: "failed" }));
    append(r, diffTool("t3"));
    assert.equal(summary(r), undefined, "no summary when a failed call breaks the run");
    assert.equal(findAll(r.root, "tool-run").length, 0, "no group container");
    assert.deepEqual(timeline(r).children.map((c) => c.dataset.id), ["t1", "t2", "t3"], "rows stay direct and visible");
  });

  it("breaks a run at a message row", () => {
    const r = renderer();
    append(r, diffTool("t1"));
    append(r, { type: "agent", id: "a1", html: "<p>between</p>" });
    append(r, diffTool("t2"));
    assert.equal(summary(r), undefined, "a message between finished calls prevents folding");
    assert.equal(findAll(r.root, "tool-run").length, 0);
    assert.deepEqual(timeline(r).children.map((c) => c.dataset.id), ["t1", "a1", "t2"]);
  });

  it("does not fold under Show mode", () => {
    const r = renderer();
    setToolMode(r, "show");
    append(r, diffTool("t1"));
    append(r, diffTool("t2"));
    assert.equal(summary(r), undefined, "Show renders no summary");
    assert.equal(findAll(r.root, "tool-run").length, 0, "no group container under Show");
    assert.deepEqual(timeline(r).children.map((c) => c.dataset.id), ["t1", "t2"], "both rows stay direct timeline children");
  });

  it("keeps the summary element when a fourth finished call joins", () => {
    const r = renderer();
    append(r, diffTool("t1"));
    append(r, diffTool("t2"));
    append(r, diffTool("t3"));
    const before = summary(r)!;
    append(r, diffTool("t4"));
    const after = summary(r);
    assert.equal(after, before, "the summary element is never recreated");
    assert.equal(textOf(before).startsWith("4 tool calls · +4 −4"), true, textOf(before));
    const body = r.root.find((e) => e.classList.contains("tool-run-rows"))!;
    assert.deepEqual(body.children.map((c) => c.dataset.id), ["t1", "t2", "t3", "t4"]);
  });

  it("remembers the expanded state across new rows and a snapshot re-render", () => {
    const r = renderer();
    const items = [diffTool("t1"), diffTool("t2"), diffTool("t3", { kind: "read" })];
    for (const item of items) append(r, item);
    summary(r)!.click();
    append(r, diffTool("t4", { kind: "read" }));
    let current = summary(r)!;
    assert.equal(current.getAttribute("aria-expanded"), "true", "expanded state survives a new row");
    assert.equal(r.root.find((e) => e.classList.contains("tool-run-rows"))!.hasAttribute("hidden"), false);

    r.receive({ t: "snapshot", chatId: "c", rev: 99, items: [...items, diffTool("t4", { kind: "read" })] });
    current = summary(r)!;
    assert.ok(current, "snapshot re-render builds the run again");
    assert.equal(current.getAttribute("aria-expanded"), "true", "expanded state survives a snapshot re-render");
    const body = r.root.find((e) => e.classList.contains("tool-run-rows"))!;
    assert.equal(body.hasAttribute("hidden"), false);
    assert.equal(body.children.length, 4);
  });

  it("a late failure leaves the run and re-forms the run around it", () => {
    const r = renderer();
    append(r, diffTool("t1"));
    append(r, diffTool("t2"));
    append(r, diffTool("t3"));
    assert.ok(summary(r), "three finished calls fold into a run");
    r.receive({
      t: "op", chatId: "c", rev: 40,
      op: { kind: "patch", id: "t2", patch: { type: "tool", id: "t2", toolCallId: "tc-t2", title: "Tool t2", kind: "edit", status: "failed" } },
    });
    assert.equal(summary(r), undefined, "failed middle call breaks the run");
    r.receive({
      t: "op", chatId: "c", rev: 41,
      op: { kind: "patch", id: "t2", patch: { type: "tool", id: "t2", toolCallId: "tc-t2", title: "Tool t2", kind: "edit", status: "done" } },
    });
    assert.ok(summary(r), "the run re-forms when the call finishes again");
  });

  it("resolves a folded row's anchor to the summary container", () => {
    const r = renderer();
    append(r, diffTool("t1"));
    append(r, diffTool("t2"));
    const tl = asHTMLElement(timeline(r));
    const group = asHTMLElement(r.root.find((e) => e.classList.contains("tool-run"))!);
    assert.equal(resolveAnchorRow(tl, "t2"), group, "collapsed member anchors on the summary container");
    (summary(r) as Element).click();
    const t2 = asHTMLElement(row(r, "t2")!);
    assert.equal(resolveAnchorRow(tl, "t2"), t2, "expanded member anchors on the row itself");
  });

  it("moves focus to the run summary when folding hides the focused row", () => {
    const r = renderer();
    append(r, diffTool("t1"));
    const toggle = row(r, "t1")!.find((e) => e.classList.contains("tool-toggle"));
    assert.ok(toggle, "the finished row has a toggle");
    toggle!.focus();
    assert.equal(r.document.activeElement, toggle);
    append(r, diffTool("t2"));
    const box = summary(r);
    assert.ok(box, "the run folds");
    assert.equal(r.document.activeElement, box, "focus lands on the collapse summary instead of body");
    assert.equal(timeline(r).contains(box), true, "the focused summary is attached in the timeline");
    assert.equal(box!.getAttribute("aria-expanded"), "false");
  });

  it("keeps focus on a visible row control when an open run dissolves", () => {
    const r = renderer();
    append(r, diffTool("t1"));
    append(r, diffTool("t2"));
    append(r, diffTool("t3"));
    summary(r)!.click();
    const toggle = row(r, "t2")!.find((e) => e.classList.contains("tool-toggle"));
    assert.ok(toggle);
    toggle!.focus();
    assert.equal(r.document.activeElement, toggle);
    r.receive({
      t: "op", chatId: "c", rev: 41,
      op: { kind: "patch", id: "t2", patch: { type: "tool", id: "t2", toolCallId: "tc-t2", title: "Tool t2", kind: "edit", status: "failed" } },
    });
    assert.equal(summary(r), undefined, "the failed call breaks the run");
    assert.equal(r.document.activeElement, toggle, "focus stays on the still-visible row control");
    assert.equal(timeline(r).contains(toggle!), true, "the focused control is still attached in the timeline");
    assert.equal(row(r, "t2")!.parentElement, timeline(r));
  });

  it("moves focus off a removed summary to the first restored row control", () => {
    const r = renderer();
    append(r, diffTool("t1"));
    append(r, diffTool("t2"));
    append(r, diffTool("t3"));
    const box = summary(r)!;
    box.focus();
    assert.equal(r.document.activeElement, box);
    r.receive({
      t: "op", chatId: "c", rev: 41,
      op: { kind: "patch", id: "t2", patch: { type: "tool", id: "t2", toolCallId: "tc-t2", title: "Tool t2", kind: "edit", status: "failed" } },
    });
    assert.equal(summary(r), undefined);
    const focused = r.document.activeElement;
    assert.ok(focused, "focus did not fall to body");
    const firstToggle = row(r, "t1")!.find((e) => e.classList.contains("tool-toggle"));
    assert.equal(focused, firstToggle, "focus lands on the first restored row control");
    assert.equal(timeline(r).contains(focused!), true);
  });

  it("leaves focus outside the timeline alone when a run folds", () => {
    const r = renderer();
    append(r, diffTool("t1"));
    const input = r.root.find((e) => e.dataset.role === "composer-input");
    assert.ok(input, "composer input mounted outside the timeline");
    input!.focus();
    assert.equal(r.document.activeElement, input);
    append(r, diffTool("t2"));
    assert.ok(summary(r), "the run folded");
    assert.equal(r.document.activeElement, input, "focus outside the timeline is not stolen");
  });

  it("anchors an open run summary as the run and a visible member as itself", () => {
    const r = renderer();
    const items = [diffTool("t1"), diffTool("t2"), diffTool("t3")];
    const view = (chatId: string): void => r.receive({ t: "view", view: "show-chat", chatId, cwd: "/ws" });
    const topOf = (tl: Element, node: Element): number =>
      node.getBoundingClientRect().top - tl.getBoundingClientRect().top + tl.scrollTop;
    view("c");
    r.receive({ t: "snapshot", chatId: "c", rev: 1, items });
    summary(r)!.click();
    timeline(r).scrollTop = 0;
    view("c2");
    const runAnchor = r.sent.filter(m => m.command === "chat/anchor" && m.chatId === "c").at(-1)?.anchorItemId;
    assert.ok(runAnchor !== undefined && runAnchor !== "t1", "the open summary anchors the run container, not the first member");

    view("c");
    r.receive({ t: "snapshot", chatId: "c", rev: 2, items, anchorItemId: runAnchor });
    let tl = timeline(r);
    const container = r.root.find((e) => e.classList.contains("tool-run"))!;
    assert.equal(tl.scrollTop, topOf(tl, container), "restoring the run anchor lands on the summary top");
    assert.notEqual(tl.scrollTop, topOf(tl, row(r, "t1")!), "not on the first member row");

    // A member genuinely at the top still anchors itself, and the stored
    // plain first-member id keeps resolving to that row.
    tl.scrollTop = topOf(tl, row(r, "t1")!);
    view("c2");
    const memberAnchor = r.sent.filter(m => m.command === "chat/anchor" && m.chatId === "c").at(-1)?.anchorItemId;
    assert.equal(memberAnchor, "t1", "a member row at the top anchors as itself");
    view("c");
    r.receive({ t: "snapshot", chatId: "c", rev: 3, items, anchorItemId: "t1" });
    tl = timeline(r);
    assert.equal(resolveAnchorRow(asHTMLElement(tl), "t1"), asHTMLElement(row(r, "t1")!));
    assert.equal(tl.scrollTop, topOf(tl, row(r, "t1")!), "the stored plain anchor still lands on the member row");
  });

  it("scrolls a first-unseen row inside an expanded run to the run container", () => {
    const r = renderer(false);
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", showUnseenMarker: true });
    const items = [{ type: "user", id: "u0", text: "hi" }, diffTool("t1"), diffTool("t2"), diffTool("t3")];
    r.receive({ t: "snapshot", chatId: "c", rev: 1, items });
    summary(r)!.click();
    r.receive({ t: "snapshot", chatId: "c", rev: 2, items, firstUnseenItemId: "t2" });
    const tl = timeline(r);
    const container = r.root.find((e) => e.classList.contains("tool-run"))!;
    const top = container.getBoundingClientRect().top - tl.getBoundingClientRect().top + tl.scrollTop;
    assert.equal(tl.scrollTop, top, "the marker precedes the run container, so its top is the target");
  });

  it("restores a folded anchor on the summary row and reports the summary as the viewport anchor", () => {
    const r = renderer();
    const items = [{ type: "user", id: "u0", text: "hi" }, diffTool("t1"), diffTool("t2"), diffTool("t3")];
    r.receive({ t: "snapshot", chatId: "c", rev: 2, items, anchorItemId: "t2" });
    const tl = timeline(r);
    const group = r.root.find((e) => e.classList.contains("tool-run"))!;
    // Fake-DOM geometry: the first row is a user row (height 20) and the
    // folded member t2 would sit at 60 if resolved to its hidden row.
    const tlTop = asHTMLElement(tl);
    assert.equal(group.parentElement, tl);
    assert.equal(tl.scrollTop, 20, "the folded anchor lands on the summary container top, not the hidden row");
    assert.ok(tlTop);
    r.receive({ t: "view", view: "show-chat", chatId: "c2", cwd: "/ws" });
    const anchor = r.sent.find((m) => m.command === "chat/anchor" && m.chatId === "c");
    assert.ok(anchor, "switch-away reports the anchor");
    assert.equal(anchor!.anchorItemId, "t1", "a folded row reports the summary's first member id");
  });
});
