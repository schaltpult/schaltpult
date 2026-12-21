// Extracted from ./toolRowDetails.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 54-03 Task 1/2: the shared tool row's copy state machine is host-outcome
// driven in the browser; truncated fields refuse copy; outcomes are scoped and
// keyed. Uses the SHARED fake DOM — never a private Element stub.
import assert from "node:assert/strict";
import { join } from "node:path";
import { findAll, loadWebviewModule, minimalContext, type Element } from "./support/fakeDom.js";

type Ctx = ReturnType<typeof minimalContext>;
type Outcome = "copied" | "missing" | "no-adapter" | "failed";

interface RowHandleShape {
  root: Element;
  update(item: Record<string, unknown>): void;
  setCopyOutcome(field: "input" | "output", outcome: Outcome): void;
  setDiffState(index: number, state: DiffState): void;
  dispose(): void;
}

type DiffState =
  | { state: "loading" }
  | { state: "ready"; oldText: string | null; newText: string; displayPath?: string }
  | { state: "refused"; reason: string };

interface HostShape {
  build(item: Record<string, unknown>): Element;
  update(id: string, item: Record<string, unknown>): boolean;
  copyOutcome(chatId: string, toolCallId: string, field: "input" | "output", outcome: Outcome): boolean;
  diffOutcome(chatId: string, toolCallId: string, diffIndex: number, state: DiffState): boolean;
  dispose(id: string): boolean;
  disposeAll(): void;
}

interface EnvShape {
  chatId(): string;
  scope(): string;
  prefs: unknown;
  emit(intent: Record<string, unknown>): void;
  hostConfirmedCopy?: boolean;
  enableDiffViewer?: boolean;
}

function load(ctx: Ctx): {
  mountToolRow: (item: Record<string, unknown>, env: EnvShape) => RowHandleShape;
  createToolRowHost: (env: EnvShape) => HostShape;
  ViewPreferences: new () => unknown;
  CAPTURED_PENDING_DEADLINE_MS: number;
} {
  const prefs = loadWebviewModule(ctx.context, join(__dirname, "../src/webview/viewPreferences.js")) as { ViewPreferences: new () => unknown };
  const mod = loadWebviewModule(ctx.context, join(__dirname, "../src/webview/toolRow.js")) as {
    mountToolRow: (item: Record<string, unknown>, env: EnvShape) => RowHandleShape;
    createToolRowHost: (env: EnvShape) => HostShape;
    CAPTURED_PENDING_DEADLINE_MS: number;
  };
  return { ...mod, ViewPreferences: prefs.ViewPreferences };
}

function rowEnv(ctx: Ctx, overrides: Partial<EnvShape> = {}): EnvShape & { sent: Record<string, unknown>[] } {
  const sent: Record<string, unknown>[] = [];
  return {
    chatId: () => "c1",
    scope: () => "root",
    prefs: new (load(ctx).ViewPreferences)(),
    emit(intent) { sent.push(intent); },
    hostConfirmedCopy: true,
    sent,
    ...overrides,
  };
}

function item(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "tool-1", toolCallId: "call_1", title: "Edit", kind: "edit", status: "done",
    html: "<p>done</p>",
    rawInputHtml: "{\"a\":1}", rawOutputHtml: "{\"b\":2}",
    ...overrides,
  };
}

describe("tool row copy state machine (54-03)", () => {

  it("truncated output uses its own title and keeps input copy enabled", () => {
    const ctx = minimalContext();
    const handle = load(ctx).mountToolRow(item({ rawOutputTruncated: true }), rowEnv(ctx));
    const copies = findAll(handle.root, "copy-btn");
    const out = copies.find(c => c.getAttribute("aria-label") === "Copy raw output");
    const input = copies.find(c => c.getAttribute("aria-label") === "Copy raw input");
    assert.equal(out!.disabled, true, "output disabled");
    assert.equal(out!.title, "Raw output was truncated at 100 KB and cannot be copied in full.", "exact title");
    assert.equal(input!.disabled, false, "input enabled");
    handle.dispose();
  });
});
