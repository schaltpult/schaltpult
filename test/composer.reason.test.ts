// Composer reason: visible state line and reason link.

import assert from "node:assert/strict";
import { renderer, textOf, type Element as FakeElement } from "./support/fakeDom.js";
import { COMMANDS } from "./support/composerDom.js";
import { composerButton as button, composerChat as chat, composerReason as reason } from "./support/composerDom.js";

// 36-02 (UXR-01): the existing reason element is now a VISIBLE state line —
// same id, same polite live region, wrapped text, hidden when there is no
// reason. Every state is driven through host pushes only.
describe("36-02: composer-reason visible state line (UXR-01)", () => {
  const turn = (phase: string, ready = true) => ({ t: "turn", chatId: "c", phase, ready });
  const RECOVERY = {
    t: "recovery", chatId: "c", kind: "gone", agentName: "demo-agent", agentDisplayName: "demo-agent", cwd: "/ws",
  } as const;

  function shown(r: ReturnType<typeof renderer>): FakeElement {
    const el = reason(r);
    assert.ok(el, "#composer-reason is mounted");
    assert.equal(el.hasAttribute("hidden"), false, "state line is visible (no hidden attribute)");
    assert.equal(el.classList.contains("sr-only"), false, "state line is no longer screen-reader-only");
    return el;
  }

  function hidden(r: ReturnType<typeof renderer>): FakeElement {
    const el = reason(r);
    assert.ok(el, "#composer-reason is mounted");
    assert.equal(el.hasAttribute("hidden"), true, "no reason → hidden, never an empty visible box");
    assert.equal(el.textContent, "", "hidden state line carries no stale text");
    return el;
  }

  it("names needs-answer, cancelling, recovery and waiting-ready from text alone", () => {
    const cases: { phase: string; ready?: boolean; text: string; warn: boolean }[] = [
      { phase: "waiting", text: "Needs your answer above", warn: false },
      { phase: "cancelRequested", text: "Cancelling…", warn: false },
      { phase: "idle", ready: false, text: "Waiting for the agent to become ready…", warn: false },
    ];
    for (const c of cases) {
      const r = renderer(false);
      chat(r);
      r.receive(turn(c.phase, c.ready));
      const el = shown(r);
      assert.equal(textOf(el), c.text, `${c.phase}: locked visible copy`);
      assert.equal(el.classList.contains("warn"), c.warn, `${c.phase}: tone class`);
    }
    // A plain running turn keeps the line hidden: the chat head names it.
    const running = renderer(false);
    chat(running);
    running.receive(turn("running"));
    hidden(running);
    // Recovery renders the warning-toned string and still points at the card.
    const r = renderer(false);
    chat(r);
    r.receive(RECOVERY);
    const rec = shown(r);
    assert.equal(rec.textContent, "Context unavailable; choose recovery above");
    assert.equal(rec.classList.contains("warn"), true, "recovery is the warn tone");
    assert.equal(r.root.querySelectorAll("[data-role=recovery-card]").length, 1, "the card keeps the actions");
  });

  it("does not re-write the polite live region when the projected line is unchanged (36-WR-03)", () => {
    const r = renderer(false);
    chat(r);
    r.receive(turn("waiting"));
    const el = shown(r);
    const desc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "textContent")!;
    let writes = 0;
    Object.defineProperty(el, "textContent", {
      configurable: true,
      get: () => desc.get!.call(el) as string,
      set: (v: string) => { writes += 1; desc.set!.call(el, v); },
    });
    // Unrelated pushes recompute the same line.
    r.receiveFrame({ t: "session-meta", chatId: "c", bannerTitle: "demo-agent", usage: null, availableCommands: COMMANDS });
    r.receive(turn("waiting"));
    assert.equal(writes, 0, "unchanged text is not re-assigned");
    assert.equal(textOf(el), "Needs your answer above");
    r.receive(turn("cancelRequested"));
    assert.equal(writes, 1, "a real state change still writes once");
    assert.equal(el.textContent, "Cancelling…");
  });

  it("recovery beats a pending cancel; the single polite live region stays linked to the button", () => {
    const r = renderer(false);
    chat(r);
    r.receive(turn("cancelRequested"));
    assert.equal(shown(r).textContent, "Cancelling…");
    r.receive(RECOVERY);
    assert.equal(shown(r).textContent, "Context unavailable; choose recovery above", "recovery wins");

    const el = shown(r);
    assert.equal(el.getAttribute("aria-live"), "polite");
    assert.equal(el.getAttribute("role"), null, "no role=status on the state line");
    assert.equal(r.root.querySelectorAll(".composer-reason").length, 1, "one state line only");
    assert.ok(button(r).getAttribute("aria-describedby")?.split(/\s+/).includes(el.id),
      "Send/Stop still describes itself with the same node");
  });

  it("hides and empties when the reason clears, and leaves Send/Stop untouched", () => {
    const r = renderer(false);
    chat(r);
    hidden(r); // idle/ready

    // Running: no line; Stop is enabled and labelled exactly as before.
    r.receive(turn("running"));
    hidden(r);
    assert.equal(button(r).children[1].textContent, "Stop");
    assert.equal(button(r).disabled, false);
    // Cancelling: the line explains the disabled button.
    r.receive(turn("cancelRequested"));
    assert.equal(shown(r).textContent, "Cancelling…");
    assert.equal(button(r).children[1].textContent, "Cancelling…");
    assert.equal(button(r).disabled, true);
    // Back to idle/ready: no stale line, Send returns.
    r.receive(turn("idle"));
    hidden(r);
    assert.equal(button(r).children[1].textContent, "Send");
    assert.equal(button(r).disabled, false);
    assert.equal(reason(r)!.classList.contains("warn"), false, "warn tone clears with the reason");
  });
});

describe("round 3: composer reason link (item 6)", () => {
  const turn = (phase: string, ready = true) => ({ t: "turn", chatId: "c", phase, ready });
  const permission = {
    kind: "permission",
    interactionId: "p1",
    title: "Edit file",
    toolKind: "edit",
    rawInput: "{}",
    locations: [],
    options: [
      { optionId: "allow", name: "Allow once", kind: "allow_once" },
      { optionId: "reject", name: "Reject", kind: "reject" },
    ],
  };

  it("needs-answer is a button that scrolls the open card into view and focuses its first control", () => {
    const r = renderer(false);
    chat(r);
    r.receive({ t: "interactions", chatId: "c", interactions: [permission], settled: [], autoApprove: false });
    r.receive(turn("waiting"));
    const el = reason(r)!;
    assert.equal(el.hasAttribute("hidden"), false);
    const link = el.find((e) => e.tag === "button" && e.className.includes("composer-reason-link"));
    assert.ok(link, "the needs-answer line renders a button");
    assert.equal(textOf(link!), "Needs your answer above");
    const card = r.root.find((e) => e.classList.contains("permission-card"));
    assert.ok(card, "the pending permission card is mounted");
    const first = card!.find((e) => e.tag === "button" && e.textContent === "Allow once");
    assert.ok(first, "the card's first button exists");
    link!.click();
    assert.equal(r.document.activeElement, first, "activating the line focuses the card's first button");
    assert.ok(card!.scrollCalls.length >= 1, "the card is scrolled into view");
  });

  it("other reasons keep the plain text line", () => {
    const r = renderer(false);
    chat(r);
    r.receive(turn("cancelRequested"));
    const el = reason(r)!;
    assert.equal(textOf(el), "Cancelling…");
    assert.equal(el.find((e) => e.tag === "button"), undefined, "only needs-answer is a control");
  });
});
