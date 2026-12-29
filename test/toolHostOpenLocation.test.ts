// 05-05 Task 1: ToolItem raw-detail growth (UI-13/UI-03) — reducer-level
// caps, nullable patch semantics, diff/locations capture, and the
// escaped-text rendering path (never markdown).

import assert from "node:assert/strict";
import { PANEL_LOG_PREFIX } from "../src/vscode/panelLog.js";
import { createV1TimelineReducer } from "./support/v1Updates.js";
import type { ToolItem } from "../src/timeline/types.js";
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

// --- 05-05 Task 3: host editor actions through the real panel + aggregates ---

function emitToolCallFixture(emit: (update: SessionUpdate) => void): void {
  emit(toolCall({
    toolCallId: "call_1",
    title: "Edit file",
    kind: "edit",
    locations: [{ path: "/w/src/a.ts", line: 12 }],
    rawInput: "RAWIN",
    content: [
      { type: "diff", path: "/w/src/a.ts", oldText: "old body", newText: "new body" },
      { type: "diff", path: "/w/big.ts", oldText: "x".repeat(RAW_DETAIL_CAP + 5), newText: "n" },
    ],
  }));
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
              emitToolCallFixture((u) => mock.emitSessionUpdate("s1", u));
              void mock.requestPermission(permissionRequest("s1", {
                toolCall: { toolCallId: "perm-1", title: "Write file", kind: "edit", rawInput: "data", locations: [{ path: "/w/perm.ts", line: 7 }] },
                options: [{ optionId: "allow", name: "Allow once", kind: "allow_once" }],
              })).catch(() => {});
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
    emitToolCallFixture((u) => h.toolsFor(chatId).mock.emitSessionUpdate("s1", u));
    await flushTwice();
  }
  return { h, chatId, seams };
}

