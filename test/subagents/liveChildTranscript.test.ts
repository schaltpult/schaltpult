// 31-02 (POST-01): the child strip renderer suite — activation builds the
// strip and footer through one shared mapping, a `child-facts` patch mutates
// strip/footer nodes in place, and the timeline is never touched.
//
// Shared fake-DOM harness only (AGENTS.md): the compiled webview bundle runs
// against test/support/fakeDom.ts. Wave-0 base for 31-03, which adds the
// timeline-identity, scoping and forbidden-chrome rows — keep `bootChild` as
// the one bootstrap helper.

import assert from "node:assert/strict";
import { renderer } from "../support/fakeDom.js";

type Facts = Record<string, unknown>;

/** True when `el` sits inside the message bar (2C), which owns its own live regions. */
const inMessageBar = (el: { parent?: unknown; dataset: Record<string, string | undefined> }): boolean => {
  for (let node: typeof el | undefined = el; node !== undefined; node = node.parent as typeof el | undefined) {
    if (node.dataset.role === "message-bar") return true;
  }
  return false;
};

const baseView = (over: Facts = {}): Facts => ({
  t: "view",
  view: "show-child",
  chatId: "root-1",
  childId: "c1",
  cwd: "/ws",
  designation: "Subagent · Researcher",
  breadcrumb: [{ label: "Root", chatId: "root-1" }],
  pinnedNotice: "This subagent's work is assigned by Root.",
  cancelPermitted: true,
  cancelPending: false,
  historical: false,
  usage: { used: 7, size: 9, cost: { amount: 0.3, currency: "USD" } },
  usageHistorical: false,
  costLine: "Cost: $0.3",
  dirs: { cwd: "/ws", additionalDirectories: ["/extra"] },
  draft: null,
  ...over,
});

const baseFacts = (over: Facts = {}): Facts => {
  const view = baseView(over);
  const { t: _t, view: _v, chatId, childId, cwd: _cwd, draft: _draft, ...facts } = view;
  return { t: "child-facts", chatId, childId, ...facts };
};

/** Activation: the show-child view plus its snapshot, through the shared
 * renderer harness. Returns the renderer for message dispatch. */
const bootChild = (over: Facts = {}) => {
  const r = renderer(false);
  r.receive(baseView(over));
  r.receive({
    t: "snapshot",
    chatId: "root-1",
    childId: "c1",
    rev: 1,
    items: [{ type: "agent", id: "i1", text: "hello" }],
  });
  return r;
};

const stripOf = (r: ReturnType<typeof renderer>) => {
  const strip = r.root.querySelector(".child-strip");
  assert.ok(strip, "the child strip is mounted");
  return strip!;
};

const stripOrder = (r: ReturnType<typeof renderer>): string[] =>
  stripOf(r).children.map((el) => {
    const cls = el.className;
    if (cls.includes("child-cancelling")) return "cancelling";
    if (cls.includes("child-cancel")) return "cancel";
    if (cls.includes("child-historical-banner")) return "banner";
    if (cls.includes("child-historical-gap")) return "gap";
    if (cls.includes("child-notice")) return "notice";
    if (cls.includes("child-strip-line")) return "line";
    return `other:${cls}`;
  });

const byId = (r: ReturnType<typeof renderer>, id: string) => r.document.getElementById(id);

const childOp = (id: string, over: Facts = {}): Facts => ({
  t: "op",
  chatId: "root-1",
  childId: "c1",
  rev: 2,
  op: { kind: "append", item: { type: "notice", id, text: `op ${id}` } },
  ...over,
});

const rootOp = (id: string): Facts => ({
  t: "op",
  chatId: "root-1",
  rev: 2,
  op: { kind: "append", item: { type: "notice", id, text: `op ${id}` } },
});

const footerOf = (r: ReturnType<typeof renderer>) => {
  const footer = r.root.querySelector(".child-footer");
  assert.ok(footer, "the child footer is mounted");
  return footer!;
};

