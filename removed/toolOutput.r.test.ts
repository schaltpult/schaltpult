// Extracted from ./toolOutput.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 05-05 Task 1: ToolItem raw-detail growth (UI-13/UI-03) — reducer-level
// caps, nullable patch semantics, diff/locations capture, and the
// escaped-text rendering path (never markdown).

import assert from "node:assert/strict";
import { RAW_DETAIL_CAP } from "../src/timeline/markdown.js";
import { renderer, type Element } from "./support/fakeDom.js";

describe("tool output", () => {

  // --- renderer (05-05 Task 2, UI-13 interaction contract) ---

  const TOOL_DIFF: Record<string, unknown> = {
    path: "/ws/src/a.ts", oldText: "old", newText: "new",
    oldTruncated: false, newTruncated: false,
    oldHtml: "old", newHtml: "new", previewHtml: "new",
  };
  const TOOL_ROW = {
    type: "tool", id: "tool-1", toolCallId: "call_1", title: "Edit file", kind: "edit",
    status: "done", content: "ok", html: "<p>ok</p>",
    rawInput: '{"a":1}', rawInputHtml: '{&quot;a&quot;:1}',
    rawOutput: "done &amp; dusted", rawOutputHtml: "done &amp; dusted",
    locations: [{ path: "/ws/src/a.ts", line: 12 }, { path: "/ws/README.md" }],
    diffs: [TOOL_DIFF],
    blocks: [{ kind: "diff", index: 0 }, { kind: "label", label: "Image content" }, { kind: "label", label: "Resource link: doc.pdf" }],
  } as unknown as Record<string, unknown>;

  function pushTool(r: ReturnType<typeof renderer>, patch: Record<string, unknown> = {}): Element {
    r.receive({ t: "op", chatId: "c", rev: 1, op: { kind: "append", item: { ...TOOL_ROW, ...patch } } });
    const row = r.rows().find((el) => el.dataset.id === "tool-1")!;
    assert.ok(row, "tool row rendered");
    return row;
  }

  it("failed status auto-expands (including when the patch arrives after render)", () => {
    const r = renderer();
    const row = pushTool(r);
    assert.equal(row.classList.contains("open"), false);
    r.receive({ t: "op", chatId: "c", rev: 2, op: { kind: "patch", id: "tool-1", patch: { ...TOOL_ROW, status: "failed" } } });
    const failedRow = r.rows().find((el) => el.dataset.id === "tool-1")!;
    assert.equal(failedRow.classList.contains("open"), true, "auto-expanded on the failed patch");
    assert.equal(failedRow.querySelector(".tool-toggle")!.getAttribute("aria-expanded"), "true");
  });
});

// --- 05-05 Task 3: host editor actions through the real panel + aggregates ---

import { loadHostPanel, startChatted, flushTwice, type HostHarness } from "./support/panelHostHarness.js";

function emitToolCallFixture(emit: (update: unknown) => void): void {
  emit({
    sessionUpdate: "tool_call",
    toolCallId: "call_1",
    title: "Edit file",
    kind: "edit",
    locations: [{ path: "/w/src/a.ts", line: 12 }],
    rawInput: "RAWIN",
    content: [
      { type: "diff", path: "/w/src/a.ts", oldText: "old body", newText: "new body" },
      { type: "diff", path: "/w/big.ts", oldText: "x".repeat(RAW_DETAIL_CAP + 5), newText: "n" },
    ],
  } as never);
}

interface Seams {
  opened: { path: string; line?: number }[];
  diffs: { title: string; oldText: string | null; newText: string }[];
  copied: string[];
}

async function hostWithToolCall(
  opts?: {
    permissionDuringPrompt?: boolean;
    /** 05-08: replaces the open-location editor adapter (failure fixtures). */
    openLocation?: (path: string, line?: number) => Promise<void>;
    /** WR-01: omits the open-location adapter entirely (degenerate config). */
    noOpenLocationAdapter?: boolean;
  },
): Promise<{ h: HostHarness; chatId: string; seams: Seams }> {
  const seams: Seams = { opened: [], diffs: [], copied: [] };
  const h = loadHostPanel(
    opts?.permissionDuringPrompt
      ? (getMock) => ({
          prompt: () =>
            new Promise((resolve) => {
              const mock = getMock();
              emitToolCallFixture((u) => mock.emitSessionUpdate("s1", u as never));
              void mock.requestPermission({
                sessionId: "s1",
                toolCall: { toolCallId: "perm-1", title: "Write file", kind: "edit", rawInput: "data", locations: [{ path: "/w/perm.ts", line: 7 }] },
                options: [{ optionId: "allow", name: "Allow once", kind: "allow_once" }],
              } as never).catch(() => {});
              setTimeout(() => resolve({ stopReason: "end_turn" }), 0);
            }),
        })
      : undefined,
    undefined,
    {
    openLocation: opts?.noOpenLocationAdapter
      ? undefined
      : opts?.openLocation ?? (async (path, line) => { seams.opened.push({ path, ...(line !== undefined ? { line } : {}) }); }),
    openDiff: async (title, oldText, newText) => { seams.diffs.push({ title, oldText, newText }); },
    copyText: async (text) => { seams.copied.push(text); },
  });
  const chatId = await startChatted(h);
  if (!opts?.permissionDuringPrompt) {
    emitToolCallFixture((u) => h.toolsFor(chatId).mock.emitSessionUpdate("s1", u as never));
    await flushTwice();
  }
  return { h, chatId, seams };
}

describe("open-location", () => {

  it("happy path logs the intent with the resolved path (UAT discriminator logging)", async () => {
    const { h, chatId } = await hostWithToolCall();
    await h.receive({ command: "tool/open-location", chatId, toolCallId: "call_1", locationIndex: 0 });
    assert.ok(
      h.log.some((l) => l.includes("tool/open-location") && l.includes("/w/src/a.ts")),
      `intent + resolved path logged: ${JSON.stringify(h.log)}`,
    );
    assert.ok(!h.posts.some((p) => p.t === "open-location-result"), "no failure push on success");
  });

  it("the happy-path intent log fires only for a real attempted open — IN-02", async () => {
    const { h, chatId } = await hostWithToolCall({ noOpenLocationAdapter: true });
    await h.receive({ command: "tool/open-location", chatId, toolCallId: "call_1", locationIndex: 0 });
    assert.ok(
      !h.log.some((l) => l.includes("tool/open-location chat=")),
      "no attempt-style intent log when the open never reaches an adapter",
    );
  });
});
