import { MAX_TOOL_CALL_ID_LENGTH } from "../src/domain/acpProjection.js";
import { completeChat } from "./support/fakeChat.js";
import assert from "node:assert/strict";
import { panelHostState } from "./support/panelHostState.js";
import { hostDepsStub } from "./support/panelStubs.js";
import { deferred } from "./support/deferred.js";
import { flushTwice } from "./support/panelHostHarness.js";
import type { ChatAggregate, ChatAggregateArgs, ChatViewState } from "../src/chat/chatTypes.js";
import { fixturePanelService } from "./support/chatServiceFixture.js";
import { createRecordingLog, type RecordedLogLine } from "./support/recordingLog.js";
import type { ChatRegistry, ChatRegistryChange } from "../src/chat/chatRegistry.js";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import type { ConsentStore } from "../src/discovery/consent.js";
import type { WorkingDirResult } from "../src/util/workingDir.js";
import type { RemovalHandle } from "../src/vscode/agentManagementController.js";
import { validatePanelIntent, type PanelHostState } from "../src/wire/intentValidator.js";
import type { ToolItemGate } from "../src/wire/protocol.js";
import { createVscodeApi, withCompiledPanelModule } from "./support/vscodeStub.js";
import { PANEL_LOG_PREFIX } from "../src/vscode/panelLog.js";
import { PROMPT_TOO_LONG_REASON } from "../src/wire/intentRules/chat.js";
import {
  ENTRY,
  activate,
  closeRequest,
  fakeChat,
  fakeRegistry,
  loadPanel,
  renameConversation,
  settle,
  startChatAndGoBack,
  startChatAndShowWelcome,
  startOneChat,
  type FakeChat,
  type PanelHarness,
} from "./support/panelIntentSecurityHarness.js";
// --- 05-05: tool-row editor-action intents (open-location / review-diff / copy-raw) ---