describe("child strip renderer (31-02, POST-01)", () => {
  it("activation builds the strip and footer from the show-child view", () => {
    const r = bootChild();
    for (const id of ["child-designation", "child-breadcrumb", "child-notice", "child-cancel", "child-usage", "child-cost", "child-dirs"]) {
      assert.ok(byId(r, id), `${id} is built on activation`);
    }
    assert.equal(byId(r, "child-cancelling"), undefined, "no cancelling overlay when not pending");
    assert.equal(stripOrder(r).join(","), "line,notice,cancel", "baseline strip order");
    assert.equal(byId(r, "child-usage")!.textContent, "Context 7/9 (78%) · $0.3");
    assert.equal(byId(r, "child-cost")!.textContent, "Cost: $0.3");
    assert.equal(byId(r, "child-dirs")!.textContent, "/ws (+1 directory)");
  });

  it("a child-facts patch updates text and title in place, keeping every strip node", () => {
    const r = bootChild();
    const designation = byId(r, "child-designation");
    const notice = byId(r, "child-notice");
    const usage = byId(r, "child-usage");
    const cost = byId(r, "child-cost");
    const dirs = byId(r, "child-dirs");
    const breadcrumb = byId(r, "child-breadcrumb");
    assert.ok(designation && notice && usage && cost && dirs && breadcrumb);

    r.receive(baseFacts({
      designation: "Subagent · Builder",
      pinnedNotice: "This subagent's work is assigned by Main.",
      usage: { used: 8, size: 9, cost: { amount: 0.4, currency: "USD" } },
      costLine: "Cost: $0.4",
      dirs: { cwd: "/other" },
      usageHistorical: false,
    }));

    assert.equal(byId(r, "child-designation"), designation, "designation node identity");
    assert.equal(byId(r, "child-notice"), notice, "notice node identity");
    assert.equal(byId(r, "child-usage"), usage, "usage node identity");
    assert.equal(byId(r, "child-cost"), cost, "cost node identity");
    assert.equal(byId(r, "child-dirs"), dirs, "dirs node identity");
    assert.equal(byId(r, "child-breadcrumb"), breadcrumb, "breadcrumb nav node identity");
    assert.equal(designation!.textContent, "Subagent · Builder");
    assert.equal(designation!.title, "Subagent · Builder");
    assert.equal(notice!.textContent, "This subagent's work is assigned by Main.");
    assert.equal(notice!.title, "This subagent's work is assigned by Main.");
    assert.match(usage!.textContent ?? "", /^Context 8\/9/);
    assert.equal(cost!.textContent, "Cost: $0.4");
    assert.equal(dirs!.textContent, "/other", "dirs re-render in place");
  });

  it("strip child order survives cancel, banner, gap and cancelling toggles", () => {
    const r = bootChild();
    r.receive(baseFacts({
      cancelPending: true,
      historical: true,
      historicalBanner: "Agent-reported history — may be incomplete",
      gapLines: ["gone 1", "gone 2"],
    }));
    assert.equal(
      stripOrder(r).join(","),
      "line,notice,banner,gap,gap,cancelling",
      "fixed order: line, notice, banner, gaps, cancelling — pending removes the cancel control",
    );
    // A withheld grant keeps the cancel removed; cancelling stays last.
    r.receive(baseFacts({
      cancelPermitted: false,
      cancelPending: true,
      historical: true,
      historicalBanner: "Agent-reported history — may be incomplete",
      gapLines: ["gone 1", "gone 2"],
    }));
    assert.equal(stripOrder(r).join(","), "line,notice,banner,gap,gap,cancelling");
    // Banner and gaps disappear; pending still shows only the overlay.
    r.receive(baseFacts({ cancelPending: true }));
    assert.equal(stripOrder(r).join(","), "line,notice,cancelling");
    // Pending clears: the control returns before the overlay.
    r.receive(baseFacts());
    assert.equal(stripOrder(r).join(","), "line,notice,cancel");
  });

  it("a breadcrumb patch rebuilds crumb nodes only when a label or link differs", () => {
    const r = bootChild();
    const nav = byId(r, "child-breadcrumb")!;
    const crumbs = () => nav.children.filter((el) => el.tag === "button");
    const before = crumbs();
    assert.equal(before.length, 1);

    r.receive(baseFacts({ breadcrumb: [{ label: "Root", chatId: "root-1" }] }));
    assert.equal(byId(r, "child-breadcrumb"), nav, "the nav node survives an identical patch");
    assert.deepEqual(crumbs(), before, "an identical breadcrumb keeps every crumb node");

    r.receive(baseFacts({ breadcrumb: [{ label: "Root renamed", chatId: "root-1" }] }));
    assert.equal(byId(r, "child-breadcrumb"), nav, "the nav node survives a label change");
    const relabeled = crumbs();
    assert.equal(relabeled.length, 1);
    assert.notEqual(relabeled[0], before[0], "a changed label rebuilds the crumb node");
    assert.equal(relabeled[0]!.textContent, "Root renamed");
    assert.equal(relabeled[0]!.title, "Root renamed");

    r.receive(baseFacts({ breadcrumb: [{ label: "Root renamed", chatId: "root-2" }] }));
    assert.notEqual(crumbs()[0], relabeled[0], "a changed link target rebuilds the crumb node");
  });

  it("a child-facts message for another chat or child never patches the displayed strip", () => {
    const r = bootChild();
    const designation = byId(r, "child-designation");
    const notice = byId(r, "child-notice");
    r.receive(baseFacts({ childId: "c2", designation: "Subagent · Sibling", pinnedNotice: "Sibling." }));
    assert.equal(byId(r, "child-designation"), designation, "a sibling's facts keep the strip node");
    assert.equal(designation!.textContent, "Subagent · Researcher", "a sibling's facts patch nothing");
    assert.equal(notice!.textContent, "This subagent's work is assigned by Root.");
    r.receive(baseFacts({ chatId: "root-2", designation: "Subagent · Foreign", pinnedNotice: "Foreign." }));
    assert.equal(byId(r, "child-designation"), designation, "another chat's facts keep the strip node");
    assert.equal(designation!.textContent, "Subagent · Researcher", "another chat's facts patch nothing");
    assert.equal(notice!.textContent, "This subagent's work is assigned by Root.");
  });

  it("an identical gap-line set replaces no node", () => {
    const r = bootChild();
    r.receive(baseFacts({ historical: true, historicalBanner: "Agent-reported history — may be incomplete", gapLines: ["a", "b"] }));
    const gaps = stripOf(r).children.filter((el) => el.className.includes("child-historical-gap"));
    assert.equal(gaps.length, 2);
    r.receive(baseFacts({ historical: true, historicalBanner: "Agent-reported history — may be incomplete", gapLines: ["a", "b"] }));
    const after = stripOf(r).children.filter((el) => el.className.includes("child-historical-gap"));
    assert.equal(after.length, 2);
    assert.equal(after[0], gaps[0], "identical ordered set keeps the first node");
    assert.equal(after[1], gaps[1], "identical ordered set keeps the second node");
    // A different set replaces them.
    r.receive(baseFacts({ historical: true, historicalBanner: "Agent-reported history — may be incomplete", gapLines: ["a"] }));
    const replaced = stripOf(r).children.filter((el) => el.className.includes("child-historical-gap"));
    assert.equal(replaced.length, 1);
    assert.notEqual(replaced[0], gaps[0], "a changed set replaces the nodes");
  });

  it("a missing costLine leaves no cost element; the footer keeps usage then dirs", () => {
    const r = bootChild({ usage: null, costLine: undefined, usageHistorical: false });
    assert.equal(byId(r, "child-cost"), undefined, "no cost element without a cost line");
    const footer = r.root.querySelector(".child-footer")!;
    assert.deepEqual(footer.children.map((el) => el.dataset.role), ["child-usage", "child-dirs"]);
    assert.equal(byId(r, "child-usage")!.textContent, "Context unavailable");
    // A later facts patch may add it back between usage and dirs.
    r.receive(baseFacts({ usage: { used: 5, size: 9 }, costLine: "Cost: unknown" }));
    assert.equal(byId(r, "child-cost")!.textContent, "Cost: unknown");
    assert.deepEqual(
      r.root.querySelector(".child-footer")!.children.map((el) => el.dataset.role),
      ["child-usage", "child-cost", "child-dirs"],
    );
  });

  it("removing the focused cancel button moves focus to [data-role='timeline']", () => {
    const r = bootChild();
    const cancel = byId(r, "child-cancel")!;
    cancel.focus();
    assert.equal(r.document.activeElement, cancel);
    r.receive(baseFacts({ cancelPermitted: false, cancelPending: true }));
    assert.equal(byId(r, "child-cancel"), undefined, "the cancel button is removed");
    assert.equal(r.document.activeElement, byId(r, "timeline"), "focus falls back to [data-role='timeline']");
  });

  it("one child op appends exactly one row and leaves every strip and footer node untouched", () => {
    const r = bootChild();
    const strip = stripOf(r);
    const footer = footerOf(r);
    const surfaces = ["child-designation", "child-notice", "child-usage", "child-cost", "child-dirs", "child-breadcrumb", "child-cancel"]
      .map((id) => [id, byId(r, id)] as const);
    const timeline = byId(r, "timeline");
    const rows = [...r.rows()];
    assert.ok(timeline);

    r.receive(childOp("op-1"));

    assert.equal(stripOf(r), strip, "the strip root keeps identity");
    assert.equal(footerOf(r), footer, "the footer root keeps identity");
    for (const [id, node] of surfaces) assert.equal(byId(r, id), node, `${id} keeps identity`);
    assert.equal(byId(r, "timeline"), timeline, "[data-role='timeline'] keeps identity");
    assert.deepEqual(r.rows().slice(0, rows.length), rows, "existing rows keep identity");
    assert.equal(r.rows().length, rows.length + 1, "exactly one row is appended");
    assert.equal(r.rows().at(-1)!.dataset.id, "op-1");
    assert.equal(stripOrder(r).join(","), "line,notice,cancel", "strip order is untouched");
  });

  it("twenty append ops keep [data-role='timeline'] identical and never show the empty guidance", () => {
    const r = bootChild();
    const timeline = byId(r, "timeline");
    assert.ok(timeline);
    assert.equal(byId(r, "timeline-empty"), undefined, "no empty guidance with an item present");

    for (let i = 0; i < 20; i++) {
      r.receive(childOp(`burst-${i}`));
      assert.equal(byId(r, "timeline"), timeline, `[data-role='timeline'] identity survives op ${i}`);
      assert.equal(byId(r, "timeline-empty"), undefined, `no intermediate empty frame after op ${i}`);
    }
    assert.equal(r.rows().filter((row) => row.dataset.id?.startsWith("burst-")).length, 20);
  });

  it("an unchanged row keeps its node, disclosure state and focus across a child op burst", () => {
    const r = renderer(false);
    r.receive(baseView());
    r.receive({
      t: "snapshot",
      chatId: "root-1",
      childId: "c1",
      rev: 1,
      items: [{ type: "thought", id: "th1", html: "<p>thinking</p>", createdAt: Date.now(), createdAtLabel: "now" }],
    });
    const row = byId(r, "timeline")!.children.find((el) => el.dataset.id === "th1")!;
    assert.ok(row, "the thought row rendered");
    const toggle = row.querySelector(".thought-toggle")!;
    toggle.click(); // explicit collapse
    toggle.focus();
    assert.equal(r.document.activeElement, toggle);
    assert.equal(toggle.getAttribute("aria-expanded"), "false");

    for (let i = 0; i < 5; i++) r.receive(childOp(`burst-${i}`));

    const after = byId(r, "timeline")!.children.find((el) => el.dataset.id === "th1")!;
    assert.equal(after, row, "the unchanged row keeps its DOM node");
    const sameToggle = after.querySelector(".thought-toggle")!;
    assert.equal(sameToggle, toggle, "the disclosure control keeps its node");
    assert.equal(sameToggle.getAttribute("aria-expanded"), "false", "the user's collapse survives");
    assert.equal(after.classList.contains("open"), false, "the collapsed body stays closed");
    assert.equal(r.document.activeElement, toggle, "focus is not stolen by the burst");
  });

  it("root and sibling-child ops append nothing into the displayed child", () => {
    const r = bootChild();
    const rows = [...r.rows()];
    r.receive(rootOp("root-1"));
    assert.deepEqual(r.rows(), rows, "a root op is inert in the displayed child");
    r.receive(childOp("sibling-1", { childId: "c2" }));
    assert.deepEqual(r.rows(), rows, "a sibling child's op is inert in the displayed child");
    r.receive(childOp("own-1"));
    assert.equal(r.rows().length, rows.length + 1, "the displayed child's own op still applies");
  });

  it("a child op is inert when the root view is displayed", () => {
    const r = renderer(false);
    r.receive({ t: "view", view: "show-chat", chatId: "root-1", cwd: "/ws" });
    const rows = [...r.rows()];
    r.receive(childOp("hidden-1"));
    assert.deepEqual(r.rows(), rows, "a child op never appends into the root timeline");
    r.receive(rootOp("root-own-1"));
    assert.equal(r.rows().length, rows.length + 1, "the root's own op applies");
  });

  it("the child view carries no forbidden chrome and [data-role='timeline'] keeps its region semantics", () => {
    const r = bootChild();
    for (const attr of ["aria-live", "aria-busy"]) {
      // The message bar (2C) owns its own live regions; the contract is about the child's own chrome.
      assert.equal(r.root.find((el) => el.hasAttribute(attr) && !inMessageBar(el)), undefined, `no [${attr}] anywhere in the child view`);
    }
    assert.equal(
      r.root.find((el) => el.getAttribute("role") === "status" && !inMessageBar(el)),
      undefined,
      "no role=status element",
    );
    const timeline = byId(r, "timeline")!;
    assert.equal(timeline.getAttribute("role"), "region");
    assert.equal(timeline.getAttribute("aria-label"), "Subagent conversation");
  });
});
