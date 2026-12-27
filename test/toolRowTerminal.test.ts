// V6 P: the tool row's display-terminal block. The Stop control is offered
// only while the terminal or tool call advertises the capability; the click
// emits one bounded intent and never mutates the row.

import assert from "node:assert/strict";
import { join } from "node:path";
import { findAll, loadWebviewModule, minimalContext, type Element } from "./support/fakeDom.js";

type Ctx = ReturnType<typeof minimalContext>;

interface RowHandleShape {
  root: Element;
  update(item: Record<string, unknown>): void;
  dispose(): void;
}

interface EnvShape {
  chatId(): string;
  scope(): string;
  prefs: unknown;
  emit(intent: Record<string, unknown>): void;
}

function load(ctx: Ctx): {
  mountToolRow: (item: Record<string, unknown>, env: EnvShape) => RowHandleShape;
  ViewPreferences: new () => unknown;
} {
  const prefs = loadWebviewModule(ctx.context, join(__dirname, "../src/webview/viewPreferences.js")) as { ViewPreferences: new () => unknown };
  const mod = loadWebviewModule(ctx.context, join(__dirname, "../src/webview/toolRow.js")) as {
    mountToolRow: (item: Record<string, unknown>, env: EnvShape) => RowHandleShape;
  };
  return { ...mod, ViewPreferences: prefs.ViewPreferences };
}

function rowEnv(ctx: Ctx): EnvShape & { sent: Record<string, unknown>[] } {
  const sent: Record<string, unknown>[] = [];
  return {
    chatId: () => "c1",
    scope: () => "root",
    prefs: new (load(ctx).ViewPreferences)(),
    emit(intent) { sent.push(intent); },
    sent,
  };
}

/** Fake DOM `textContent` is node-local; the real DOM's is recursive. */
function textOf(el: Element): string {
  return el.textContent + el.children.map(textOf).join("");
}

function findVisible(el: Element, cls: string): Element[] {
  return findAll(el, cls).filter((node) => !node.hidden);
}

function terminalView(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    terminalId: "term-1",
    command: "cargo test",
    cwd: "/workspace/project",
    text: "running 2 tests\n",
    truncated: false,
    status: "running",
    statusLabel: "Running",
    canCancel: false,
    ...overrides,
  };
}

function item(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "tool-1",
    toolCallId: "call_1",
    title: "Run tests",
    kind: "execute",
    status: "running",
    html: "",
    terminals: [terminalView()],
    ...overrides,
  };
}

