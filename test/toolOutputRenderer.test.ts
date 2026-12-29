// 05-05 Task 1: ToolItem raw-detail growth (UI-13/UI-03) — reducer-level
// caps, nullable patch semantics, diff/locations capture, and the
// escaped-text rendering path (never markdown).

import assert from "node:assert/strict";
import { PANEL_LOG_PREFIX } from "../src/vscode/panelLog.js";
import { createV1TimelineReducer } from "./support/v1Updates.js";
import type { ToolDiffBlock, ToolItem } from "../src/timeline/types.js";
import { renderEscapedText, RAW_DETAIL_CAP } from "../src/timeline/markdown.js";
import { ICON_SHAPES } from "../src/webview/icons.js";
import { plain, renderer, textOf, type Element } from "./support/fakeDom.js";
import { toolsOf } from "./support/reducerFixtures.js";
import { toolCall, toolCallUpdate } from "./support/toolFixtures.js";
import { permissionRequest } from "./support/sessionUpdates.js";
import type { SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import { loadHostPanel, startChatted, flushTwice, type HostHarness } from "./support/panelHostHarness.js";
import { createDiffService, ACP_DIFF_SCHEME, type DiffUri, type DiffServiceEnv } from "../src/vscode/diffContentProvider.js";
import { waitFor } from "./support/waitFor.js";

function toolItem(r: ReturnType<typeof createV1TimelineReducer>): ToolItem {
  const item = toolsOf(r.snapshot())[0];
  assert.ok(item, "tool item exists");
  return item;
}
describe("tool output", () => {
  it("tool_call_update patches rawInput/rawOutput with nullable semantics (omitted/null retains, concrete replaces)", () => {
    const r = createV1TimelineReducer("c");
    r.apply(toolCall({ rawInput: { a: 1 } }));
    let item = toolItem(r);
    assert.equal(item.rawInput, '{"a":1}', "initial rawInput stringified");

    r.apply(toolCallUpdate({ status: "running" }));
    assert.equal(toolItem(r).rawInput, '{"a":1}', "omitted retains");

    r.apply(toolCallUpdate({ rawInput: null }));
    assert.equal(toolItem(r).rawInput, '{"a":1}', "null retains (protocol semantics)");

    r.apply(toolCallUpdate({ rawInput: "plain string" }));
    item = toolItem(r);
    assert.equal(item.rawInput, "plain string", "concrete replaces");

    r.apply(toolCallUpdate({ rawOutput: { out: true } }));
    assert.equal(toolItem(r).rawOutput, '{"out":true}', "rawOutput stored");
    assert.equal(toolItem(r).rawInput, "plain string", "independent fields");
  });

  it("raw detail is host-capped at 100k UTF-16 units with a truncation flag and marker", () => {
    const r = createV1TimelineReducer("c");
    const huge = "y".repeat(RAW_DETAIL_CAP + 500);
    r.apply(toolCall({ rawInput: huge }));
    const item = toolItem(r);
    assert.equal(item.rawInput!.length, RAW_DETAIL_CAP, "stored text capped");
    assert.equal(item.rawInputTruncated, true, "truncation flag");
    assert.ok(item.rawInputHtml!.includes("… truncated at 100 KB"), "marker in escaped html");
    assert.ok(item.rawInputHtml!.length <= RAW_DETAIL_CAP * 6 + 40, "escaped html bounded");
  });

  it("escaped html carries no markdown and never grows markup", () => {
    const r = createV1TimelineReducer("c");
    r.apply(toolCall({ rawInput: "**bold** <script>alert(1)</script> & <b>'quoted'</b>" }));
    const item = toolItem(r);
    assert.ok(!item.rawInputHtml!.includes("<script>"), "script tag escaped");
    assert.ok(!item.rawInputHtml!.includes("<b>"), "b tag escaped");
    assert.ok(item.rawInputHtml!.includes("**bold**"), "markdown syntax stays literal");
    assert.equal(item.rawInputHtml, renderEscapedText("**bold** <script>alert(1)</script> & <b>'quoted'</b>").html);
  });

  it("diff blocks store oldText (nullable), newText, path with per-body caps and flags", () => {
    const r = createV1TimelineReducer("c");
    r.apply(toolCall({
      content: [
        { type: "diff", path: "/ws/new-file.ts", oldText: null, newText: "let a = 1;\n" },
        {
          type: "diff", path: "/ws/big.ts",
          oldText: "o".repeat(RAW_DETAIL_CAP + 10), newText: "n".repeat(RAW_DETAIL_CAP + 10),
        },
      ],
    }));
    const item = toolItem(r);
    assert.equal(item.diffs!.length, 2, "both diffs captured in order");
    const [first, second] = item.diffs!;
    assert.equal(first.path, "/ws/new-file.ts");
    assert.equal(first.oldText, null, "new file: oldText null");
    assert.equal(first.newText, "let a = 1;\n");
    assert.equal(first.oldHtml, null);
    assert.equal(first.newHtml, "let a = 1;\n", "plain body escapes to itself");
    assert.equal(second.oldTruncated, true, "old body capped");
    assert.equal(second.newTruncated, true, "new body capped");
    assert.equal(second.oldText!.length, RAW_DETAIL_CAP);
    assert.deepEqual(item.blocks, [{ kind: "diff", index: 0 }, { kind: "diff", index: 1 }], "block order");
  });

  it("malformed diff blocks degrade to a labeled entry, never dropped silently", () => {
    const r = createV1TimelineReducer("c");
    r.apply(toolCall({ content: [{ type: "diff", path: "/ws/x.ts" }] })); // newText missing
    const item = toolItem(r);
    assert.equal((item.diffs ?? []).length, 0);
    assert.deepEqual(item.blocks, [{ kind: "label", label: "Diff content" }]);
  });

  it("mixed content list: text accumulates, non-text blocks become labeled entries in order", () => {
    const r = createV1TimelineReducer("c");
    r.apply(toolCall({
      content: [
        { type: "text", text: "found it " },
        { type: "image", mimeType: "image/png", data: "AAAA" },
        { type: "text", text: "here" },
        { type: "resource_link", uri: "file:///d.pdf", name: "document.pdf" },
        { type: "audio", mimeType: "audio/wav", data: "AAAA" },
        { type: "resource", resource: { uri: "file:///s.py", text: "x" } },
      ],
    }));
    const item = toolItem(r);
    assert.equal(item.content, "found it here", "text accumulates");
    assert.deepEqual(
      item.blocks!.map((b) => b.kind === "diff" ? `diff:${b.index}` : b.label),
      ["Image content", "Resource link: document.pdf", "Audio content", "Resource content"],
      "labeled entries in arrival order — nothing dropped",
    );
  });

  it("locations stored as {path, line?} with the path verbatim; malformed entries dropped", () => {
    const r = createV1TimelineReducer("c");
    r.apply(toolCall({
      locations: [
        { path: "/ws/a b/c.txt", line: 12 },
        { path: "/ws/README.md" },
        { line: 3 },              // no path — dropped
        { path: "", line: 1 },    // empty path — dropped
        { path: "/ws/z.ts", line: 0 }, // line 0 → omitted (no selection)
        "garbage",
      ],
    }));
    assert.deepEqual(
      toolItem(r).locations,
      [{ path: "/ws/a b/c.txt", line: 12 }, { path: "/ws/README.md" }, { path: "/ws/z.ts" }],
      "path verbatim, line only when a positive integer",
    );

    r.apply(toolCallUpdate({ locations: [{ path: "/only.ts", line: 4 }] }));
    assert.deepEqual(toolItem(r).locations, [{ path: "/only.ts", line: 4 }], "concrete array replaces");
    r.apply(toolCallUpdate({ locations: null }));
    assert.equal(toolItem(r).locations!.length, 1, "null retains");
  });

  it("content replacement [] clears content/blocks/diffs but leaves raw fields (01-12 semantics)", () => {
    const r = createV1TimelineReducer("c");
    r.apply(toolCall({
      rawInput: "keep",
      content: [{ type: "text", text: "hello" }, { type: "diff", path: "/a", oldText: "o", newText: "n" }],
    }));
    r.apply(toolCallUpdate({ content: [] }));
    const item = toolItem(r);
    assert.equal(item.content, "", "text cleared");
    assert.deepEqual(item.blocks, [], "blocks cleared");
    assert.deepEqual(item.diffs, [], "diffs cleared");
    assert.equal(item.rawInput, "keep", "raw fields follow their own nullable semantics");
  });

  it("renderEscapedText escapes &<>'\" and appends the marker only when truncated", () => {
    const plain = renderEscapedText("a & < > ' \" b");
    assert.equal(plain.html, "a &amp; &lt; &gt; &#39; &quot; b");
    assert.equal(plain.truncated, false);
    const cut = renderEscapedText("x".repeat(RAW_DETAIL_CAP + 1));
    assert.equal(cut.truncated, true);
    assert.ok(cut.html.endsWith("… truncated at 100 KB"));
    assert.ok(!cut.html.includes("<"), "no markup in output");
  });

  // --- renderer (05-05 Task 2, UI-13 interaction contract) ---

  const TOOL_DIFF: ToolDiffBlock = {
    path: "/ws/src/a.ts", oldText: "old", newText: "new",
    oldTruncated: false, newTruncated: false,
    oldHtml: "old", newHtml: "new", previewHtml: "new",
  };
  const TOOL_ROW: ToolItem = {
    type: "tool", id: "tool-1", toolCallId: "call_1", title: "Edit file", kind: "edit",
    status: "done", content: "ok", html: "<p>ok</p>",
    rawInput: '{"a":1}', rawInputHtml: '{&quot;a&quot;:1}',
    rawOutput: "done &amp; dusted", rawOutputHtml: "done &amp; dusted",
    locations: [{ path: "/ws/src/a.ts", line: 12 }, { path: "/ws/README.md" }],
    diffs: [TOOL_DIFF],
    blocks: [{ kind: "diff", index: 0 }, { kind: "label", label: "Image content" }, { kind: "label", label: "Resource link: doc.pdf" }],
  };

  function pushTool(r: ReturnType<typeof renderer>, patch: Partial<ToolItem> = {}): Element {
    r.receive({ t: "op", chatId: "c", rev: 1, op: { kind: "append", item: { ...TOOL_ROW, ...patch } } });
    const row = r.rows().find((el) => el.dataset.id === "tool-1")!;
    assert.ok(row, "tool row rendered");
    return row;
  }

  it("tool row renders an expander toggle, collapsed by default, opening on click", () => {
    const r = renderer();
    const row = pushTool(r);
    const toggle = row.querySelector(".tool-toggle")!;
    assert.equal(toggle.getAttribute("aria-expanded"), "false", "collapsed default");
    assert.equal(toggle.getAttribute("aria-label"), "Toggle tool output");
    const glyph = toggle.querySelector(".toggle-glyph")!;
    assert.equal(glyph.children[0]!.children[0]!.getAttribute("d"), ICON_SHAPES["chevron-right"][0]![1].d, "collapsed points right");
    assert.ok(textOf(row).includes("Edit file"), "title beside the toggle");
    assert.equal(textOf(row.querySelector(".status-done")!), "done", "status for screen readers");
    assert.equal(row.classList.contains("open"), false, "body hidden");
    toggle.click();
    assert.equal(row.classList.contains("open"), true, "open after click");
    assert.equal(row.querySelector(".tool-toggle")!.getAttribute("aria-expanded"), "true");
    assert.equal(glyph.children[0]!.children[0]!.getAttribute("d"), ICON_SHAPES["chevron-down"][0]![1].d, "open points down");
  });

  it("Details disclosures render host-escaped raw JSON on demand; Copy posts the clipboard intent", () => {
    const r = renderer();
    const row = pushTool(r, { rawInputHtml: "{&quot;cmd&quot;: &quot;<script>&quot;}" });
    const bodyChildren = row.querySelector(".tool-body")!.children;
    const disclosures = bodyChildren.filter((c) => c.classList.contains("disclosure"));
    assert.equal(disclosures.length, 2, "input + output disclosures");
    const input = disclosures[0]!;
    assert.ok(textOf(input.querySelector(".toggle")!).includes("Details — raw input"), "copy verbatim");
    const detail = input.querySelector(".raw-detail")!;
    assert.equal(detail.innerHTML, "{&quot;cmd&quot;: &quot;<script>&quot;}", "escaped text verbatim, no markdown");
    assert.equal(input.querySelectorAll("img,script").length, 0, "no elements created from raw JSON");
    const copy = input.querySelector(".copy-btn")!;
    assert.equal(copy.getAttribute("aria-label"), "Copy raw input");
    copy.click();
    assert.deepEqual(
      plain<unknown[]>(r.sent.filter((m) => m.command === "tool/copy-raw")),
      [{ command: "tool/copy-raw", chatId: "c", toolCallId: "call_1", field: "input" }],
    );
    assert.equal(copy.textContent, "Copied", "1s text swap");
  });

  it("non-text blocks render labeled placeholder rows; resource_link is not a link", () => {
    const r = renderer();
    const row = pushTool(r);
    const labels = row.querySelectorAll(".tool-label");
    assert.deepEqual(labels.map((l) => l.textContent), ["Image content", "Resource link: doc.pdf"]);
    assert.equal(row.querySelectorAll("a").length, 0, "resource_link is a text label, never a link");
  });

  it("diff blocks render inline: the path, the unified lines and both sides on demand", () => {
    const r = renderer();
    const row = pushTool(r);
    const diff = row.querySelector(".diff-row")!;
    assert.ok((diff.querySelector(".diff-path")!.textContent ?? "").includes("/ws/src/a.ts"), "path");
    assert.deepEqual(diff.querySelectorAll(".diff-text").map((line) => line.textContent), ["old", "new"], "removed and added line");
    assert.deepEqual(diff.querySelectorAll(".diff-side-body").map((side) => side.textContent), ["old", "new"], "both sides");
  });

  it("Review diff posts the intent with the diff index; truncated diffs disable with explanation", () => {
    const r = renderer();
    const row = pushTool(r);
    const review = row.querySelector(".review-diff")!;
    review.click();
    assert.deepEqual(
      plain<unknown[]>(r.sent.filter((m) => m.command === "tool/review-diff")),
      [{ command: "tool/review-diff", chatId: "c", toolCallId: "call_1", diffIndex: 0 }],
    );

    const r2 = renderer();
    const truncated = pushTool(r2, {
      diffs: [{ ...TOOL_DIFF, newTruncated: true }],
    }).querySelector(".review-diff")!;
    assert.equal(truncated.disabled, true, "disabled when truncation-flagged");
    assert.equal(truncated.getAttribute("aria-disabled"), "true");
    assert.ok((truncated.textContent ?? "").includes("unavailable (content missing or truncated)"), "visible explanation");
    assert.ok((truncated.title ?? "").length > 0, "title explanation");
    truncated.click();
    assert.equal(r2.sent.filter((m) => m.command === "tool/review-diff").length, 0, "no intent from a disabled button");
  });

  it("Open file buttons post tool/open-location with bounded ids only — never a path", () => {
    const r = renderer();
    const row = pushTool(r);
    const locs = row.querySelectorAll(".loc");
    assert.equal(locs.length, 2);
    assert.ok((locs[0]!.textContent ?? "").includes("Open file — a.ts:12"), "basename:line label");
    assert.equal(locs[0]!.title, "/ws/src/a.ts", "full path in title only");
    locs[0]!.click();
    assert.deepEqual(
      plain<unknown[]>(r.sent.filter((m) => m.command === "tool/open-location")),
      [{ command: "tool/open-location", chatId: "c", toolCallId: "call_1", locationIndex: 0 }],
    );
    const sent = JSON.stringify(r.sent.filter((m) => m.command === "tool/open-location"));
    assert.ok(!sent.includes("/ws/"), "no path in the intent payload");
  });

  it("open-location-result failure renders an inline notice on the matching tool row", () => {
    const r = renderer();
    const row = pushTool(r);
    assert.equal(row.querySelectorAll(".open-failure").length, 0, "no failure container without a push");
    r.receive({
      t: "open-location-result", chatId: "c", toolCallId: "call_1", locationIndex: 0,
      path: "/ws/src/a.ts", ok: false, reason: "cannot open",
    });
    const lines = row.querySelectorAll(".open-failure");
    assert.equal(lines.length, 1, "exactly one inline failure line");
    assert.equal(lines[0]!.getAttribute("aria-live"), "polite");
    assert.equal(lines[0]!.textContent, "Couldn't open /ws/src/a.ts: cannot open");
  });

  it("the notice is scoped to the intent key; foreign chats are dropped", () => {
    const r = renderer();
    const row = pushTool(r);
    r.receive({
      t: "open-location-result", chatId: "other-chat", toolCallId: "call_1", locationIndex: 0,
      path: "/x", ok: false, reason: "no",
    });
    assert.equal(row.querySelectorAll(".open-failure").length, 0, "chatId guard drops foreign chats");

    r.receive({
      t: "open-location-result", chatId: "c", toolCallId: "other_call", locationIndex: 0,
      path: "/x", ok: false, reason: "no",
    });
    assert.equal(row.querySelectorAll(".open-failure").length, 0, "no row for another toolCallId");
  });

  it("ok: true clears a prior failure for that location; retry never appends a second line", () => {
    const r = renderer();
    const row = pushTool(r);
    const push = (ok: boolean) =>
      r.receive({ t: "open-location-result", chatId: "c", toolCallId: "call_1", locationIndex: 0, path: "/ws/src/a.ts", ok, reason: ok ? undefined : "busy" });
    push(false);
    push(false);
    assert.equal(row.querySelectorAll(".open-failure").length, 1, "re-failure replaces, never appends");
    push(true);
    assert.equal(row.querySelectorAll(".open-failure").length, 0, "stale notice cleared after a successful retry");
  });

  it("path and reason render via textContent only — agent strings never become markup", () => {
    const r = renderer();
    const row = pushTool(r);
    r.receive({
      t: "open-location-result", chatId: "c", toolCallId: "call_1", locationIndex: 0,
      path: "<img src=x onerror=alert(1)>", ok: false, reason: "<script>alert(2)</script>",
    });
    const line = row.querySelector(".open-failure")!;
    assert.equal(line.querySelectorAll("img,script").length, 0, "no elements created from agent strings");
    assert.ok(!line.innerHTML.includes("<img"), "markup-irrelevant text");
    assert.equal(line.textContent, "Couldn't open <img src=x onerror=alert(1)>: <script>alert(2)</script>");
  });

  it("notice rows carry the tone class for text-plus-color styling (UI-04)", () => {
    const r = renderer();
    r.receive({ t: "op", chatId: "c", rev: 3, op: { kind: "append", item: { type: "notice", id: "n1", text: "Turn ended: token limit reached.", tone: "warning" } } });
    const notice = r.rows().find((el) => el.dataset.id === "n1")!;
    assert.equal(notice.className.includes("tone-warning"), true);
    assert.equal(notice.textContent, "Turn ended: token limit reached.");
  });

  // --- B15 (06.2-16): streaming patches must preserve disclosure + focus ---

  function rowOf(r: ReturnType<typeof renderer>, id = "tool-1"): Element {
    const row = r.rows().find((el) => el.dataset.id === id);
    assert.ok(row, `row ${id} rendered`);
    return row;
  }

  it("B15: a running-tool patch keeps the row element, the open output, and aria-expanded", () => {
    const r = renderer();
    const row = pushTool(r, { status: "running", html: "<p>v1</p>" });
    row.querySelector(".tool-toggle")!.click();
    assert.equal(row.classList.contains("open"), true, "precondition: user opened the output");
    r.receive({ t: "op", chatId: "c", rev: 2, op: { kind: "patch", id: "tool-1", patch: { ...TOOL_ROW, status: "running", html: "<p>v2</p>" } } });
    const after = rowOf(r);
    assert.ok(after === row, "the same row element — no subtree replacement");
    assert.equal(after.classList.contains("open"), true, "the user's open disclosure survives the patch");
    assert.equal(after.querySelector(".tool-toggle")!.getAttribute("aria-expanded"), "true");
  });

  it("B15: nested raw disclosure open state and element identity survive patches", () => {
    const r = renderer();
    const row = pushTool(r, { status: "running" });
    const disclosure = row.querySelector(".disclosure")!;
    disclosure.querySelector(".toggle")!.click();
    assert.equal(disclosure.classList.contains("open"), true, "precondition: raw details open");
    r.receive({ t: "op", chatId: "c", rev: 2, op: { kind: "patch", id: "tool-1", patch: { ...TOOL_ROW, status: "running", rawInputHtml: "{&quot;b&quot;:2}" } } });
    const after = rowOf(r).querySelector(".disclosure")!;
    assert.ok(after === disclosure, "the same disclosure element");
    assert.equal(after.classList.contains("open"), true, "nested disclosure stays open");
    assert.equal(after.querySelector(".raw-detail")!.innerHTML, "{&quot;b&quot;:2}", "raw html refreshed in place");
  });

  it("B15: a focused action inside the tool row keeps focus across a patch", () => {
    const r = renderer();
    const row = pushTool(r, { status: "running" });
    const review = row.querySelector(".review-diff")!;
    review.focus();
    assert.equal(r.document.activeElement, review, "precondition: focus on the action");
    r.receive({ t: "op", chatId: "c", rev: 2, op: { kind: "patch", id: "tool-1", patch: { ...TOOL_ROW, status: "running", html: "<p>v2</p>" } } });
    const liveReview = rowOf(r).querySelector(".review-diff")!;
    assert.ok(liveReview === review, "the focused control is not replaced");
    assert.equal(r.document.activeElement, liveReview, "focus stays on the mounted control, not a detached node");
    liveReview.click();
    assert.deepEqual(
      plain<unknown[]>(r.sent.filter((m) => m.command === "tool/review-diff")),
      [{ command: "tool/review-diff", chatId: "c", toolCallId: "call_1", diffIndex: 0 }],
    );
  });

  it("B15: failure auto-opens once absent an explicit choice; a later patch never overrides the user", () => {
    const r = renderer();
    pushTool(r, { status: "running" });
    // first failed transition auto-opens (initial policy)
    r.receive({ t: "op", chatId: "c", rev: 2, op: { kind: "patch", id: "tool-1", patch: { ...TOOL_ROW, status: "failed" } } });
    assert.equal(rowOf(r).classList.contains("open"), true, "first failure auto-opens");
    // the user closes it — an explicit choice
    rowOf(r).querySelector(".tool-toggle")!.click();
    assert.equal(rowOf(r).classList.contains("open"), false);
    // a repeated failed patch must not re-force the disclosure open
    r.receive({ t: "op", chatId: "c", rev: 3, op: { kind: "patch", id: "tool-1", patch: { ...TOOL_ROW, status: "failed", html: "<p>more</p>" } } });
    assert.equal(rowOf(r).classList.contains("open"), false, "explicit choice wins over repeated failure resets");
  });

  it("B15: view-only disclosure state survives mounted tab switching (snapshot replay)", () => {
    const r = renderer();
    pushTool(r, { status: "running" });
    r.rows().find((el) => el.dataset.id === "tool-1")!.querySelector(".tool-toggle")!.click();
    // switch away: a fresh chat shell + empty snapshot
    r.receive({ t: "view", view: "show-chat", chatId: "c2", cwd: "/ws" });
    r.receive({ t: "snapshot", chatId: "c2", rev: 5, items: [] });
    // switch back: the snapshot replays the same tool item
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws" });
    r.receive({ t: "snapshot", chatId: "c", rev: 6, items: [{ ...TOOL_ROW, status: "running" }] });
    const back = rowOf(r);
    assert.equal(back.classList.contains("open"), true, "D-07 per-chat disclosure preference restored on replay");
  });

  it("B15: the toggle is aria-wired to a stable body id and the closed body is focus-excluded", () => {
    const r = renderer();
    const row = pushTool(r, { status: "running" });
    const toggle = row.querySelector(".tool-toggle")!;
    const bodyId = toggle.getAttribute("aria-controls");
    assert.ok(bodyId, "aria-controls present");
    assert.equal(row.querySelector(".tool-body")!.id, bodyId, "points at the stable body element");
    assert.equal(row.querySelector(".tool-body")!.hasAttribute("hidden"), true, "closed body hidden from focus order");
    toggle.click();
    assert.equal(row.querySelector(".tool-body")!.hasAttribute("hidden"), false);
  });
});
