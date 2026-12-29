// Composer a11y: named composer and Stop control hint/keyshortcut.

import assert from "node:assert/strict";
import { renderer } from "./support/fakeDom.js";
import { composerButton as button, composerChat as chat, composerHelp as help, composerInput as input, composerReason as reason } from "./support/composerDom.js";

describe("U02: named composer (06.2-24)", () => {

  it("has the stable accessible name 'Message' independent of placeholder, title and chat", () => {
    const r = renderer(false);
    chat(r);
    assert.equal(input(r).getAttribute("aria-label"), "Message");
    // Placeholder churn: banner rename, slash hint, chat switch.
    r.receiveFrame({ t: "session-meta", chatId: "c", bannerTitle: "Other", usage: null, availableCommands: [] });
    assert.equal(input(r).getAttribute("aria-label"), "Message");
    const el = input(r);
    el.value = "/build ";
    el.dispatch("input"); // slash hint placeholder
    r.receiveFrame({ t: "view", view: "show-chat", chatId: "d", cwd: "/ws", bannerTitle: "", availableCommands: null });
    assert.equal(input(r).getAttribute("aria-label"), "Message");
  });

  it("associates persistent keyboard help via aria-describedby with the exact copy", () => {
    const r = renderer(false);
    chat(r);
    const h = help(r);
    assert.ok(h, "help element is mounted");
    assert.equal(
      h.textContent,
      "Enter to send; Shift+Enter for a new line; While the agent works, Alt+Enter does the opposite of Enter: send now or queue. Type / for commands and @ for files. Esc stops the running agent turn.",
    );
    const describedBy = input(r).getAttribute("aria-describedby");
    assert.ok(describedBy?.split(/\s+/).includes(h.id), `aria-describedby references the mounted help (got ${String(describedBy)})`);
  });
});

// 38-01 (UXR-06): the Stop affordance names its Escape shortcut and drops the
// hint when the label is Send/Cancelling…; recovery keeps title precedence.
describe("38-01: Stop control hint and keyshortcut", () => {
  const turn = (phase: string, ready = true) => ({ t: "turn", chatId: "c", phase, ready });
  const RECOVERY = {
    t: "recovery", chatId: "c", kind: "gone", agentName: "demo-agent", agentDisplayName: "demo-agent", cwd: "/ws",
  } as const;

  it("a running turn carries the Stop title and aria-keyshortcuts; idle drops both", () => {
    const r = renderer(false);
    chat(r);
    r.receive(turn("running"));
    assert.equal(button(r).getAttribute("title"), "Stop agent turn (Esc)");
    assert.equal(button(r).getAttribute("aria-keyshortcuts"), "Escape");
    r.receive(turn("idle"));
    assert.equal(button(r).getAttribute("title"), null);
    assert.equal(button(r).getAttribute("aria-keyshortcuts"), null);
  });

  it("recovery keeps the Context unavailable title and carries no keyshortcut", () => {
    const r = renderer(false);
    chat(r);
    r.receive(turn("running"));
    r.receive(RECOVERY);
    assert.equal(button(r).getAttribute("title"), "Context unavailable");
    assert.equal(button(r).getAttribute("aria-keyshortcuts"), null);
  });

  it("the cancelling label carries neither attribute", () => {
    const r = renderer(false);
    chat(r);
    r.receive(turn("cancelRequested"));
    assert.equal(button(r).getAttribute("title"), null);
    assert.equal(button(r).getAttribute("aria-keyshortcuts"), null);
  });
});