describe("tool row display terminal (V6)", () => {
  it("renders command, cwd, sanitized transcript and the running status", () => {
    const ctx = minimalContext();
    const handle = load(ctx).mountToolRow(item(), rowEnv(ctx));
    assert.ok(textOf(handle.root).includes("$ cargo test"));
    assert.ok(textOf(handle.root).includes("/workspace/project"));
    const output = findAll(handle.root, "tool-terminal-output")[0]!;
    assert.equal(output.textContent, "running 2 tests\n");
    assert.ok(textOf(handle.root).includes("Running"));
    handle.dispose();
  });

  it("offers Stop only when the terminal advertises cancellation", () => {
    const ctx = minimalContext();
    const env = rowEnv(ctx);
    const handle = load(ctx).mountToolRow(item(), env);
    assert.equal(findVisible(handle.root, "tool-cancel-item").length, 0, "no marker, no Stop");

    handle.update(item({ terminals: [terminalView({ canCancel: true })] }));
    const stop = findVisible(handle.root, "tool-cancel-item")[0]!;
    assert.ok(stop !== undefined, "the advertised marker adds Stop");
    stop.dispatch("click");
    assert.deepEqual(JSON.parse(JSON.stringify(env.sent)), [{ t: "cancel-item", toolRowId: "tool-1" }]);
    assert.equal(findVisible(handle.root, "tool-cancel-item").length, 1, "a click never changes the row");
    handle.dispose();
  });

  it("falls back to the tool call's own marker when no terminal advertises one", () => {
    const ctx = minimalContext();
    const env = rowEnv(ctx);
    const handle = load(ctx).mountToolRow(item({ canCancel: true }), env);
    const stops = findVisible(handle.root, "tool-cancel-item");
    assert.equal(stops.length, 1, "one Stop for the tool call");
    stops[0]!.dispatch("click");
    assert.deepEqual(JSON.parse(JSON.stringify(env.sent)), [{ t: "cancel-item", toolRowId: "tool-1" }]);
    handle.dispose();
  });

  it("prefers the terminal's Stop over the tool call's when both advertise", () => {
    const ctx = minimalContext();
    const handle = load(ctx).mountToolRow(
      item({ canCancel: true, terminals: [terminalView({ canCancel: true })] }),
      rowEnv(ctx),
    );
    assert.equal(findVisible(handle.root, "tool-cancel-item").length, 1);
    handle.dispose();
  });

  it("shows the exit status as text and withdraws Stop when the terminal exits", () => {
    const ctx = minimalContext();
    const handle = load(ctx).mountToolRow(item({ terminals: [terminalView({ canCancel: true })] }), rowEnv(ctx));
    assert.equal(findVisible(handle.root, "tool-cancel-item").length, 1);
    handle.update(item({ terminals: [terminalView({
      canCancel: false,
      status: "exited",
      statusLabel: "Exited with signal SIGTERM",
      signal: "SIGTERM",
    })] }));
    assert.ok(textOf(handle.root).includes("Exited with signal SIGTERM"));
    assert.equal(findVisible(handle.root, "tool-cancel-item").length, 0);
    handle.dispose();
  });

  it("updates the transcript in place and marks a truncated tail", () => {
    const ctx = minimalContext();
    const handle = load(ctx).mountToolRow(item(), rowEnv(ctx));
    const output = findAll(handle.root, "tool-terminal-output")[0]!;
    handle.update(item({ terminals: [terminalView({ text: "long\nmore\n", truncated: true })] }));
    const next = findAll(handle.root, "tool-terminal-output")[0]!;
    assert.equal(next, output, "the same pre node keeps its scroll/focus identity");
    assert.equal(output.textContent, "long\nmore\n");
    assert.ok(textOf(handle.root).includes("Earlier output truncated."));
    handle.dispose();
  });

  it("follows running output only while the reader is at its end", () => {
    const ctx = minimalContext();
    const handle = load(ctx).mountToolRow(item(), rowEnv(ctx));
    const output = findAll(handle.root, "tool-terminal-output")[0]!;
    const grow = (height: number): void => {
      output.scrollHeight = height;
      handle.update(item({ terminals: [terminalView({ text: `${height}` })] }));
    };
    const scrollTo = (top: number): void => { output.scrollTop = top; output.dispatch("scroll"); };
    output.clientHeight = 100;
    grow(500);
    assert.equal(output.scrollTop, 500);
    scrollTo(120);
    grow(600);
    assert.equal(output.scrollTop, 120, "the reader stays");
    scrollTo(500);
    grow(700);
    assert.equal(output.scrollTop, 700, "back at the end, it follows again");
    handle.dispose();
  });

  it("terminal table: malformed terminals entries drop, valid ones survive", () => {
    const cases: { label: string; raw: unknown; expectedIds: string[] }[] = [
      { label: "non-array string", raw: "junk", expectedIds: [] },
      { label: "non-array number", raw: 42, expectedIds: [] },
      { label: "plain object", raw: {}, expectedIds: [] },
      {
        label: "mixed malformed entries",
        raw: [null, "junk", [], {}, { terminalId: "" }, { terminalId: 7 }],
        expectedIds: [],
      },
      {
        label: "valid entry next to malformed entries",
        raw: [null, terminalView(), "junk", { terminalId: 7 }],
        expectedIds: ["term-1"],
      },
    ];
    for (const c of cases) {
      const ctx = minimalContext();
      const handle = load(ctx).mountToolRow(item({ terminals: c.raw }), rowEnv(ctx));
      assert.deepEqual(
        findAll(handle.root, "tool-terminal").map((el) => el.dataset.terminalId),
        c.expectedIds,
        c.label,
      );
      handle.dispose();
    }
  });
});
