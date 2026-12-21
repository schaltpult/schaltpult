// V5: the shared renderer for v2-only content — structured diff rows and the
// background-work indicator. Uses the shared fake DOM (never a private stub).

import assert from "node:assert/strict";
import { join } from "node:path";
import { findAll, loadWebviewModule, minimalContext, renderer, type Element } from "./support/fakeDom.js";

type Ctx = ReturnType<typeof minimalContext>;

function textOfClass(el: Element, cls: string): string[] {
  return findAll(el, cls).map((node) => node.textContent);
}

function loadToolRow(ctx: Ctx) {
  const prefs = loadWebviewModule(ctx.context, join(__dirname, "../src/webview/viewPreferences.js")) as {
    ViewPreferences: new () => unknown;
  };
  const mod = loadWebviewModule(ctx.context, join(__dirname, "../src/webview/toolRow.js")) as {
    mountToolRow(item: Record<string, unknown>, env: Record<string, unknown>): {
      root: Element;
      update(item: Record<string, unknown>): void;
    };
  };
  const prefsInstance = new prefs.ViewPreferences();
  const mount = (item: Record<string, unknown>): ReturnType<typeof mod.mountToolRow> =>
    mod.mountToolRow(item, {
      chatId: () => "c1",
      scope: () => "root",
      prefs: prefsInstance,
      emit: () => {},
      presentation: "refreshed",
    });
  return { mount, prefsInstance };
}

const patch = [
  "diff --git /w/a.txt /w/a.txt",
  "--- /w/a.txt",
  "+++ /w/a.txt",
  "@@ -1,3 +1,3 @@",
  " {",
  '-  "debug": false',
  '+  "debug": true',
  " }",
  "",
].join("\n");

const structured = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "tool-1",
  toolCallId: "call_1",
  title: "Edit",
  kind: "edit",
  status: "done",
  html: "",
  diffs: [{
    path: "/w/a.txt",
    oldText: null,
    newText: "",
    oldTruncated: false,
    newTruncated: false,
    oldHtml: null,
    newHtml: "",
    previewHtml: "",
    changes: [{ operation: "modify", label: "Modified", path: "/w/a.txt", fileType: "text" }],
    files: [{
      path: "/w/a.txt",
      operation: "modify",
      hunks: [{
        header: "@@ -1,3 +1,3 @@",
        lines: [
          { op: " ", text: "{", oldNo: 1, newNo: 1 },
          { op: "-", text: '  "debug": false', oldNo: 2 },
          { op: "+", text: '  "debug": true', newNo: 2 },
          { op: " ", text: "}", oldNo: 3, newNo: 3 },
        ],
      }],
    }],
    patchText: patch,
    ...overrides,
  }],
  blocks: [{ kind: "diff", index: 0 }],
});

