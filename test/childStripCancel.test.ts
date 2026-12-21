// 56-16 (SUB-08, UI-SPEC §10/§13.1): the browser strip's one destructive
// control carries the host-supplied inline confirmation. The fact is additive
// and optional — a native payload (no fact) keeps its shipped single-activation
// control; the browser payload reveals, sends exactly once, dismisses safely,
// and defers to the pending fact.
import assert from "node:assert/strict";
import { renderer } from "./support/fakeDom.js";

const CHAT = "root-1";
const CHILD = "c1";

const CONFIRM = {
  prompt: "Stop this subagent's current work?",
  confirm: "Cancel work",
  keep: "Keep waiting",
};

type Facts = {
  designation: string;
  breadcrumb: { label: string; chatId: string; childId?: string }[];
  pinnedNotice: string;
  cancelPermitted: boolean;
  cancelPending: boolean;
  historical: boolean;
  usage: null;
  usageHistorical: boolean;
  dirs: Record<string, never>;
  cancelConfirmation?: typeof CONFIRM;
};

function facts(patch: Partial<Facts> = {}): Facts {
  return {
    designation: "Subagent · Researcher",
    breadcrumb: [{ label: "Root", chatId: CHAT }],
    pinnedNotice: "This subagent's work is assigned by Root.",
    cancelPermitted: true,
    cancelPending: false,
    historical: false,
    usage: null,
    usageHistorical: false,
    dirs: {},
    ...patch,
  };
}

type View = { t: "view"; view: "show-child"; chatId: string; childId: string; cwd: string; draft: null } & Facts;

function view(patch: Partial<Facts> = {}): View {
  return { t: "view", view: "show-child", chatId: CHAT, childId: CHILD, cwd: "/ws", draft: null, ...facts(patch) };
}

function patchView(patch: Partial<Facts> = {}) {
  return { t: "child-facts", chatId: CHAT, childId: CHILD, ...facts(patch) };
}

type Harness = ReturnType<typeof renderer>;

const byRole = (r: Harness, role: string) => r.root.querySelector(`[data-role='${role}']`);
const byClass = (r: Harness, cls: string) => r.root.querySelector(`.${cls}`);
const cancels = (r: Harness) => r.sent.filter((m) => m.command === "child/cancel-work");
const plain = (m: Record<string, unknown>) => JSON.parse(JSON.stringify(m)) as Record<string, unknown>;

/** Browser activation: mount a child view carrying the additive fact. */
function browserStrip(patch: Partial<Facts> = {}): Harness {
  const r = renderer(false);
  r.receive(view({ cancelConfirmation: CONFIRM, ...patch }));
  return r;
}

function openConfirmation(r: Harness): void {
  const cancel = byRole(r, "child-cancel");
  assert.ok(cancel, "the granted browser strip renders the cancel control");
  cancel.click();
}

