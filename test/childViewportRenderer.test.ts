// 56-13 (SUB-15, G-VSIX): the child viewport reporter exists only under the
// browser capability. A displayed child reports its own reading position as
// child/viewport (never the root's chat/anchor), a switch-away names the child
// it leaves, and the native mount emits nothing at all.
//
// Shared fake-DOM harness only (AGENTS.md): the compiled chat mount runs
// against test/support/fakeDom.ts. No private Element stub here.

import assert from "node:assert/strict";
import { disposeChatMounts, mountChatViewHarness } from "./support/chatMountHarness.js";
import { showChildFrame } from "./support/childViewFrame.js";
import type { Element } from "./support/fakeDom.js";

const CHAT = "root-1";
const CHILD = "c1";

type Frames = Record<string, unknown>[];

const tableView = (chatId: string): Record<string, unknown> => ({ t: "view", view: "show-chat", chatId, cwd: "/w" });
const childView = (over: Record<string, unknown> = {}): Record<string, unknown> => showChildFrame(CHAT, CHILD, over);
const items = (count: number, prefix = "r"): Record<string, unknown>[] =>
  Array.from({ length: count }, (_, index) => ({ type: "notice", id: `${prefix}${index}`, text: `row ${index}` }));

function mount(options: { viewportReports: boolean; divOffsetWidth?: number }) {
  const harness = mountChatViewHarness({
    manualTimers: true,
    capabilities: { viewportReports: options.viewportReports },
    configure: (env) => {
      if (options.divOffsetWidth === undefined) return;
      const create = env.document.createElement;
      env.document.createElement = (tag: string) => {
        const el = create(tag);
        if (tag === "div") Object.assign(el, { offsetWidth: options.divOffsetWidth });
        return el;
      };
    },
  });
  return {
    root: harness.root,
    doc: harness.document,
    frames: harness.sent,
    receive: harness.receive,
    handle: harness.view,
    runIdle: harness.runIdle,
    pending: harness.pendingTimers,
  };
}

afterEach(disposeChatMounts);

const childReports = (frames: Frames): Record<string, unknown>[] =>
  frames.filter(frame => frame.command === "child/viewport");
const rootReports = (frames: Frames): Record<string, unknown>[] =>
  frames.filter(frame => frame.command === "chat/anchor");

const bootChild = (harness: ReturnType<typeof mount>): Element => {
  harness.receive(childView());
  const timeline = harness.root.querySelector("[data-role='timeline']")!;
  harness.receive({ t: "snapshot", chatId: CHAT, childId: CHILD, rev: 1, items: items(20) });
  return timeline;
};

describe("shared scrollbar width sync", () => {
  it("a child mount writes its own timeline's width over a stale variable", () => {
    const harness = mount({ viewportReports: false, divOffsetWidth: 1015 });
    try {
      harness.root.style.setProperty!("--chat-scrollbar-width", "9px");
      harness.receive(childView());
      assert.equal(harness.root.style["--chat-scrollbar-width"], "15px", "the mount writes the computed gutter");
      const timeline = harness.root.querySelector("[data-role='timeline']")!;
      Object.assign(timeline, { offsetWidth: 1022 }); // clientWidth defaults to 1000
      timeline.dispatch("scroll");
      assert.equal(harness.root.style["--chat-scrollbar-width"], "22px", "the viewport callback uses the child timeline");
    } finally { harness.handle.dispose(); }
  });

  it("the unavailable child resets the variable to 0px", () => {
    const harness = mount({ viewportReports: false });
    try {
      harness.root.style.setProperty!("--chat-scrollbar-width", "9px");
      harness.receive(childView({ unavailable: true }));
      assert.equal(harness.root.querySelector("[data-role='timeline']"), undefined, "no timeline under the unavailable child");
      assert.equal(harness.root.style["--chat-scrollbar-width"], "0px");
    } finally { harness.handle.dispose(); }
  });
});