describe("open-location", () => {
  it("tool-row intent forwards only the host-stored path and line to the editor adapter", async () => {
    const { h, chatId, seams } = await hostWithToolCall();
    await h.receive({ command: "tool/open-location", chatId, toolCallId: "call_1", locationIndex: 0 });
    assert.deepEqual(seams.opened, [{ path: "/w/src/a.ts", line: 12 }]);
  });

  it("forged index / stale toolCallId / foreign chatId are rejected before any open", async () => {
    const { h, chatId, seams } = await hostWithToolCall();
    await h.receive({ command: "tool/open-location", chatId, toolCallId: "call_1", locationIndex: 9 });
    await h.receive({ command: "tool/open-location", chatId, toolCallId: "stale", locationIndex: 0 });
    await h.receive({ command: "tool/open-location", chatId: "other-chat", toolCallId: "call_1", locationIndex: 0 });
    await h.receive({ command: "tool/open-location", chatId, toolCallId: "call_1", locationIndex: 0 });
    await h.receive({ command: "tool/open-location", chatId, toolCallId: "call_1", locationIndex: 0, path: "/etc/passwd" });
    assert.deepEqual(
      seams.opened,
      [{ path: "/w/src/a.ts", line: 12 }],
      "exactly the legitimate open ran; a smuggled path field is rejected by the strict-key policy (FIX-25) — the HOST-stored path opens",
    );
    assert.ok(h.log.some((l) => l.startsWith(PANEL_LOG_PREFIX.rejectedIntent)), "rejections logged");
  });

  it("resolves a relative agent-reported path against the session cwd host-side before the open", async () => {
    const { h, chatId, seams } = await hostWithToolCall();
    h.toolsFor(chatId).mock.emitSessionUpdate("s1", toolCall({
      toolCallId: "call_rel",
      locations: [{ path: "src/rel.ts", line: 3 }],
    }));
    await flushTwice();
    await h.receive({ command: "tool/open-location", chatId, toolCallId: "call_rel", locationIndex: 0 });
    assert.deepEqual(seams.opened, [{ path: "/w/src/rel.ts", line: 3 }], "resolved absolute path reaches the adapter");
  });

  it("an openLocation rejection is caught: failure push + log, handleIntent never rejects", async () => {
    const { h, chatId, seams } = await hostWithToolCall({
      openLocation: async () => { throw new Error("cannot open"); },
    });
    await h.receive({ command: "tool/open-location", chatId, toolCallId: "call_1", locationIndex: 0 });
    const push = h.posts.find((p) => p.t === "open-location-result") as
      | { chatId: string; toolCallId: string; locationIndex: number; path: string; ok: boolean; reason: string }
      | undefined;
    assert.ok(push, "failure push emitted");
    assert.equal(push!.chatId, chatId);
    assert.equal(push!.toolCallId, "call_1");
    assert.equal(push!.locationIndex, 0);
    assert.equal(push!.path, "/w/src/a.ts");
    assert.equal(push!.ok, false);
    assert.equal(push!.reason, "cannot open");
    assert.ok(h.log.some((l) => l.includes("open-location") && l.includes("cannot open")), "rejection logged");
    assert.deepEqual(seams.opened, []);
  });

  it("missing location: rejected before the open, logged, adapter never called", async () => {
    const { h, chatId, seams } = await hostWithToolCall();
    h.toolsFor(chatId).mock.emitSessionUpdate("s1", toolCall({
      toolCallId: "call_empty",
      locations: [{ path: "", line: 1 }], // dropped by the T-5-02 parse guard
    }));
    await flushTwice();
    await h.receive({ command: "tool/open-location", chatId, toolCallId: "call_empty", locationIndex: 0 });
    assert.deepEqual(seams.opened, [], "adapter never called for an unusable path");
    assert.ok(!h.posts.some((p) => p.t === "open-location-result"), "the validator owns out-of-range — no push");
    assert.ok(
      h.log.some((l) => l.startsWith(PANEL_LOG_PREFIX.rejectedIntent)),
      "the missing location is logged as a validator rejection",
    );
  });

  it("no openLocation adapter: failure push, never a silent no-op — WR-01", async () => {
    const { h, chatId, seams } = await hostWithToolCall({ noOpenLocationAdapter: true });
    await h.receive({ command: "tool/open-location", chatId, toolCallId: "call_1", locationIndex: 0 });
    assert.deepEqual(seams.opened, [], "nothing to call");
    const push = h.posts.find((p) => p.t === "open-location-result") as
      | { toolCallId: string; path: string; ok: boolean; reason: string }
      | undefined;
    assert.ok(push, "failure push emitted even without an adapter");
    assert.equal(push!.reason, "no openLocation adapter configured");
    assert.equal(push!.path, "/w/src/a.ts");
    assert.equal(push!.ok, false);
    assert.ok(h.log.some((l) => l.includes("no openLocation adapter configured")), "logged");
  });

  it("pending permission card resolves against the card's host-captured locations (PERM-01)", async () => {
    const { h, chatId, seams } = await hostWithToolCall({ permissionDuringPrompt: true });
    await waitFor(() =>
      [...h.posts].some((p) => p.t === "interactions" && ((p as { interactions?: unknown[] }).interactions?.length ?? 0) > 0),
      "permission card push",
    );
    const push = [...h.posts].reverse().find(
      (p) => p.t === "interactions" && ((p as { interactions?: unknown[] }).interactions?.length ?? 0) > 0,
    ) as { interactions: { interactionId: string; kind: string }[] };
    const card = push.interactions.find((c) => c.kind === "permission")!;
    await h.receive({ command: "tool/open-location", chatId, interactionId: card.interactionId, index: 0 });
    assert.deepEqual(seams.opened, [{ path: "/w/perm.ts", line: 7 }], "path from host-captured card state only");
    await h.receive({ command: "tool/open-location", chatId, interactionId: card.interactionId, index: 5 });
    assert.equal(seams.opened.length, 1, "forged index rejected");
  });

  it("permission-card open failure pushes interactionId (never silent) — CR-01", async () => {
    const { h, chatId } = await hostWithToolCall({
      permissionDuringPrompt: true,
      openLocation: async () => { throw new Error("cannot open"); },
    });
    await waitFor(() =>
      [...h.posts].some((p) => p.t === "interactions" && ((p as { interactions?: unknown[] }).interactions?.length ?? 0) > 0),
      "permission card push",
    );
    const push = [...h.posts].reverse().find(
      (p) => p.t === "interactions" && ((p as { interactions?: unknown[] }).interactions?.length ?? 0) > 0,
    ) as { interactions: { interactionId: string; kind: string }[] };
    const card = push.interactions.find((c) => c.kind === "permission")!;
    await h.receive({ command: "tool/open-location", chatId, interactionId: card.interactionId, index: 0 });
    const result = h.posts.find((p) => p.t === "open-location-result") as
      | { chatId: string; toolCallId?: string; interactionId?: string; locationIndex: number; path: string; ok: boolean; reason: string }
      | undefined;
    assert.ok(result, "failure push emitted for the permission-card open");
    assert.equal(result!.chatId, chatId);
    assert.equal(result!.toolCallId, undefined, "card opens key on interactionId, not toolCallId");
    assert.equal(result!.interactionId, card.interactionId);
    assert.equal(result!.locationIndex, 0);
    assert.equal(result!.path, "/w/perm.ts");
    assert.equal(result!.ok, false);
    assert.equal(result!.reason, "cannot open");
  });
});

