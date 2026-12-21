// 06.2-24 Task 2 (R03/A06): switch-safe composer/slash lifecycle through the
// shared fakeDom harness running the compiled production renderer — lossless
// switching with zero RPCs, disposal/late-event inertness (T-06.2-39), keyed
// focus restoration only for user activation, and strip-free switching (06.3-09).

import assert from "node:assert/strict";
import { renderer, type Element as FakeElement } from "./support/fakeDom.js";

function showChat(r: ReturnType<typeof renderer>, chatId: string, extra: Record<string, unknown> = {}): void {
  r.receive({ t: "view", view: "show-chat", chatId, cwd: "/ws", bannerTitle: "demo-agent", availableCommands: null, ...extra });
}


function input(r: ReturnType<typeof renderer>): FakeElement {
  const el = r.root.find((e) => e.dataset.role === "composer-input");
  assert.ok(el, "composer input mounted");
  return el!;
}

describe("R03/A06: switch-safe composer/slash lifecycle (06.2-24)", () => {
  it("rapid A→B→A switching restores each chat's draft with zero chat RPCs", () => {
    const r = renderer(false);
    showChat(r, "a", { draft: "draft-a" });
    const before = r.sent.length;
    // 06.3-09: switching is host-driven (overview card / palette).
    showChat(r, "b", { draft: "draft-b" });
    showChat(r, "a", { draft: "draft-a" });
    assert.equal(input(r).value, "draft-a", "A's draft restored verbatim");
    // Renderer-side switching costs exactly the focus intent (+anchor report);
    // never a session RPC, send, or cancel from the switch itself.
    const commands = r.sent.slice(before).map((m) => (m as { command?: string }).command);
    for (const c of commands) {
      assert.ok(c === "chat/anchor" || c === "chat/popup-state" || c === "webview/ready",
        `unexpected renderer intent during switching: ${String(c)}`);
    }
  });

  it("old composer controls are inert after switching (no send/cancel for either chat)", () => {
    const r = renderer(false);
    showChat(r, "a", { draft: "stale" });
    const oldInput = input(r);
    const oldBtn = r.root.find((e) => e.dataset.role === "composer-btn")!;
    oldInput.focus();
    showChat(r, "b", { draft: "" });
    const sentBefore = r.sent.length;
    oldInput.value = "late";
    oldInput.dispatch("input");
    oldInput.dispatch("keydown", { key: "Enter" });
    oldBtn.dispatch("click");
    assert.deepEqual(r.sent.slice(sentBefore), [], "disposed controls emit no prompt/draft intent");
  });

  it("an open slash popup dies with the switch: host key synced, old rows inert", () => {
    const r = renderer(false);
    showChat(r, "a", { availableCommands: [{ name: "build", description: "Build it", inputHint: "t" }] });
    const el = input(r);
    el.value = "/b";
    el.dispatch("input");
    assert.ok(r.root.find((e) => e.dataset.role === "slash-popup"), "popup open in A");
    const row = r.root.find((e) => e.classList.contains("slash-opt"))!;
    showChat(r, "b");
    // CROSS-03: the host schaltpult.popupOpen key cannot go stale across the switch.
    assert.ok(r.sent.some((m) => m.command === "chat/popup-state" && m.open === false));
    assert.equal(r.root.find((e) => e.dataset.role === "slash-popup"), undefined, "popup removed with A's view");
    const sentBefore = r.sent.length;
    row.dispatch("click"); // late completion from the retired popup
    assert.deepEqual(r.sent.slice(sentBefore), [], "retired popup rows emit no draft/send intent");
  });

  it("host-initiated switching steals no focus (no unsolicited composer focus)", () => {
    const r = renderer(false);
    showChat(r, "a");
    input(r).focus();
    // A background/crash-driven switch arrives with no user activation.
    showChat(r, "b");
    assert.notEqual(r.document.activeElement ?? null, input(r),
      "non-activated switching must not focus the new composer");
  });

  it("same-chat session-meta retains the focused textarea element (no re-creation)", () => {
    const r = renderer(false);
    showChat(r, "a");
    const el = input(r);
    el.focus();
    r.receive({ t: "session-meta", chatId: "a", bannerTitle: "renamed", usage: { used: 1, size: 10 } } as never);
    assert.strictEqual(input(r), el, "the logical control is updated in place");
    assert.equal(r.document.activeElement, el, "focus survives the metadata push");
  });

  it("webview recreation remounts a working composer (fresh slash lifecycle)", () => {
    const first = renderer(false, { composerHeight: 210 });
    showChat(first, "a");
    // A fresh webview (reload) with the same persisted state.
    const second = renderer(false, { composerHeight: 210 });
    showChat(second, "a", { availableCommands: [{ name: "build", description: "Build it" }] });
    const el = second.root.find((e) => e.dataset.role === "composer-input")!;
    el.value = "/b";
    el.dispatch("input");
    assert.ok(second.root.find((e) => e.dataset.role === "slash-popup"), "popup mounts in the recreated webview");
    el.dispatch("keydown", { key: "Escape" });
    assert.equal(second.root.find((e) => e.dataset.role === "slash-popup"), undefined);
    assert.equal(second.sent.some((m) => m.command === "chat/cancel-turn"), false);
  });
});