describe("child viewport reporter (56-13, SUB-15) — browser capability only", () => {
  it("reports a displayed child's trailing scroll idle as child/viewport, once per value", () => {
    const harness = mount({ viewportReports: true });
    try {
      const timeline = bootChild(harness);
      timeline.clientHeight = 40;
      timeline.scrollTop = 60;
      timeline.dispatch("scroll");
      harness.runIdle();

      const reports = childReports(harness.frames);
      assert.equal(reports.length, 1, "one trailing idle report");
      assert.equal(reports[0]?.command, "child/viewport");
      assert.equal(reports[0]?.chatId, CHAT);
      assert.equal(reports[0]?.childId, CHILD);
      assert.equal(reports[0]?.anchorItemId, "r3");
      assert.equal(reports[0]?.pinned, false);
      assert.equal(rootReports(harness.frames).length, 0, "the child never reports through chat/anchor");

      // Same value again: the reporter's dedupe rule holds.
      timeline.dispatch("scroll");
      harness.runIdle();
      assert.equal(childReports(harness.frames).length, 1, "an identical idle report is not repeated");
    } finally { harness.handle.dispose(); }
  });

  it("emits one final report naming the child on a switch away, never the root", () => {
    const harness = mount({ viewportReports: true });
    try {
      const timeline = bootChild(harness);
      timeline.clientHeight = 40;
      timeline.scrollTop = 80;
      timeline.dispatch("scroll"); // sampled, idle not yet fired
      harness.receive(tableView(CHAT));
      const reports = childReports(harness.frames);
      assert.equal(reports.length, 1, "the switch-away reports the outgoing child");
      assert.equal(reports[0]?.chatId, CHAT);
      assert.equal(reports[0]?.childId, CHILD);
      assert.equal(reports[0]?.anchorItemId, "r4");
      assert.equal(rootReports(harness.frames).length, 0, "a child switch-away is not a root report");

      // Switching to another child names the outgoing one; the new child
      // reports under its own id.
      harness.receive(childView({ childId: "c2" }));
      harness.receive({ t: "snapshot", chatId: CHAT, childId: "c2", rev: 1, items: items(20) });
      const timeline2 = harness.root.querySelector("[data-role='timeline']")!;
      timeline2.clientHeight = 40;
      timeline2.scrollTop = 20;
      timeline2.dispatch("scroll");
      harness.runIdle();
      const c2 = childReports(harness.frames).filter(frame => frame.childId === "c2");
      assert.equal(c2.length, 1);
      assert.equal(c2[0]?.anchorItemId, "r1");
    } finally { harness.handle.dispose(); }
  });

  it("disposing the child shell stops the reporter", () => {
    const harness = mount({ viewportReports: true });
    const timeline = bootChild(harness);
    timeline.clientHeight = 40;
    timeline.scrollTop = 40;
    timeline.dispatch("scroll");
    assert.equal(harness.pending() > 0, true, "an idle report is pending");
    harness.handle.dispose();
    harness.runIdle();
    assert.deepEqual(childReports(harness.frames), [], "a disposed reporter posts nothing");
  });

  it("a root shell still emits chat/anchor and never child/viewport", () => {
    const harness = mount({ viewportReports: true });
    try {
      harness.receive(tableView(CHAT));
      const timeline = harness.root.querySelector("[data-role='timeline']")!;
      harness.receive({ t: "snapshot", chatId: CHAT, rev: 1, items: items(20) });
      timeline.clientHeight = 40;
      timeline.scrollTop = 60;
      timeline.dispatch("scroll");
      harness.runIdle();
      assert.equal(rootReports(harness.frames).length, 1, "the root reporter is unchanged");
      assert.deepEqual(childReports(harness.frames), [], "a root shell never names a child");
    } finally { harness.handle.dispose(); }
  });

  it("the native mount (no capability) never emits child/viewport for any child sequence", () => {
    const harness = mount({ viewportReports: false });
    try {
      const timeline = bootChild(harness);
      timeline.clientHeight = 40;
      timeline.scrollTop = 60;
      timeline.dispatch("scroll");
      harness.runIdle();
      harness.receive({ t: "snapshot", chatId: CHAT, childId: CHILD, rev: 2, items: items(30, "s") });
      timeline.dispatch("scroll");
      harness.runIdle();
      harness.receive(tableView(CHAT));
      assert.deepEqual(childReports(harness.frames), [], "the native child shell reports nothing");
    } finally { harness.handle.dispose(); }
  });

  it("carries the child id on a child form's partial values and none on the root's", () => {
    const form = (childId: string | undefined): Record<string, unknown> => ({
      t: "interactions",
      chatId: CHAT,
      ...(childId !== undefined ? { childId } : {}),
      interactions: [{
        kind: "elicitation",
        interactionId: "i1",
        mode: "form",
        ...(childId !== undefined ? { childId } : {}),
        message: "Child form",
        fields: [{ name: "note", type: "string", title: "Note" }],
        required: ["note"],
      }],
      settled: [],
      settledElicitations: [],
      autoApprove: false,
      generation: 1,
    });

    const childHarness = mount({ viewportReports: true });
    try {
      bootChild(childHarness);
      childHarness.receive(form(CHILD));
      const input = childHarness.root.querySelector("input[data-field-name]")!;
      input.value = "typed";
      input.dispatch("input");
      const partial = childHarness.frames.filter(frame => frame.command === "chat/partial-form").at(-1);
      assert.equal(partial?.chatId, CHAT);
      assert.equal(partial?.childId, CHILD, "the child form names its child");
    } finally { childHarness.handle.dispose(); }

    const rootHarness = mount({ viewportReports: true });
    try {
      rootHarness.receive(tableView(CHAT));
      rootHarness.receive(form(undefined));
      const input = rootHarness.root.querySelector("input[data-field-name]")!;
      input.value = "rooted";
      input.dispatch("input");
      const partial = rootHarness.frames.filter(frame => frame.command === "chat/partial-form").at(-1);
      assert.equal(partial?.chatId, CHAT);
      assert.equal("childId" in (partial ?? {}), false, "a root form never names a child");
    } finally { rootHarness.handle.dispose(); }
  });

  it("a restored child never moves focus; a fresh activation still does", () => {
    const form = {
      t: "interactions",
      chatId: CHAT,
      childId: CHILD,
      interactions: [{
        kind: "elicitation",
        interactionId: "i1",
        mode: "form",
        childId: CHILD,
        message: "Child form",
        fields: [{ name: "note", type: "string", title: "Note" }],
        required: ["note"],
      }],
      settled: [],
      settledElicitations: [],
      autoApprove: false,
      generation: 1,
    };
    const restored = mount({ viewportReports: true });
    try {
      restored.receive(childView({ restored: true }));
      restored.receive({ t: "snapshot", chatId: CHAT, childId: CHILD, rev: 1, items: items(4) });
      restored.receive(form);
      assert.notEqual(restored.doc.activeElement?.dataset.fieldName, "note", "a refresh restore keeps focus where it was");
    } finally { restored.handle.dispose(); }

    const fresh = mount({ viewportReports: true });
    try {
      fresh.receive(childView());
      fresh.receive({ t: "snapshot", chatId: CHAT, childId: CHILD, rev: 1, items: items(4) });
      fresh.receive(form);
      assert.equal(fresh.doc.activeElement?.dataset.fieldName, "note", "a fresh activation focuses the first field once");
    } finally { fresh.handle.dispose(); }
  });

  it("applies a child snapshot's anchor once on install and never on later ops", () => {
    const harness = mount({ viewportReports: true });
    try {
      harness.receive(childView());
      const timeline = harness.root.querySelector("[data-role='timeline']")!;
      timeline.clientHeight = 40;
      harness.receive({ t: "snapshot", chatId: CHAT, childId: CHILD, rev: 1, items: items(20), anchorItemId: "r6", pinned: false });
      const installed = timeline.scrollTop;
      assert.equal(installed > 0, true, "the child snapshot's anchor is applied on install");

      timeline.scrollTop = 0; // the user reading elsewhere
      harness.receive({ t: "op", chatId: CHAT, childId: CHILD, rev: 2, op: { kind: "append", item: { type: "notice", id: "r20", text: "new" } } });
      assert.equal(timeline.scrollTop, 0, "a later op never re-applies the viewport");
    } finally { harness.handle.dispose(); }
  });
});

