// Extracted from ./attachmentChips.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 09-02 Task 1 (ATT-01 renderer): the attachment chip strip — host-pushed
// display-only state through the shared fakeDom harness running the compiled
// production renderer. Chips never come from renderer-local lists; no path,
// content or byte ever crosses into the rendered tree (T-9-05/T-9-06).

import assert from "node:assert/strict";
import { renderer, textOf, type Element as FakeElement } from "./support/fakeDom.js";

type Dto = { id: string; name: string; size?: number; pending?: boolean; error?: string; image?: boolean; state?: "pending" | "unavailable"; reason?: string };

function chat(r: ReturnType<typeof renderer>, chatId = "c"): void {
  r.receive({ t: "view", view: "show-chat", chatId, cwd: "/ws", bannerTitle: "nobs" });
}

function push(r: ReturnType<typeof renderer>, attachments: Dto[], chatId = "c", supported: boolean | null = true): void {
  r.receive({ t: "chat-attachments", chatId, supported, attachments });
}

function byId(r: ReturnType<typeof renderer>, id: string): FakeElement | undefined {
  return r.root.find((e) => (e.id === id || e.dataset.role === id));
}

function chips(r: ReturnType<typeof renderer>): FakeElement[] {
  const out: FakeElement[] = [];
  const walk = (el: FakeElement): void => {
    if (el.classList.contains("attachment-chip")) out.push(el);
    el.children.forEach(walk);
  };
  walk(r.root);
  return out;
}

function removes(r: ReturnType<typeof renderer>): FakeElement[] {
  const out: FakeElement[] = [];
  const walk = (el: FakeElement): void => {
    if (el.classList.contains("attachment-remove")) out.push(el);
    el.children.forEach(walk);
  };
  walk(r.root);
  return out;
}

function attachButton(r: ReturnType<typeof renderer>): FakeElement | undefined {
  return byId(r, "composer-attach");
}

/** vm-realm sent records fail reference-equal deep compares — clone across. */
function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

function input(r: ReturnType<typeof renderer>): FakeElement {
  const el = byId(r, "composer-input");
  assert.ok(el, "composer input mounted");
  return el!;
}

describe("ATT-01 renderer: attachment chips (09-02)", () => {

  it("renders a pending chip dimmed with a Reading… suffix; Remove stays live", () => {
    const r = renderer(false);
    chat(r);
    push(r, [{ id: "att-9", name: "big.log", size: 500, pending: true }]);
    const chip = chips(r)[0];
    assert.ok(chip.classList.contains("pending"), "pending style from the DTO flag");
    assert.match(textOf(chip), /Reading…/, "pending suffix");
    const rm = removes(r)[0];
    assert.equal(rm.disabled, false, "Remove stays live while pending");
  });
});

describe("ATT-01 renderer: capability view, busy gating (09-02 T2)", () => {

  it("hides Attach without the degraded note while the capability is unknown (null)", () => {
    const r = renderer(false);
    chat(r);
    push(r, [], "c", null);
    assert.equal(attachButton(r)!.hasAttribute("hidden"), true);
    assert.equal(byId(r, "composer-attach-note")!.textContent, "", "unknown ≠ degraded");
  });

});

// 55-08 (UP-05): additive host byte states. The shipped chip must stay
// byte-identical when the host omits state/reason; a state chip carries only
// a locked constant sentence, never the host code.
type Tree = {
  tag: string;
  className: string;
  attrs: Record<string, string>;
  title: string;
  text: string;
  children: Tree[];
};

function treeOf(el: FakeElement): Tree {
  return {
    tag: el.tag,
    className: el.className,
    attrs: { ...el.attrs },
    title: el.title,
    text: el.textContent,
    children: el.children.map(treeOf),
  };
}

describe("ATT-01 renderer: host byte states (55-08)", () => {
  it("renders a native DTO with no state byte-identically to the shipped chip", () => {
    const r = renderer(false);
    chat(r);
    push(r, [{ id: "att-1", name: "notes.txt", size: 12_288 }]);
    assert.deepEqual(treeOf(chips(r)[0]), {
      tag: "div",
      className: "attachment-chip",
      attrs: { role: "listitem", "aria-label": "notes.txt, 12 kB" },
      title: "",
      text: "",
      children: [
        { tag: "span", className: "attach-glyph", attrs: {}, title: "", text: "▤", children: [] },
        { tag: "span", className: "attach-name", attrs: {}, title: "notes.txt", text: "notes.txt", children: [] },
        { tag: "span", className: "attach-size", attrs: {}, title: "", text: "12 kB", children: [] },
        { tag: "button", className: "attachment-remove", attrs: { "aria-label": "Remove notes.txt" }, title: "", text: "×", children: [] },
      ],
    });
  });

  it("keeps state chips removable by opaque id and sendable as ids only", () => {
    const r = renderer(false);
    chat(r);
    push(r, [
      { id: "att-p", name: "pending.txt", size: 1, state: "pending", reason: "copy" },
      { id: "att-u", name: "gone.txt", size: 2, state: "unavailable", reason: "snapshot" },
    ]);
    const composerInput = input(r);
    composerInput.value = "with states";
    composerInput.dispatch("keydown", { key: "Enter" });
    assert.deepEqual(clone(r.sent.filter((m) => m.command === "chat/send")), [
      { command: "chat/send", chatId: "c", text: "with states", attachmentIds: ["att-p", "att-u"] },
    ]);

    push(r, [
      { id: "att-p", name: "pending.txt", size: 1, state: "pending", reason: "copy" },
      { id: "att-u", name: "gone.txt", size: 2, state: "unavailable", reason: "snapshot" },
    ]);
    removes(r)[0].dispatch("click");
    assert.deepEqual(clone(r.sent.filter((m) => m.command === "chat/attach-remove")), [
      { command: "chat/attach-remove", chatId: "c", attachmentId: "att-p" },
    ]);
    assert.equal(r.document.activeElement, removes(r)[1], "focus → next state chip's Remove");
    removes(r)[1].dispatch("click");
    assert.equal(r.document.activeElement, attachButton(r), "focus → Attach after the last state chip");
  });
});