describe("open-location & review diff intent security", () => {
  const TOOL_ITEMS: ToolItemGate[] = [
    {
      toolCallId: "call_1",
      locations: [{ path: "/ws/a.ts", line: 3 }, { path: "/ws/b.ts" }],
      diffs: [{ available: true }, { available: false }],
      hasRawInput: true,
      hasRawOutput: false,
    },
  ];

  function state(overrides: Partial<PanelHostState> = {}): PanelHostState {
    return panelHostState({
      chatId: "c",
      openChatIds: ["c"],
      pendingInteractions: [
        { kind: "permission", interactionId: "i1", options: ["allow"], locationCount: 1 },
      ],
      toolItems: TOOL_ITEMS,
      ...overrides,
    });
  }

  it("tool-row open-location: bounded ids validated against the stored item", () => {
    const ok = validatePanelIntent(
      { command: "tool/open-location", chatId: "c", toolCallId: "call_1", locationIndex: 1 },
      state(),
    );
    assert.deepEqual(ok, {
      accepted: true,
      intent: { command: "tool/open-location", chatId: "c", toolCallId: "call_1", locationIndex: 1 },
    });
    assert.equal(
      validatePanelIntent({ command: "tool/open-location", chatId: "c", toolCallId: "call_1", locationIndex: 2 }, state()).accepted,
      false, "out-of-range index",
    );
    assert.equal(
      validatePanelIntent({ command: "tool/open-location", chatId: "c", toolCallId: "call_1", locationIndex: -1 }, state()).accepted,
      false, "negative index",
    );
    assert.equal(
      validatePanelIntent({ command: "tool/open-location", chatId: "c", toolCallId: "stale", locationIndex: 0 }, state()).accepted,
      false, "stale toolCallId",
    );
    assert.equal(
      validatePanelIntent({ command: "tool/open-location", chatId: "other", toolCallId: "call_1", locationIndex: 0 }, state()).accepted,
      false, "foreign chatId",
    );
    assert.equal(
      validatePanelIntent({ command: "tool/open-location", chatId: "c", toolCallId: "call_1", locationIndex: 0, path: "/etc/passwd" }, state())
        .accepted,
      false,
      "unknown keys are rejected by the strict-key policy (FIX-25) — never read, never echoed",
    );
    assert.equal(
      validatePanelIntent({ command: "tool/open-location", chatId: "c", toolCallId: "call_1", locationIndex: 0 }, state())
        .accepted,
      true,
    );
    const accepted = validatePanelIntent(
      { command: "tool/open-location", chatId: "c", toolCallId: "call_1", locationIndex: 0 },
      state(),
    ) as { accepted: true; intent: Record<string, unknown> };
    assert.equal(accepted.intent.path, undefined, "no path field is ever read or echoed");
  });

  it("permission-card open-location: index bounds-checked against the card's captured locations", () => {
    const ok = validatePanelIntent(
      { command: "tool/open-location", chatId: "c", interactionId: "i1", index: 0 },
      state(),
    );
    assert.equal(ok.accepted, true);
    assert.equal(
      validatePanelIntent({ command: "tool/open-location", chatId: "c", interactionId: "i1", index: 5 }, state()).accepted,
      false, "forged locationIndex rejected",
    );
    assert.equal(
      validatePanelIntent({ command: "tool/open-location", chatId: "c", interactionId: "unknown", index: 0 }, state()).accepted,
      false, "unknown interaction",
    );
    assert.equal(
      validatePanelIntent({ command: "tool/open-location", chatId: "other", interactionId: "i1", index: 0 }, state()).accepted,
      false, "foreign chatId",
    );
  });

  it("settled permission-card open-location: accepted within the projected location count, bounded and scoped", () => {
    const settled = state({
      settledPermissions: [
        { interactionId: "s-root", locationCount: 2 },
        { interactionId: "s-kid", childId: "kid", locationCount: 1 },
      ],
    });
    const ok = validatePanelIntent(
      { command: "tool/open-location", chatId: "c", interactionId: "s-root", index: 1 },
      settled,
    );
    assert.deepEqual(ok, {
      accepted: true,
      intent: { command: "tool/open-location", chatId: "c", interactionId: "s-root", index: 1 },
    });
    for (const [label, payload] of [
      ["out-of-range index", { command: "tool/open-location", chatId: "c", interactionId: "s-root", index: 2 }],
      ["negative index", { command: "tool/open-location", chatId: "c", interactionId: "s-root", index: -1 }],
      ["non-integer index", { command: "tool/open-location", chatId: "c", interactionId: "s-root", index: 0.5 }],
      ["unknown interaction", { command: "tool/open-location", chatId: "c", interactionId: "s-unknown", index: 0 }],
      ["foreign chatId", { command: "tool/open-location", chatId: "other", interactionId: "s-root", index: 0 }],
      ["unknown key path", { command: "tool/open-location", chatId: "c", interactionId: "s-root", index: 0, path: "/etc/passwd" }],
    ] as const) {
      assert.equal(validatePanelIntent(payload, settled).accepted, false, label);
    }
    // Scope: the child-view projection only carries the displayed child's settled card.
    const childScope = state({
      view: "show-child",
      settledPermissions: [{ interactionId: "s-kid", childId: "kid", locationCount: 1 }],
    });
    assert.equal(
      validatePanelIntent({ command: "tool/open-location", chatId: "c", interactionId: "s-kid", index: 0 }, childScope).accepted,
      true,
      "the displayed child's settled card opens from the child view",
    );
    assert.equal(
      validatePanelIntent({ command: "tool/open-location", chatId: "c", interactionId: "s-root", index: 0 }, childScope).accepted,
      false,
      "a root settled card is out of scope in the child view",
    );
  });

  it("a settled permission card never authorizes an answer intent", () => {
    const settled = state({ settledPermissions: [{ interactionId: "s-root", locationCount: 1 }] });
    const verdict = validatePanelIntent(
      { command: "chat/permission-answer", chatId: "c", interactionId: "s-root", optionId: "allow" },
      settled,
    );
    assert.equal(verdict.accepted, false, "answers still require a pending permission card");
    assert.equal(
      validatePanelIntent({ command: "chat/permission-answer", chatId: "c", interactionId: "i1", optionId: "allow" }, state()).accepted,
      true,
      "the still-pending card answers as before",
    );
  });

  it("review-diff: unavailable/truncated diffs are rejected with that reason", () => {
    const verdict = validatePanelIntent(
      { command: "tool/review-diff", chatId: "c", toolCallId: "call_1", diffIndex: 1 },
      state(),
    );
    assert.equal(verdict.accepted, false);
    assert.equal((verdict as { reason: string }).reason, "diff is unavailable (content missing or truncated)");

    const ok = validatePanelIntent(
      { command: "tool/review-diff", chatId: "c", toolCallId: "call_1", diffIndex: 0 },
      state(),
    );
    assert.deepEqual(ok, {
      accepted: true,
      intent: { command: "tool/review-diff", chatId: "c", toolCallId: "call_1", diffIndex: 0 },
    });
    assert.equal(
      validatePanelIntent({ command: "tool/review-diff", chatId: "c", toolCallId: "call_1", diffIndex: 9 }, state()).accepted,
      false, "out-of-range diffIndex",
    );
    assert.equal(
      validatePanelIntent({ command: "tool/review-diff", chatId: "other", toolCallId: "call_1", diffIndex: 0 }, state()).accepted,
      false, "foreign chatId",
    );
  });

  it("copy-raw: field validated against what the stored item actually has", () => {
    const ok = validatePanelIntent(
      { command: "tool/copy-raw", chatId: "c", toolCallId: "call_1", field: "input" },
      state(),
    );
    assert.equal(ok.accepted, true);
    const missing = validatePanelIntent(
      { command: "tool/copy-raw", chatId: "c", toolCallId: "call_1", field: "output" },
      state(),
    );
    assert.equal(missing.accepted, false, "no raw output stored");
    assert.equal(
      validatePanelIntent({ command: "tool/copy-raw", chatId: "c", toolCallId: "call_1", field: "path" }, state()).accepted,
      false, "invalid field",
    );
    assert.equal(
      validatePanelIntent({ command: "tool/copy-raw", chatId: "other", toolCallId: "call_1", field: "input" }, state()).accepted,
      false, "foreign chatId",
    );
  });

  it("accepts a long tool call id up to the shared limit", () => {
    for (const [length, accepted] of [[257, true], [MAX_TOOL_CALL_ID_LENGTH, true], [MAX_TOOL_CALL_ID_LENGTH + 1, false]] as const) {
      const toolCallId = "x".repeat(length);
      const stored = state({ toolItems: state().toolItems!.map(item => ({ ...item, toolCallId })) });
      for (const payload of [
        { command: "tool/open-location", chatId: "c", toolCallId, locationIndex: 0 },
        { command: "tool/review-diff", chatId: "c", toolCallId, diffIndex: 0 },
        { command: "tool/copy-raw", chatId: "c", toolCallId, field: "input" },
      ]) assert.equal(validatePanelIntent(payload, stored).accepted, accepted, `${payload.command} ${length}`);
    }
  });

  it("without stored tool items (older fixtures), the tool-row intents are rejected", () => {
    const bare = validatePanelIntent(
      { command: "tool/open-location", chatId: "c", toolCallId: "call_1", locationIndex: 0 },
      state({ toolItems: undefined }),
    );
    assert.equal(bare.accepted, false, "no stored tool item for this toolCallId");
  });
});
