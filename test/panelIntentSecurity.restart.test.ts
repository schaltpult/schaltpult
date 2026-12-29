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
describe("T-08-05 restart intent security", () => {
  function state(overrides: Partial<PanelHostState> = {}): PanelHostState {
    return panelHostState({
      chatId: "c",
      openChatIds: ["c"],
      restartOfferedChatId: "c",
      ...overrides,
    });
  }

  it("recovery/restart-request requires the host-owned offer fact for the owning chat", () => {
    assert.equal(validatePanelIntent({ command: "recovery/restart-request", chatId: "c" }, state()).accepted, true);
    assert.equal(
      validatePanelIntent({ command: "recovery/restart-request", chatId: "other" }, state()).accepted,
      false, "cross-chat request rejected",
    );
    assert.equal(
      validatePanelIntent({ command: "recovery/restart-request", chatId: "c" }, state({ restartOfferedChatId: undefined })).accepted,
      false, "no host offer — nothing to request",
    );
    assert.equal(
      validatePanelIntent({ command: "recovery/restart-request", chatId: "c" }, state({ restartOfferedChatId: "other" })).accepted,
      false, "the offer belongs to another chat",
    );
    assert.equal(
      validatePanelIntent({ command: "recovery/restart-request", chatId: "c" }, state({ view: "welcome", chatId: "" })).accepted,
      false, "outside the chat view",
    );
  });

  it("malformed restart primitives never mutate state", () => {
    for (const bad of [
      { command: "recovery/restart-request" },
      { command: "recovery/restart-request", chatId: 42 },
      { command: "recovery/restart-request", chatId: "" },
      { command: "recovery/restart-confirm", chatId: "c" },
      { command: "recovery/restart-cancel", chatId: "c", extra: true },
    ]) {
      assert.equal(validatePanelIntent(bad, state()).accepted, false, JSON.stringify(bad));
    }
    // FIX-25: a forged generation field is REJECTED by the strict-key policy
    // before any state access — never read as authority (the host offer fact
    // alone decides, verified by the source guard above).
    assert.equal(
      validatePanelIntent({ command: "recovery/restart-request", chatId: "c", generation: 99 }, state()).accepted,
      false,
      "unexpected field: generation",
    );
  });

  it("confirm/cancel require the live host confirmation lease — a forged generation never substitutes", () => {
    const armed = state({ pendingRestartChatId: "c" });
    assert.equal(validatePanelIntent({ command: "recovery/restart-confirm", chatId: "c" }, armed).accepted, true);
    assert.equal(validatePanelIntent({ command: "recovery/restart-cancel", chatId: "c" }, armed).accepted, true);
    assert.equal(
      validatePanelIntent({ command: "recovery/restart-confirm", chatId: "c" }, state()).accepted,
      false, "no lease — a repeated/stale confirm is rejected",
    );
    assert.equal(
      validatePanelIntent({ command: "recovery/restart-confirm", chatId: "other" }, armed).accepted,
      false, "cross-chat lease rejected",
    );
    assert.equal(
      validatePanelIntent({ command: "recovery/restart-confirm", chatId: "c" }, state({ pendingRestartChatId: "other" })).accepted,
      false, "stale lease for a replaced/closed chat",
    );
    assert.equal(
      validatePanelIntent({ command: "recovery/restart-confirm", chatId: "c", generation: "1" }, armed).accepted,
      false, "FIX-25: the forged generation key itself is rejected (unexpected field) — never read as authority",
    );
    // 21-03 (§11, CR-01): the lease is confirmable ONLY from show-chat —
    // the restricted child view must never confirm a root-level restart.
    assert.equal(
      validatePanelIntent(
        { command: "recovery/restart-confirm", chatId: "c" },
        state({ view: "show-child", pendingRestartChatId: "c" }),
      ).accepted,
      false, "restart-confirm outside the chat view",
    );
    assert.equal(
      validatePanelIntent(
        { command: "recovery/restart-cancel", chatId: "c" },
        state({ view: "show-child", pendingRestartChatId: "c" }),
      ).accepted,
      false, "restart-cancel outside the chat view",
    );
  });

  it("panel: a stale restart confirmation after a replacement cannot restart again", async () => {
    const reg = fakeRegistry();
    const h = loadPanel(reg, true);
    const chatId = await startOneChat(h);
    const chat = reg.get(chatId)!.chat as FakeChat;
    chat.turnPhase = "cancelRequested"; // a live, never-settling cancellation
    await h.receive({ command: "chat/cancel-turn", chatId, generation: 1, turnToken: 1 });
    // Arm the confirmation, then the turn settles (idle) before confirming.
    chat.turnPhase = "running";
    await h.receive({ command: "recovery/restart-request", chatId });
    chat.turnPhase = "idle";
    await h.receive({ command: "recovery/restart-confirm", chatId });
    assert.equal(chat.reconnectCalls, 0, "an ineligible confirmation never restarts");
    // The consumed lease also rejects a repeated confirm outright.
    chat.turnPhase = "running";
    await h.receive({ command: "recovery/restart-confirm", chatId });
    assert.equal(chat.reconnectCalls, 0);
    await reg.registry.close(chatId);
  });
});
