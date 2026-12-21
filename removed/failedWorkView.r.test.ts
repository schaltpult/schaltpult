// Extracted from ./failedWorkView.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 51-07 (D-04/D-05, UI-SPEC §7/§8/§12/§13): the shell-owned `Failed to send`
// surface, proven through the shared fake DOM. Rows are chat-owned, patched in
// place by item id, and never leak an action, item or recovery id into the DOM.
// Every string asserted here is the exact UI-SPEC §13 copy.

import assert from "node:assert/strict";
import { resolve } from "node:path";
import { STANDALONE_STYLESHEET } from "../src/webview/standaloneStyles.js";
import {
  createFailedWorkView,
  type DiscardTarget,
  type FailedWorkRow,
  type FailedWorkView,
  type RecoverTarget,
} from "../src/webapp/failedWorkView.js";
import { loadWebviewModule, minimalContext, serializeTree, type Element as FakeElement } from "./support/fakeDom.js";

const row = (itemId: string, extra: Partial<FailedWorkRow> = {}): FailedWorkRow => ({
  itemId,
  sequence: 1,
  text: "line one",
  attachments: [],
  outcome: "failed",
  ...extra,
});

type EscapeRig = {
  open: boolean;
  handler: (() => boolean) | undefined;
  registerEscape(handler: () => boolean): () => void;
  release(): void;
  fire(): boolean;
};

function escapeRig(): EscapeRig {
  const rig: EscapeRig = {
    open: false,
    handler: undefined,
    registerEscape(handler) {
      rig.open = true;
      rig.handler = handler;
      return () => rig.release();
    },
    release() {
      rig.open = false;
      rig.handler = undefined;
    },
    fire() {
      return rig.handler === undefined ? false : rig.handler();
    },
  };
  return rig;
}

type Harness = {
  section: FakeElement;
  list: FakeElement;
  overflow: FakeElement;
  status: FakeElement;
  fallback: FakeElement;
  view: FailedWorkView;
  recovered: RecoverTarget[];
  discarded: DiscardTarget[];
  live: { value: boolean };
  escape: EscapeRig;
  documentBackup: unknown;
};

function harness(): Harness {
  const env = minimalContext();
  const doc = env.context.document as { createElement(tag: string): FakeElement };
  const section = doc.createElement("section");
  section.id = "failed-work";
  section.hidden = true;
  const list = doc.createElement("ul");
  list.id = "failed-work-list";
  const overflow = doc.createElement("p");
  overflow.hidden = true;
  const status = doc.createElement("p");
  const fallback = doc.createElement("button");
  fallback.id = "new-conversation";
  section.append(list, overflow);
  env.root.append(section, status, fallback);

  const holder = globalThis as { document?: unknown };
  const documentBackup = holder.document;
  holder.document = env.context.document;

  let minted = 0;
  const recovered: RecoverTarget[] = [];
  const discarded: DiscardTarget[] = [];
  const live = { value: true };
  const escape = escapeRig();
  const view = createFailedWorkView({
    section: section as unknown as HTMLElement,
    list: list as unknown as HTMLElement,
    overflow: overflow as unknown as HTMLElement,
    status: status as unknown as HTMLElement,
    mintId: () => `rec-${++minted}`,
    isLive: () => live.value,
    onRecover: (target) => recovered.push(target),
    onDiscard: (target) => discarded.push(target),
    registerEscape: (handler) => escape.registerEscape(handler),
    focusFallback: () => fallback as unknown as HTMLElement,
  });
  return { section, list, overflow, status, fallback, view, recovered, discarded, live, escape, documentBackup };
}

function withHarness(run: (h: Harness) => void): void {
  const h = harness();
  try {
    run(h);
  } finally {
    h.view.clear();
    (globalThis as { document?: unknown }).document = h.documentBackup;
  }
}

const items = (h: Harness): FakeElement[] => h.list.children;

type ShellLike = {
  regions: {
    chatBody: FakeElement;
    chatMount: FakeElement;
    failedWork: FakeElement;
    failedWorkList: FakeElement;
    failedWorkOverflow: FakeElement;
    failedWorkStatus: FakeElement;
  };
  dispose(): void;
};

function shell(): { root: FakeElement; shell: ShellLike } {
  const ctx = minimalContext();
  const { createShell } = loadWebviewModule(ctx.context, resolve(__dirname, "../src/webapp/shell.js")) as {
    createShell(args: { root: FakeElement; on: Record<string, never> }): ShellLike;
  };
  return { root: ctx.root, shell: createShell({ root: ctx.root, on: {} }) };
}

describe("failed-work view: discard and confirmation (51-07)", () => {

  it("never renders a forbidden word in the section", () => withHarness((h) => {
    h.view.render("c1", [
      row("failed-1", { text: "a\nb", attachments: [{ id: "a1", name: "a.png", kind: "image", size: 12000 }], reason: "agent refused" }),
      row("failed-2", { sequence: 2, outcome: "uncertain" }),
    ]);
    items(h)[0]!.querySelector(".failed-work-detail")!.click();
    h.view.openConflict("failed-2", "draft", 1);

    const tree = serializeTree(h.section);
    for (const word of ["Not sent", "retry", "try again", "replay", "resend"]) {
      assert.equal(tree.includes(word), false, `the section must not say ${word}`);
    }
  }));
});

describe("failed-work stylesheet (51-07)", () => {
  it("declares the list tokens and the section, row, narrow and forced-colors rules", () => {
    assert.ok(STANDALONE_STYLESHEET.includes("--shell-failed-list-max: 120px;"));
    assert.ok(STANDALONE_STYLESHEET.includes("--shell-failed-list-max-narrow: 360px;"));
    assert.ok(STANDALONE_STYLESHEET.includes("#failed-work-list"));
    assert.ok(STANDALONE_STYLESHEET.includes(".failed-work-row"));
    assert.ok(STANDALONE_STYLESHEET.includes("@media (max-width: 480px)"));
    assert.ok(STANDALONE_STYLESHEET.includes("min-height: 120px;"));
    assert.ok(STANDALONE_STYLESHEET.includes("@media (forced-colors: active)"));
    assert.ok(STANDALONE_STYLESHEET.includes(".failed-work-outcome { color: CanvasText; }"));
    assert.ok(STANDALONE_STYLESHEET.includes(".queue-item[data-state=\"delivering\"] .queue-item-state"));
  });
});