describe("v2 structured diff row (V5)", () => {
  it("shows one change line per entry plus the parsed hunks", () => {
    const ctx = minimalContext();
    const row = loadToolRow(ctx).mount(structured()).root;
    assert.deepEqual(textOfClass(row, "diff-change-op"), ["Modified"]);
    assert.deepEqual(textOfClass(row, "diff-change-path"), ["/w/a.txt"]);
    assert.equal(findAll(row, "diff-line").length, 4);
    assert.deepEqual(textOfClass(row, "diff-text"), ["{", '  "debug": false', '  "debug": true', "}"]);
    assert.equal(findAll(row, "diff-view-mode")[0]?.textContent, "Side by side");
  });

  it("builds the side-by-side panes from the hunks", () => {
    const ctx = minimalContext();
    const row = loadToolRow(ctx).mount(structured()).root;
    const toggle = findAll(row, "diff-view-mode")[0]!;
    toggle.dispatch("click");
    const bodies = findAll(row, "diff-side-body").map((node) => node.textContent);
    assert.deepEqual(bodies, ['{\n  "debug": false\n}', '{\n  "debug": true\n}']);
  });

  it("shows operation words, old paths and non-text file types", () => {
    const ctx = minimalContext();
    const row = loadToolRow(ctx).mount(structured({
      changes: [
        { operation: "move", label: "Moved", path: "/w/new.txt", oldPath: "/w/old.txt", fileType: "text" },
        { operation: "modify", label: "Modified", path: "/w/logo.png", fileType: "binary" },
      ],
      files: [],
      patchText: undefined,
    })).root;
    assert.deepEqual(textOfClass(row, "diff-change-op"), ["Moved", "Modified"]);
    assert.deepEqual(textOfClass(row, "diff-change-path"), ["/w/old.txt → /w/new.txt", "/w/logo.png"]);
    assert.deepEqual(textOfClass(row, "diff-change-type"), ["(binary)"]);
    assert.equal(findAll(row, "diff-unified").length, 0, "no patch: change lines only");
  });

  it("falls back to the escaped raw patch when parsing failed", () => {
    const ctx = minimalContext();
    const row = loadToolRow(ctx).mount(structured({
      files: undefined,
      patchInvalid: true,
      patchHtml: "&lt;not a patch&gt;",
      patchText: "<not a patch>",
    })).root;
    assert.equal(findAll(row, "diff-unified").length, 0);
    const raw = findAll(row, "diff-preview")[0];
    assert.ok(raw, "raw block rendered");
    assert.equal(raw!.innerHTML, "&lt;not a patch&gt;");
    assert.deepEqual(textOfClass(row, "diff-change-op"), ["Modified"], "changes stay authoritative");
  });

  it("keeps a v1 path/oldText/newText diff on the unchanged rendering path", () => {
    const ctx = minimalContext();
    const row = loadToolRow(ctx).mount({
      id: "tool-1", toolCallId: "call_1", title: "Edit", kind: "edit", status: "done", html: "",
      diffs: [{ path: "/w/a.txt", oldText: "a", newText: "b", oldTruncated: false, newTruncated: false, oldHtml: "a", newHtml: "b", previewHtml: "b" }],
      blocks: [{ kind: "diff", index: 0 }],
    }).root;
    assert.equal(findAll(row, "diff-change").length, 0, "no v2 change rows");
    assert.equal(findAll(row, "diff-unified").length, 1, "the v1 inline diff is untouched");
  });
});

describe("v2 background indicator (V5)", () => {
  const HEADER = {
    title: "Fix auth",
    agent: "demo-agent",
    directoryLabel: "ws",
    directory: "/ws",
    stateWord: "Ready",
  };
  const showChat = (r: ReturnType<typeof renderer>, header: Record<string, unknown>): void => {
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "Fix auth", header });
  };

  it("removes the indicator when a later report has no background work", () => {
    const r = renderer(false);
    showChat(r, { ...HEADER, backgroundText: "1 background task" });
    assert.ok(r.root.find((e) => e.dataset.role === "banner-background"));
    r.receive({ t: "turn", chatId: "c", phase: "idle", ready: true, stateWord: "Ready", backgroundText: "" });
    assert.equal(r.root.find((e) => e.dataset.role === "banner-background"), undefined);
  });

  it("updates from the live background frame while the turn stays idle", () => {
    const r = renderer(false);
    showChat(r, HEADER);
    assert.equal(r.root.find((e) => e.dataset.role === "banner-background"), undefined, "v1 header DOM is unchanged");
    r.receive({ t: "background", chatId: "c", text: "3 background tasks" });
    assert.equal(r.root.find((e) => e.dataset.role === "banner-background")!.textContent, "3 background tasks");
    assert.equal(r.root.find((e) => e.dataset.role === "status-background")!.textContent, "3 background tasks", "the status bar carries it in both hosts");
    r.receive({ t: "background", chatId: "other", text: "9 background tasks" });
    assert.equal(r.root.find((e) => e.dataset.role === "banner-background")!.textContent, "3 background tasks", "foreign chats ignored");
    assert.equal(r.root.find((e) => e.dataset.role === "status-background")!.textContent, "3 background tasks");
  });
});
