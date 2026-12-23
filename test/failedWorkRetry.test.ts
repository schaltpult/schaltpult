// V9 P: the web app's Retry action on an uncertain failed-work row. The button
// exists only when the host gates the chat (live, ACP v2, established), is
// inserted beside Recover/Discard, is single-winner, and the row leaves only
// when the host reports the accepted resend.

import assert from "node:assert/strict";
import { couldntRetry, RETRIED_SENTENCE } from "../src/presentation/failedWorkCopy.js";
import {
  createFailedWorkView,
  type FailedWorkRow,
  type FailedWorkView,
  type RetryTarget,
} from "../src/webapp/failedWorkView.js";
import { minimalContext, type Element as FakeElement } from "./support/fakeDom.js";

const row = (itemId: string, extra: Partial<FailedWorkRow> = {}): FailedWorkRow => ({
  itemId,
  sequence: 1,
  text: "line one",
  attachments: [],
  outcome: "failed",
  ...extra,
});

type Harness = {
  list: FakeElement;
  status: FakeElement;
  view: FailedWorkView;
  retried: RetryTarget[];
  backup: unknown;
};

function harness(): Harness {
  const env = minimalContext();
  const doc = env.context.document as { createElement(tag: string): FakeElement };
  const section = doc.createElement("section");
  const list = doc.createElement("ul");
  const overflow = doc.createElement("p");
  const status = doc.createElement("p");
  const fallback = doc.createElement("button");
  section.append(list, overflow);
  const holder = globalThis as { document?: unknown };
  const backup = holder.document;
  holder.document = env.context.document;
  let minted = 0;
  const retried: RetryTarget[] = [];
  const view = createFailedWorkView({
    section: section as unknown as HTMLElement,
    list: list as unknown as HTMLElement,
    overflow: overflow as unknown as HTMLElement,
    status: status as unknown as HTMLElement,
    mintId: () => `rec-${++minted}`,
    isLive: () => true,
    onRecover: () => {},
    onDiscard: () => {},
    onRetry: (target) => retried.push(target),
    focusFallback: () => fallback as unknown as HTMLElement,
  });
  return { list, status, view, retried, backup };
}

function withHarness(run: (h: Harness) => void): void {
  const h = harness();
  try {
    run(h);
  } finally {
    h.view.clear();
    (globalThis as { document?: unknown }).document = h.backup;
  }
}

const rowEl = (h: Harness, index = 0): FakeElement => h.list.children[index]!;
const retryOf = (h: Harness, index = 0): FakeElement | null =>
  rowEl(h, index).querySelector(".failed-work-retry") ?? null;

describe("failed-work Retry (V9)", () => {
  it("offers Retry only for an uncertain row and only under the host gate", () => withHarness((h) => {
    h.view.render("c1", [
      row("failed-1", { sequence: 1, outcome: "failed" }),
      row("failed-2", { sequence: 2, outcome: "uncertain" }),
    ], { retry: true });
    assert.equal(retryOf(h, 0), null, "a definite failure is never retryable");
    const retry = retryOf(h, 1);
    assert.ok(retry, "an uncertain row carries Retry");
    assert.equal(retry!.textContent, "Retry");
    assert.equal(retry!.getAttribute("aria-label"), "Retry failed message 2 of 2");
    const actions = retry!.parent!;
    const classes = actions.children.map((child) => child.className);
    assert.deepEqual(classes, ["failed-work-detail", "failed-work-recover", "failed-work-retry", "failed-work-discard"]);
  }));

  it("renders no Retry DOM without the host gate (v1 frame)", () => withHarness((h) => {
    h.view.render("c1", [row("failed-1", { outcome: "uncertain" })]);
    assert.equal(retryOf(h), null);
  }));

  it("emits one retry intent with a minted recovery id and keeps the row busy", () => withHarness((h) => {
    h.view.render("c1", [row("failed-1", { outcome: "uncertain" })], { retry: true });
    const retry = retryOf(h)!;
    retry.click();
    retry.click();
    assert.deepEqual(h.retried, [{ chatId: "c1", itemId: "failed-1", recoveryId: "rec-1" }]);
    assert.equal(rowEl(h).getAttribute("aria-busy"), "true");
    assert.equal(retry.getAttribute("aria-disabled"), "true");
  }));

  it("keeps the row with the new reason when the host reports a failed retry", () => withHarness((h) => {
    h.view.render("c1", [row("failed-1", { outcome: "uncertain" })], { retry: true });
    retryOf(h)!.click();
    h.view.retryFailed("failed-1", "the conversation is not connected over ACP v2");
    assert.equal(h.list.children.length, 1, "the row stays");
    assert.equal(rowEl(h).getAttribute("aria-busy"), null);
    assert.equal(h.status.textContent, couldntRetry("the conversation is not connected over ACP v2"));
  }));

  it("drops the row and announces only after an accepted retry", () => withHarness((h) => {
    h.view.render("c1", [row("failed-1", { outcome: "uncertain" })], { retry: true });
    retryOf(h)!.click();
    h.view.applyOutcome({ kind: "retried", itemId: "failed-1" });
    assert.equal(h.list.children.length, 0);
    assert.equal(h.status.textContent, RETRIED_SENTENCE);
  }));
});

describe("failed-work Retry pending next row (queue-steer §6.3)", () => {
  it("keeps the row and clears busy when the retry becomes a pending next row", () => withHarness((h) => {
    h.view.render("c1", [row("failed-1", { outcome: "uncertain" })], { retry: true });
    retryOf(h)!.click();
    assert.equal(rowEl(h).getAttribute("aria-busy"), "true");
    h.view.applyOutcome({ kind: "pending", itemId: "failed-1" });
    assert.equal(h.list.children.length, 1, "the failed row is not released before insertion");
    assert.equal(rowEl(h).getAttribute("aria-busy"), null, "the pending answer ends the retry round trip");
    assert.equal(rowEl(h).getAttribute("aria-disabled"), null);
  }));
});
