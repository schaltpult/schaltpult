// F36: a same-chat show-chat rebuild keeps the options view, but the panel
// must not stay open against the detached old shell DOM.

import assert from "node:assert/strict";
import { renderer, type Element as FakeElement } from "./support/fakeDom.js";

const OPTIONS = {
  source: "configOptions",
  options: [{
    id: "mode", name: "Mode", category: "mode", currentValue: "a",
    values: [{ value: "a", label: "Ask" }, { value: "b", label: "Build" }],
  }],
};

function chat(r: ReturnType<typeof renderer>, chatId = "c"): void {
  r.receive({
    t: "view", view: "show-chat", chatId, cwd: "/ws", bannerTitle: "demo-agent",
    sessionOptions: OPTIONS,
  });
}

const timelineOf = (r: ReturnType<typeof renderer>): FakeElement =>
  r.root.find((e) => e.dataset.role === "timeline")!;
const panelOf = (r: ReturnType<typeof renderer>): FakeElement | undefined =>
  r.root.find((e) => e.dataset.role === "options-panel");
const openerOf = (r: ReturnType<typeof renderer>): FakeElement =>
  r.root.find((e) => e.dataset.role === "options-opener")!;

describe("options panel across shell rebuilds (F36)", () => {
  it("same-chat rebuild detaches the open panel, keeps the timeline visible and reopens", () => {
    const r = renderer(false);
    chat(r);
    openerOf(r).click();
    assert.ok(panelOf(r), "panel open");
    assert.equal(timelineOf(r).style.display, "none", "timeline hidden while the panel is open");
    const mark = r.sent.length;

    chat(r);
    assert.equal(panelOf(r), undefined, "the rebuilt shell shows no panel");
    assert.notEqual(timelineOf(r).style.display, "none", "timeline visible after the rebuild");
    assert.ok(
      r.sent.slice(mark).some((m) => m.command === "chat/popup-state" && m.open === false),
      "the rebuild retires the popup Escape key",
    );

    openerOf(r).click();
    assert.ok(panelOf(r)?.isConnected, "options open again after the rebuild");
    assert.equal(timelineOf(r).style.display, "none", "timeline hidden while the reopened panel shows");
  });

  it("another chat rebuild shows its timeline and opens its own options panel", () => {
    const r = renderer(false);
    chat(r, "c");
    openerOf(r).click();
    const mark = r.sent.length;
    chat(r, "d");
    assert.equal(panelOf(r), undefined, "switching chats shows no panel");
    assert.notEqual(timelineOf(r).style.display, "none", "timeline visible for the other chat");
    assert.ok(
      r.sent.slice(mark).some((m) => m.command === "chat/popup-state" && m.open === false && m.chatId === "d"),
      "the popup Escape key is retired for the chat the host now displays",
    );
    openerOf(r).click();
    assert.ok(panelOf(r)?.isConnected, "the other chat's options open");
    assert.equal(timelineOf(r).style.display, "none");
  });
});