describe("interaction forms follow the displayed scope (finding 1)", () => {
  const permission = {
    kind: "permission",
    interactionId: "i-root",
    title: "Run",
    toolKind: "execute",
    rawInput: "",
    locations: [],
    options: [{ optionId: "allow", name: "Allow once", kind: "allow_once" }],
  };
  const form = (interactionId: string, childId?: string): Record<string, unknown> => ({
    kind: "elicitation",
    interactionId,
    mode: "form",
    ...(childId !== undefined ? { childId } : {}),
    message: "Form",
    fields: [{ name: "note", type: "string", title: "Note" }],
    required: [],
  });
  const interactions = (
    chatId: string,
    cards: Record<string, unknown>[],
    extra: Record<string, unknown> = {},
  ): Record<string, unknown> => ({
    t: "interactions",
    chatId,
    interactions: cards,
    settled: [],
    settledElicitations: [],
    autoApprove: false,
    generation: 1,
    ...extra,
  });

  it("answers a root permission card as root after returning from a child view", () => {
    const harness = mount({ viewportReports: false });
    try {
      harness.receive(tableView(CHAT));
      harness.receive({ t: "snapshot", chatId: CHAT, rev: 1, items: [] });
      harness.receive(childView());
      harness.receive(interactions(CHAT, [], { childId: CHILD }));
      harness.receive(tableView(CHAT));
      harness.receive(interactions(CHAT, [permission], { autoApprove: true }));

      const card = harness.root.querySelector(".permission-card")!;
      assert.ok(card, "the root permission card mounted");
      assert.ok(card.querySelector(".auto-approve"), "the root card keeps its auto-approve toggle");
      assert.equal(card.find(e => e.textContent === "Requested by this subagent"), undefined, "no child owner label");
      card.querySelectorAll(".opt").find(button => button.textContent === "Allow once")!.click();

      const answer = harness.frames.filter(frame => frame.command === "chat/permission-answer").at(-1);
      assert.equal(answer?.chatId, CHAT);
      assert.equal(answer?.interactionId, "i-root");
      assert.equal("childId" in (answer ?? {}), false, "the root answer names no child");
    } finally { harness.handle.dispose(); }
  });

  it("starts a fresh form and answer scope for another child", () => {
    const harness = mount({ viewportReports: false });
    try {
      harness.receive(childView());
      harness.receive({ t: "snapshot", chatId: CHAT, childId: CHILD, rev: 1, items: [] });
      harness.receive(interactions(CHAT, [form("i1", CHILD)], { childId: CHILD }));
      const inputWith = (): Element => {
        const found = harness.root.find(e => e.tag === "input" && e.dataset.fieldName === "note");
        assert.ok(found, "form input mounted");
        return found!;
      };
      const first = inputWith();
      first.value = "from-first";
      first.dispatch("input");
      assert.equal(harness.frames.filter(frame => frame.command === "chat/partial-form").at(-1)?.childId, CHILD);

      harness.receive(showChildFrame(CHAT, "c2"));
      harness.receive({ t: "snapshot", chatId: CHAT, childId: "c2", rev: 1, items: [] });
      harness.receive(interactions(CHAT, [form("i1", "c2")], { childId: "c2" }));
      const second = inputWith();
      assert.equal(second.value, "", "the second child's form starts fresh");
      second.value = "from-second";
      second.dispatch("input");
      const partial = harness.frames.filter(frame => frame.command === "chat/partial-form").at(-1);
      assert.equal(partial?.childId, "c2", "the second child's partial values name it");
      assert.equal((partial?.values as Record<string, unknown> | undefined)?.note, "from-second");
    } finally { harness.handle.dispose(); }
  });

  it("keeps typed values across a same-chat root re-render", () => {
    const harness = mount({ viewportReports: false });
    try {
      harness.receive(tableView(CHAT));
      harness.receive({ t: "snapshot", chatId: CHAT, rev: 1, items: [] });
      harness.receive(interactions(CHAT, [form("i1")]));
      const input = harness.root.find(e => e.tag === "input" && e.dataset.fieldName === "note")!;
      assert.ok(input, "form input mounted");
      input.value = "kept";
      input.dispatch("input");
      const values = harness.frames.filter(frame => frame.command === "chat/partial-form").at(-1)?.values as Record<string, unknown>;

      harness.receive(tableView(CHAT));
      harness.receive(interactions(CHAT, [form("i1")], { partialForms: { i1: values } }));
      const again = harness.root.find(e => e.tag === "input" && e.dataset.fieldName === "note")!;
      assert.ok(again, "form input remounted");
      assert.equal(again.value, "kept", "the typed value survives the root re-render");
      const partial = harness.frames.filter(frame => frame.command === "chat/partial-form").at(-1);
      assert.equal("childId" in (partial ?? {}), false, "the root form still names no child");
    } finally { harness.handle.dispose(); }
  });
});

describe("the root's place without viewport reports", () => {
  it("is reported when a subagent opens, and never from the subagent's transcript", () => {
    const harness = mount({ viewportReports: false });
    try {
      harness.receive(tableView(CHAT));
      harness.receive({ t: "snapshot", chatId: CHAT, rev: 1, items: items(20) });
      const root = harness.root.querySelector("[data-role='timeline']")!;
      root.clientHeight = 100;
      root.scrollTop = 60;
      bootChild(harness);
      const reports = rootReports(harness.frames);
      assert.equal(reports.length, 1);
      assert.deepEqual({ ...reports[0] }, { command: "chat/anchor", chatId: CHAT, anchorItemId: "r3", pinned: false });
      harness.receive(tableView("root-2"));
      assert.equal(rootReports(harness.frames).length, 1, "the subagent's rows are not the root's place");
    } finally { harness.handle.dispose(); }
  });
});
