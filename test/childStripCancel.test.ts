// 56-16 (SUB-08, UI-SPEC §10/§13.1): the browser strip's one destructive
// control carries the host-supplied inline confirmation. The fact is additive
// and optional — a native payload (no fact) keeps its shipped single-activation
// control; the browser payload reveals, sends exactly once, dismisses safely,
// and defers to the pending fact.
import assert from "node:assert/strict";
import { childStripConfirmation, childStripPatch, childStripView } from "./support/childViewFrame.js";
import { byClass, byRole, plain, renderer, type Element } from "./support/fakeDom.js";
import type { ChildFactsView } from "../src/wire/protocol/children.js";

const CHAT = "root-1";
const CHILD = "c1";

const CONFIRM = childStripConfirmation;

const DEFAULTS: Partial<ChildFactsView> = {
  designation: "Subagent · Researcher",
  breadcrumb: [{ label: "Root", chatId: CHAT }],
  pinnedNotice: "This subagent's work is assigned by Root.",
  cancelPermitted: true,
};

function view(patch: Partial<ChildFactsView> = {}) {
  return childStripView(CHAT, CHILD, { ...DEFAULTS, ...patch });
}

function patchView(patch: Partial<ChildFactsView> = {}) {
  return childStripPatch(CHAT, CHILD, { ...DEFAULTS, ...patch });
}

type Harness = ReturnType<typeof renderer>;

const cancels = (r: Harness) => r.sent.filter((m) => m.command === "child/cancel-work");

/** Browser activation: mount a child view carrying the additive fact. */
function browserStrip(patch: Partial<ChildFactsView> = {}): Harness {
  const r = renderer(false);
  r.receive(view({ cancelConfirmation: CONFIRM, ...patch }));
  return r;
}

function openConfirmation(r: Harness): void {
  const cancel = byRole(r.root, "child-cancel");
  assert.ok(cancel, "the granted browser strip renders the cancel control");
  cancel.click();
}

