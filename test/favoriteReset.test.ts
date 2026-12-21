// 4B: option and favorite write failures are field-scoped host messages. The
// bar shows the sentence and the picker carries its marker; the options panel
// has no error line of its own. Host clears arrive as message/clear frames.

import assert from "node:assert/strict";
import { renderer, type Element as FakeElement } from "./support/fakeDom.js";
import { barEntries, barLine, barMarkers } from "./support/messageBarDom.js";
import { createMessageCenter } from "../src/messages/messageCenter.js";
import {
  clearFieldFailures,
  favoriteFailure,
  optionFailure,
  raiseFieldFailure,
} from "../src/messages/optionFailures.js";

const MODEL_VIEW_OPTIONS = {
  source: "configOptions",
  options: [
    {
      id: "model", name: "Model", category: "model", currentValue: "m0",
      values: [
        { value: "m0", label: "Model 0" },
        { value: "m1", label: "Model 1" },
      ],
    },
  ],
};

function showChat(r: ReturnType<typeof renderer>, chatId: string): void {
  r.receive({
    t: "view", view: "show-chat", chatId, cwd: "/ws", bannerTitle: "demo-agent",
    sessionOptions: MODEL_VIEW_OPTIONS,
  });
}

function panelOf(r: ReturnType<typeof renderer>): FakeElement | undefined {
  return r.root.find((e) => e.dataset.role === "options-panel");
}

function openPanel(r: ReturnType<typeof renderer>): FakeElement {
  r.root.find((e) => e.dataset.role === "options-opener")!.click();
  const panel = panelOf(r);
  assert.ok(panel, "options panel open");
  return panel!;
}

/** The host's center, publishing straight into the renderer. */
function hostFor(r: ReturnType<typeof renderer>) {
  return createMessageCenter({
    now: () => 1000,
    dismissals: { has: () => false, add: () => undefined },
    publish: (frame) => { r.receive(frame); },
  });
}

describe("4B: option and favorite failures in the bar, markers on the picker", () => {
  it("shows the favorite failure as a bar entry and a panel marker, never a panel line", () => {
    const r = renderer(false);
    showChat(r, "c");
    openPanel(r);
    const host = hostFor(r);
    raiseFieldFailure(host, favoriteFailure("c", "model", "disk full"));

    assert.equal(barLine(r.root)?.text, "Favorite not saved: disk full");
    assert.deepEqual(barEntries(r.root), ["Model picker · Favorite not saved: disk full"]);
    const row = panelOf(r)!.find((e) => e.dataset.configId === "model" && e.classList.contains("picker"))!;
    const marker = barMarkers(r.root)[0]!;
    assert.equal(marker.parent, row, "the marker sits in the panel's picker row");
    assert.equal(marker.previousElementSibling?.classList.contains("picker-current"), true);
    assert.equal(panelOf(r)!.querySelector(".opt-error"), undefined, "the panel has no error line");
    assert.equal(panelOf(r)!.find((e) => e.textContent.includes("Favorite not saved")), undefined);
  });

  it("the host's clear frame drops the entry and both marker placements", () => {
    const r = renderer(false);
    showChat(r, "c");
    openPanel(r);
    const host = hostFor(r);
    raiseFieldFailure(host, favoriteFailure("c", "model", "disk full"));
    assert.equal(barMarkers(r.root).length, 1);

    clearFieldFailures(host, "c");
    assert.equal(barLine(r.root), undefined);
    assert.equal(barMarkers(r.root).length, 0);
    assert.equal(panelOf(r)!.querySelector(".opt-error"), undefined);
  });

  it("an option failure keeps the rollback and shows the sentence only in the bar", () => {
    const r = renderer(false);
    showChat(r, "c");
    openPanel(r);
    const host = hostFor(r);
    raiseFieldFailure(host, optionFailure("c", "model", "Model", "rejected by agent"));
    assert.equal(barLine(r.root)?.text, "Couldn't set Model: rejected by agent. Reverted.");
    assert.equal(barMarkers(r.root).length, 1);
    // The rollback frame still works; it no longer displays anything.
    r.receive({ t: "option-error", chatId: "c", optionName: "Model", reason: "rejected by agent" });
    assert.equal(barLine(r.root)?.text, "Couldn't set Model: rejected by agent. Reverted.");
    assert.equal(panelOf(r)!.querySelector(".opt-error"), undefined);
  });

  it("another chat's field message marks nothing on this chat's pickers", () => {
    const r = renderer(false);
    showChat(r, "c");
    openPanel(r);
    const host = hostFor(r);
    raiseFieldFailure(host, favoriteFailure("other", "model", "disk full"));
    assert.equal(barMarkers(r.root).length, 0);
    assert.equal(barLine(r.root), undefined);
  });
});