describe("review diff", () => {
  it("opens the native read-only diff from the captured text (never disk)", async () => {
    const { h, chatId, seams } = await hostWithToolCall();
    await h.receive({ command: "tool/review-diff", chatId, toolCallId: "call_1", diffIndex: 0 });
    assert.deepEqual(seams.diffs, [{ title: "a.ts (agent edit)", oldText: "old body", newText: "new body" }]);
  });

  it("truncation-flagged diffs are rejected with the unavailable reason", async () => {
    const { h, chatId, seams } = await hostWithToolCall();
    await h.receive({ command: "tool/review-diff", chatId, toolCallId: "call_1", diffIndex: 1 });
    assert.equal(seams.diffs.length, 0);
    assert.ok(h.log.some((l) => l.startsWith(PANEL_LOG_PREFIX.rejectedIntent) && l.includes("unavailable")),
      "truncation rejection is visible in the host log");
  });

  it("copy-raw resolves the text host-side; missing fields are rejected", async () => {
    const { h, chatId, seams } = await hostWithToolCall();
    await h.receive({ command: "tool/copy-raw", chatId, toolCallId: "call_1", field: "input" });
    assert.deepEqual(seams.copied, ["RAWIN"]);
    await h.receive({ command: "tool/copy-raw", chatId, toolCallId: "call_1", field: "output" });
    assert.equal(seams.copied.length, 1, "no raw output stored — rejected");
  });

  it("acp-diff: provider serves captured in-memory text under opaque tokens; disposed with its registration", async () => {
    const registrations: { scheme: string; disposed: boolean }[] = [];
    const diffCalls: { left: DiffUri; right: DiffUri; title: string; options: { preview: boolean } }[] = [];
    const textCalls: { uri: DiffUri; options: { preview: boolean } }[] = [];
    let tokenSeq = 0;
    const env: DiffServiceEnv = {
      registerContentProvider: (scheme, provider) => {
        registrations.push({ scheme, disposed: false });
        providers.push(provider);
        return { dispose: () => { registrations[0]!.disposed = true; } };
      },
      diff: async (left, right, title, options) => { diffCalls.push({ left, right, title, options }); },
      showText: async (uri, options) => { textCalls.push({ uri, options }); },
      randomToken: () => `tok-${++tokenSeq}`,
    };
    const providers: { provideTextDocumentContent(uri: DiffUri): string | undefined }[] = [];
    const service = createDiffService(env);

    await service.openDiff("/w/a.ts", "old body", "new body");
    assert.equal(diffCalls.length, 1);
    assert.equal(diffCalls[0]!.title, "/w/a.ts");
    assert.equal(diffCalls[0]!.options.preview, true);
    assert.equal(diffCalls[0]!.left.scheme, ACP_DIFF_SCHEME);
    assert.equal(diffCalls[0]!.right.query, "tok-2");
    // the provider serves the captured text by opaque token, from memory
    assert.equal(providers[0]!.provideTextDocumentContent(diffCalls[0]!.left), "old body");
    assert.equal(providers[0]!.provideTextDocumentContent(diffCalls[0]!.right), "new body");
    assert.equal(providers[0]!.provideTextDocumentContent({ scheme: ACP_DIFF_SCHEME, path: "/x", query: "forged" }), undefined);

    // new file (oldText null): the newText side opens alone
    await service.openDiff("/w/new.ts", null, "fresh");
    assert.equal(textCalls.length, 1);
    assert.equal(textCalls[0]!.uri.query, "tok-3");
    assert.equal(providers[0]!.provideTextDocumentContent(textCalls[0]!.uri), "fresh");

    assert.equal(registrations[0]!.scheme, ACP_DIFF_SCHEME);
    service.registration.dispose();
    assert.equal(registrations[0]!.disposed, true, "disposed with the extension context");
  });
});