describe("child strip cancel confirmation (browser-supplied fact)", () => {
  it("first activation swaps the control for the host-copied confirmation and focuses the confirm button", () => {
    const r = browserStrip();
    assert.equal(byRole(r.root, "child-cancel")?.textContent, "Stop this subagent's work");
    openConfirmation(r);

    assert.equal(byRole(r.root, "child-cancel"), undefined, "the button and the confirmation are never both present");
    const box = byClass(r.root, "child-cancel-confirm");
    assert.ok(box, "the inline confirmation is attached");
    assert.equal(byClass(r.root, "child-cancel-confirm-text")?.textContent, CONFIRM.prompt);
    const stop = byClass(r.root, "child-cancel-confirm-stop");
    const keep = byClass(r.root, "child-cancel-confirm-keep");
    assert.equal(stop?.textContent, "Stop work");
    assert.equal(keep?.textContent, "Keep working");
    assert.equal(r.document.activeElement, stop, "the confirm control takes focus");
  });

  it("Stop work posts exactly one child/cancel-work and removes the confirmation; a second activation posts nothing", () => {
    const r = browserStrip();
    openConfirmation(r);
    const stop = byClass(r.root, "child-cancel-confirm-stop");
    assert.ok(stop);
    stop.click();

    assert.deepEqual(cancels(r).map(plain), [{ command: "child/cancel-work", chatId: CHAT, childId: CHILD }]);
    assert.equal(byClass(r.root, "child-cancel-confirm"), undefined, "the confirmation is removed");

    // A second activation of the same (now detached) control is inert.
    stop.click();
    byClass(r.root, "child-cancel-confirm-keep")?.click();
    assert.equal(cancels(r).length, 1);
  });

  it("Keep working dismisses, posts nothing, restores the button and returns focus to it", () => {
    const r = browserStrip();
    openConfirmation(r);
    const keep = byClass(r.root, "child-cancel-confirm-keep");
    assert.ok(keep);
    // A browser gives no focus to an element outside the document.
    let focusedInStrip: boolean | undefined;
    const Base = Object.getPrototypeOf(keep) as { focus(this: Element): void };
    const focus = Base.focus;
    Base.focus = function () { focusedInStrip = this.parentElement != null; focus.call(this); };
    try { keep.click(); } finally { Base.focus = focus; }
    assert.equal(focusedInStrip, true);

    assert.equal(byClass(r.root, "child-cancel-confirm"), undefined);
    const cancel = byRole(r.root, "child-cancel");
    assert.ok(cancel, "the single-activation control is restored");
    assert.equal(cancel.textContent, "Stop this subagent's work");
    assert.equal(r.document.activeElement, cancel);
    assert.equal(cancels(r).length, 0);
  });

  it("Escape inside the confirmation dismisses it without posting or bubbling a cancel", () => {
    const r = browserStrip();
    openConfirmation(r);
    const strip = byClass(r.root, "child-strip");
    assert.ok(strip);
    let bubbled = false;
    strip.addEventListener("keydown", () => { bubbled = true; });

    const stop = byClass(r.root, "child-cancel-confirm-stop");
    assert.ok(stop);
    stop.dispatchBubbling("keydown", { key: "Escape" });

    assert.equal(bubbled, false, "the strip consumes Escape first");
    assert.equal(byClass(r.root, "child-cancel-confirm"), undefined);
    assert.ok(byRole(r.root, "child-cancel"), "the button is back");
    assert.equal(cancels(r).length, 0);
  });

  it("cancelPending shows only Stopping…, removes the confirmation and hands focus to the timeline", () => {
    const r = browserStrip();
    openConfirmation(r);
    const stop = byClass(r.root, "child-cancel-confirm-stop");
    assert.ok(stop);
    stop.focus();

    r.receive(patchView({ cancelPending: true }));

    assert.equal(byRole(r.root, "child-cancel"), undefined);
    assert.equal(byClass(r.root, "child-cancel-confirm"), undefined);
    assert.equal(byRole(r.root, "child-cancelling")?.textContent, "Stopping…");
    assert.equal(r.document.activeElement, byRole(r.root, "timeline"), "a removed focused control falls back to the timeline");
  });

  it("pending clears with a grant: the button returns exactly once; without the grant nothing renders", () => {
    const r = browserStrip();
    const cancel = byRole(r.root, "child-cancel");
    assert.ok(cancel);
    cancel.click();
    byClass(r.root, "child-cancel-confirm-stop")?.click();

    r.receive(patchView({ cancelPermitted: true, cancelPending: true }));
    r.receive(patchView({ cancelPermitted: true, cancelPending: false }));
    assert.equal(r.root.querySelectorAll("[data-role='child-cancel']").length, 1);
    assert.equal(byClass(r.root, "child-cancel-confirm"), undefined);

    openConfirmation(r);
    r.receive(patchView({ cancelPermitted: false, cancelPending: true }));
    r.receive(patchView({ cancelPermitted: false, cancelPending: false }));
    assert.equal(byRole(r.root, "child-cancel"), undefined);
    assert.equal(byClass(r.root, "child-cancel-confirm"), undefined);
  });

  it("a failed synchronous send (host error notice for this child) returns the cancel control for a retry", () => {
    const r = browserStrip();
    openConfirmation(r);
    byClass(r.root, "child-cancel-confirm-stop")?.click();
    assert.equal(byRole(r.root, "child-cancel"), undefined, "awaiting the host's pending fact");

    // No pending fact follows a send failure; the host's error notice ends the episode.
    r.receive({ t: "notice", code: "child.cancel-send-failed", chatId: CHAT, childId: CHILD, tone: "error", text: "Could not request cancellation." });
    assert.ok(byRole(r.root, "child-cancel"), "the control returns");

    openConfirmation(r);
    byClass(r.root, "child-cancel-confirm-stop")?.click();
    assert.equal(cancels(r).length, 2, "the retry sends again");
  });

  it("an error notice for another child does not release a confirmed cancel", () => {
    const r = browserStrip();
    openConfirmation(r);
    byClass(r.root, "child-cancel-confirm-stop")?.click();
    r.receive({ t: "notice", code: "child.cancel-send-failed", chatId: CHAT, childId: "other", tone: "error", text: "Could not request cancellation." });
    assert.equal(byRole(r.root, "child-cancel"), undefined);
  });

  it("a native payload (no confirmation fact) keeps the shipped single-activation cancel", () => {
    const r = renderer(false);
    r.receive(view({ cancelPermitted: true, cancelPending: false }));

    const cancel = byRole(r.root, "child-cancel");
    assert.ok(cancel);
    cancel.click();

    assert.equal(byClass(r.root, "child-cancel-confirm"), undefined, "the native strip never renders a confirmation");
    assert.equal(cancels(r).length, 1);
  });

  it("a child-facts patch that removes the fact closes an open confirmation and restores the native control in the same pass", () => {
    const r = browserStrip();
    openConfirmation(r);

    r.receive(patchView());

    assert.equal(byClass(r.root, "child-cancel-confirm"), undefined);
    assert.ok(byRole(r.root, "child-cancel"), "the single-activation button is restored");
    const cancel = byRole(r.root, "child-cancel");
    assert.ok(cancel);
    cancel.click();
    assert.equal(cancels(r).length, 1, "the restored control posts on a single activation");
  });

  it("a mid-view confirmation-copy change patches the open box in place", () => {
    const r = browserStrip();
    openConfirmation(r);
    const next = { prompt: "Stop this subagent now?", confirm: "Stop it", keep: "Not now" };

    r.receive(patchView({ cancelConfirmation: next }));

    assert.equal(byClass(r.root, "child-cancel-confirm-text")?.textContent, next.prompt);
    assert.equal(byClass(r.root, "child-cancel-confirm-stop")?.textContent, next.confirm);
    assert.equal(byClass(r.root, "child-cancel-confirm-keep")?.textContent, next.keep);
    assert.equal(byClass(r.root, "child-cancel-confirm")?.parent, byClass(r.root, "child-strip"), "the open box stays attached");
  });
});
