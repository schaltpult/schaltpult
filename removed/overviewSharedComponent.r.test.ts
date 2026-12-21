// Extracted from ./overviewSharedComponent.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 47-02: the shared Running agents (overview) component mounts through the host
// adapter with no host globals, disposes idempotently, survives rename under a
// background snapshot, and coexists with the Agents component in one document
// (one activeElement, independent roots). Uses the shared fake DOM — never a
// private stub (AGENTS.md).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { CardSummary, OverviewIntent, OverviewSnapshot } from "../src/agentOverview/contract.js";
import { loadWebviewModule, minimalContext, type Element } from "./support/fakeDom.js";

type OverviewMount = {
  mountOverviewView(options: {
    root: Element;
    bridge: {
      post(intent: OverviewIntent): void;
      subscribe(listener: (snapshot: OverviewSnapshot) => void): () => void;
      ready(): void;
    };
  }): { view: { update(snapshot: OverviewSnapshot): void; dispose(): void }; dispose(): void };
};

const overviewMountModule = (ctx: ReturnType<typeof minimalContext>): OverviewMount =>
  loadWebviewModule(ctx.context, resolve(__dirname, "../src/webview/overviewMount.js")) as OverviewMount;

function card(chatId: string, extra: Partial<CardSummary> = {}): CardSummary {
  return {
    chatId,
    title: `Conversation ${chatId}`,
    agentDisplayName: "nobs",
    agentKey: "nobs",
    directoryLabel: "ws",
    directoryFull: "/home/buz/code/ws",
    primary: "working",
    unread: false,
    draft: false,
    permittedActions: ["rename", "cancel-turn", "stop-and-close"],
    ...extra,
  };
}

function snapshotOf(rev: number, cards: readonly CardSummary[], extra: Partial<OverviewSnapshot> = {}): OverviewSnapshot {
  return { overviewRev: rev, selection: { t: "none" }, cards, counts: { open: cards.length }, ...extra };
}

function overviewHarness() {
  const listeners: Array<(snapshot: OverviewSnapshot) => void> = [];
  const sent: OverviewIntent[] = [];
  let ready = 0;
  const bridge = {
    post: (intent: OverviewIntent) => { sent.push(intent); },
    subscribe: (listener: (snapshot: OverviewSnapshot) => void) => {
      listeners.push(listener);
      return () => { const at = listeners.indexOf(listener); if (at >= 0) listeners.splice(at, 1); };
    },
    ready: () => { ready += 1; },
  };
  return {
    listeners, sent, bridge,
    get ready() { return ready; },
    emit(snapshot: OverviewSnapshot): void { for (const listener of [...listeners]) listener(snapshot); },
  };
}

describe("overview shared component", () => {

  it("an open rename input keeps its value and focus across a background snapshot", () => {
    const ctx = minimalContext();
    const mount = overviewMountModule(ctx);
    const root = ctx.mountPoint("overview-mount");
    const h = overviewHarness();
    const mounted = mount.mountOverviewView({ root, bridge: h.bridge });
    mounted.view.update(snapshotOf(1, [card("a", { title: "Original" })]));

    const main = root.find((el) => el.classList.contains("card-main"))!;
    main.dispatch("keydown", { key: "F2" });
    const input = root.find((el) => el.classList.contains("card-rename"));
    assert.ok(input, "F2 opens the rename input");
    input!.value = "Half typed";
    input!.focus();

    mounted.view.update(snapshotOf(2, [card("a", { title: "Host updated", primary: "needs-input" })]));

    const still = root.find((el) => el.classList.contains("card-rename"));
    assert.equal(still, input, "the rename input keeps DOM identity");
    assert.equal(still!.value, "Half typed", "the typed value survives the background snapshot");
    assert.equal(ctx.document.activeElement, still, "focus stays in the rename input");
  });

  it("the component module is import-pure: no host API or module-scope listener", () => {
    const source = readFileSync(resolve(__dirname, "../../src/webview/overviewComponent.ts"), "utf8");
    assert.equal(source.includes("acquireVsCodeApi"), false);
    assert.equal(source.includes("window.addEventListener"), false);
    assert.equal(source.includes("document.getElementById"), false);
  });
});