describe("child strip cancel confirmation (browser-supplied fact)", () => {
  it("first activation swaps the control for the host-copied confirmation and focuses the confirm button", () => {
    const r = browserStrip();
    assert.equal(byRole(r, "child-cancel")?.textContent, "Cancel current work");
    openConfirmation(r);

    assert.equal(byRole(r, "child-cancel"), undefined, "the button and the confirmation are never both present");
    const box = byClass(r, "child-cancel-confirm");
    assert.ok(box, "the inline confirmation is attached");
    assert.equal(byClass(r, "child-cancel-confirm-text")?.textContent, CONFIRM.prompt);
    const stop = byClass(r, "child-cancel-confirm-stop");
    const keep = byClass(r, "child-cancel-confirm-keep");
    assert.equal(stop?.textContent, "Cancel work");
    assert.equal(keep?.textContent, "Keep waiting");
    assert.equal(r.document.activeElement, stop, "the confirm control takes focus");
  });

  it("Cancel work posts exactly one child/cancel-work and removes the confirmation; a second activation posts nothing", () => {
    const r = browserStrip();
    openConfirmation(r);
    const stop = byClass(r, "child-cancel-confirm-stop");
    assert.ok(stop);
    stop.click();

    assert.deepEqual(cancels(r).map(plain), [{ command: "child/cancel-work", chatId: CHAT, childId: CHILD }]);
    assert.equal(byClass(r, "child-cancel-confirm"), undefined, "the confirmation is removed");

    // A second activation of the same (now detached) control is inert.
    stop.click();
    byClass(r, "child-cancel-confirm-keep")?.click();
    assert.equal(cancels(r).length, 1);
  });

  it("Keep waiting dismisses, posts nothing, restores the button and returns focus to it", () => {
    const r = browserStrip();
    openConfirmation(r);
    const keep = byClass(r, "child-cancel-confirm-keep");
    assert.ok(keep);
    keep.click();

    assert.equal(byClass(r, "child-cancel-confirm"), undefined);
    const cancel = byRole(r, "child-cancel");
    assert.ok(cancel, "the single-activation control is restored");
    assert.equal(cancel.textContent, "Cancel current work");
    assert.equal(r.document.activeElement, cancel);
    assert.equal(cancels(r).length, 0);
  });

  it("Escape inside the confirmation dismisses it without posting or bubbling a cancel", () => {
    const r = browserStrip();
    openConfirmation(r);
    const strip = byClass(r, "child-strip");
    assert.ok(strip);
    let bubbled = false;
    strip.addEventListener("keydown", () => { bubbled = true; });

    const stop = byClass(r, "child-cancel-confirm-stop");
    assert.ok(stop);
    stop.dispatchBubbling("keydown", { key: "Escape" });

    assert.equal(bubbled, false, "the strip consumes Escape first");
    assert.equal(byClass(r, "child-cancel-confirm"), undefined);
    assert.ok(byRole(r, "child-cancel"), "the button is back");
    assert.equal(cancels(r).length, 0);
  });

  it("cancelPending shows only Cancelling…, removes the confirmation and hands focus to the timeline", () => {
    const r = browserStrip();
    openConfirmation(r);
    const stop = byClass(r, "child-cancel-confirm-stop");
    assert.ok(stop);
    stop.focus();

    r.receive(patchView({ cancelPending: true }));

    assert.equal(byRole(r, "child-cancel"), undefined);
    assert.equal(byClass(r, "child-cancel-confirm"), undefined);
    assert.equal(byRole(r, "child-cancelling")?.textContent, "Cancelling…");
    assert.equal(r.document.activeElement, byRole(r, "timeline"), "a removed focused control falls back to the timeline");
  });

  it("a focused cancel button removed by the pending fact also falls back to the timeline", () => {
    const r = browserStrip();
    const cancel = byRole(r, "child-cancel");
    assert.ok(cancel);
    cancel.focus();

    r.receive(patchView({ cancelPending: true }));

    assert.equal(byRole(r, "child-cancel"), undefined);
    assert.equal(r.document.activeElement, byRole(r, "timeline"));
  });

  it("pending clears with a grant: the button returns exactly once; without the grant nothing renders", () => {
    const r = browserStrip();
    const cancel = byRole(r, "child-cancel");
    assert.ok(cancel);
    cancel.click();
    byClass(r, "child-cancel-confirm-stop")?.click();

    r.receive(patchView({ cancelPermitted: true, cancelPending: true }));
    r.receive(patchView({ cancelPermitted: true, cancelPending: false }));
    assert.equal(r.root.querySelectorAll("[data-role='child-cancel']").length, 1);
    assert.equal(byClass(r, "child-cancel-confirm"), undefined);

    openConfirmation(r);
    r.receive(patchView({ cancelPermitted: false, cancelPending: true }));
    r.receive(patchView({ cancelPermitted: false, cancelPending: false }));
    assert.equal(byRole(r, "child-cancel"), undefined);
    assert.equal(byClass(r, "child-cancel-confirm"), undefined);
  });

  it("a failed synchronous send (host error notice for this child) returns the cancel control for a retry", () => {
    const r = browserStrip();
    openConfirmation(r);
    byClass(r, "child-cancel-confirm-stop")?.click();
    assert.equal(byRole(r, "child-cancel"), undefined, "awaiting the host's pending fact");

    // No pending fact follows a send failure; the host's error notice ends the episode.
    r.receive({ t: "notice", code: "child.cancel-send-failed", chatId: CHAT, childId: CHILD, tone: "error", text: "Could not request cancellation." });
    assert.ok(byRole(r, "child-cancel"), "the control returns");

    openConfirmation(r);
    byClass(r, "child-cancel-confirm-stop")?.click();
    assert.equal(cancels(r).length, 2, "the retry sends again");
  });

  it("an error notice for another child does not release a confirmed cancel", () => {
    const r = browserStrip();
    openConfirmation(r);
    byClass(r, "child-cancel-confirm-stop")?.click();
    r.receive({ t: "notice", code: "child.cancel-send-failed", chatId: CHAT, childId: "other", tone: "error", text: "Could not request cancellation." });
    assert.equal(byRole(r, "child-cancel"), undefined);
  });

  it("a native payload (no confirmation fact) keeps the shipped single-activation cancel", () => {
    const r = renderer(false);
    r.receive(view({ cancelPermitted: true, cancelPending: false }));

    const cancel = byRole(r, "child-cancel");
    assert.ok(cancel);
    cancel.click();

    assert.equal(byClass(r, "child-cancel-confirm"), undefined, "the native strip never renders a confirmation");
    assert.equal(cancels(r).length, 1);
  });

  it("a child-facts patch that removes the fact closes an open confirmation and restores the native control in the same pass", () => {
    const r = browserStrip();
    openConfirmation(r);

    r.receive(patchView());

    assert.equal(byClass(r, "child-cancel-confirm"), undefined);
    assert.ok(byRole(r, "child-cancel"), "the single-activation button is restored");
    const cancel = byRole(r, "child-cancel");
    assert.ok(cancel);
    cancel.click();
    assert.equal(cancels(r).length, 1, "the restored control posts on a single activation");
  });

  it("a confirmation is never rendered while the grant is withheld", () => {
    const r = browserStrip({ cancelPermitted: false });
    assert.equal(byRole(r, "child-cancel"), undefined);
    assert.equal(byClass(r, "child-cancel-confirm"), undefined);
  });

  it("a mid-view confirmation-copy change patches the open box in place", () => {
    const r = browserStrip();
    openConfirmation(r);
    const next = { prompt: "Stop this subagent now?", confirm: "Stop it", keep: "Not now" };

    r.receive(patchView({ cancelConfirmation: next }));

    assert.equal(byClass(r, "child-cancel-confirm-text")?.textContent, next.prompt);
    assert.equal(byClass(r, "child-cancel-confirm-stop")?.textContent, next.confirm);
    assert.equal(byClass(r, "child-cancel-confirm-keep")?.textContent, next.keep);
    assert.equal(byClass(r, "child-cancel-confirm")?.parent, byClass(r, "child-strip"), "the open box stays attached");
  });
});
