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
describe("B05/U06 recovery intent security", () => {
  const REC = { chatId: "c", retryable: true, offersNewSession: true };

  function state(overrides: Partial<PanelHostState> = {}): PanelHostState {
    return panelHostState({
      chatId: "c",
      openChatIds: ["c"],
      recovery: REC,
      ...overrides,
    });
  }

  it("recovery/retry requires the owning chat AND a retryable recovery state", () => {
    assert.equal(validatePanelIntent({ command: "recovery/retry", chatId: "c" }, state()).accepted, true);
    assert.equal(
      validatePanelIntent({ command: "recovery/retry", chatId: "other" }, state()).accepted,
      false, "cross-chat retry rejected",
    );
    assert.equal(
      validatePanelIntent({ command: "recovery/retry", chatId: "c" }, state({ recovery: { chatId: "c", retryable: false, offersNewSession: true } })).accepted,
      false, "proven-gone / unsupported offers no retry",
    );
    assert.equal(
      validatePanelIntent({ command: "recovery/retry", chatId: "c" }, state({ recovery: undefined })).accepted,
      false, "no recovery state — no retry",
    );
    assert.equal(
      validatePanelIntent({ command: "recovery/retry", chatId: "c" }, state({ view: "welcome", chatId: "" })).accepted,
      false, "outside the chat view",
    );
  });

  it("recovery/new-session requires the owning chat with an offered new session", () => {
    assert.equal(validatePanelIntent({ command: "recovery/new-session", chatId: "c" }, state()).accepted, true);
    assert.equal(
      validatePanelIntent({ command: "recovery/new-session", chatId: "other" }, state()).accepted,
      false, "cross-chat new-session rejected",
    );
    assert.equal(
      validatePanelIntent({ command: "recovery/new-session", chatId: "c" }, state({ recovery: { chatId: "c", retryable: true, offersNewSession: false } })).accepted,
      false, "new session not offered",
    );
    assert.equal(
      validatePanelIntent({ command: "recovery/new-session", chatId: "c" }, state({ recovery: undefined })).accepted,
      false, "no recovery state",
    );
  });

  it("the new-session confirmation is consumed exactly once (T-06.2-09)", () => {
    const armed = state({ pendingNewSessionChatId: "c" });
    assert.equal(validatePanelIntent({ command: "recovery/new-session-confirm", chatId: "c" }, armed).accepted, true);
    assert.equal(validatePanelIntent({ command: "recovery/new-session-cancel", chatId: "c" }, armed).accepted, true);
    // Unarmed / stale / cross-chat choices are rejected.
    assert.equal(
      validatePanelIntent({ command: "recovery/new-session-confirm", chatId: "c" }, state()).accepted,
      false, "no consumed confirmation pending",
    );
    assert.equal(
      validatePanelIntent({ command: "recovery/new-session-confirm", chatId: "other" }, armed).accepted,
      false, "cross-chat confirmation rejected",
    );
    assert.equal(
      validatePanelIntent({ command: "recovery/new-session-confirm", chatId: "c" }, state({ pendingNewSessionChatId: "other" })).accepted,
      false, "stale confirmation for another chat",
    );
  });

  it("panel: Retry targets the owning chat's retained establishment — forged retries are no-ops", async () => {
    const reg = fakeRegistry();
    const h = loadPanel(reg, true);
    const chatId = await startOneChat(h);
    const chat = reg.get(chatId)!.chat;
    chat.bindingState = "failed-open";
    chat.bindingReason = "error";
    chat.bindingIntentKind = "historical-open";
    reg.notifyLifecycle("error");

    await h.receive({ command: "recovery/retry", chatId });
    assert.equal(chat.retryEstablishmentCalls, 1, "valid retry re-issues the original establishment");

    await h.receive({ command: "recovery/retry", chatId: "forged" });
    await h.receive({ command: "recovery/retry" });
    assert.equal(chat.retryEstablishmentCalls, 1, "forged retries never reach the aggregate");

    // A proven-gone binding offers no retry at all.
    chat.bindingReason = "gone";
    reg.notifyLifecycle("error");
    await h.receive({ command: "recovery/retry", chatId });
    assert.equal(chat.retryEstablishmentCalls, 1, "gone offers no misleading retry");
  });

  it("panel: confirmed new session creates a separate tab and transfers the draft only after success", async () => {
    const reg = fakeRegistry();
    const h = loadPanel(reg, true);
    const chatId = await startOneChat(h);
    const chat = reg.get(chatId)!.chat;
    chat.bindingState = "failed-open";
    chat.bindingReason = "error";
    chat.bindingIntentKind = "historical-open";
    reg.notifyLifecycle("error");
    await h.receive({ command: "chat/draft", chatId, text: "unsent words" });

    await h.receive({ command: "recovery/new-session", chatId });
    const confirmCard = [...h.posts].reverse().find((p) => p.t === "recovery") as { confirmNewSession?: boolean } | undefined;
    assert.ok(confirmCard, "arming posts the confirmation card");
    assert.equal(confirmCard!.confirmNewSession, true);

    // Unconfirmed duplicates cannot create anything.
    await h.receive({ command: "recovery/new-session-confirm", chatId: "forged" });
    assert.equal(reg.openIds.length, 1, "no chat created by a forged confirmation");

    await h.receive({ command: "recovery/new-session-confirm", chatId });
    assert.equal(reg.openIds.length, 2, "separate tab created, original kept open");
    assert.ok(reg.openIds.includes(chatId), "original failed context stays inspectable");
    const shown = h.lastView("show-chat");
    assert.notEqual(shown!.chatId, chatId, "the fresh conversation is focused");
    assert.equal(shown!.draft, "unsent words", "draft transferred to the new tab only after success");

    // Consumed confirmation — a duplicate confirm is a no-op.
    const opens = reg.openIds.length;
    await h.receive({ command: "recovery/new-session-confirm", chatId });
    assert.equal(reg.openIds.length, opens, "confirmation consumed exactly once");
  });

  it("panel: failed new-session creation preserves the original draft and tab", async () => {
    const reg = fakeRegistry();
    const h = loadPanel(reg, true);
    const chatId = await startOneChat(h);
    const chat = reg.get(chatId)!.chat;
    chat.bindingState = "failed-open";
    chat.bindingReason = "error";
    chat.bindingIntentKind = "historical-open";
    reg.notifyLifecycle("error");
    await h.receive({ command: "chat/draft", chatId, text: "precious draft" });
    // The NEXT registered chat fails to start — the creation path fails.
    reg.failNextStart("spawn failed");

    await h.receive({ command: "recovery/new-session", chatId });
    await h.receive({ command: "recovery/new-session-confirm", chatId });
    assert.equal(reg.openIds.includes(chatId), true, "original tab preserved on failed creation");

    // The retained draft still guards the original tab: closing it shows the
    // Stop/Keep card rather than closing silently (draft non-empty).
    await closeRequest(chatId, h);
    const card = [...h.posts].reverse().find((p) => p.t === "close/confirm") as { chatId?: string } | undefined;
    assert.ok(card, "original draft preserved (close needs confirmation)");
    assert.equal(card!.chatId, chatId);
  });

  it("panel: recovery card state distinguishes retryable, unsupported and gone with host-computed kinds", async () => {
    const reg = fakeRegistry();
    const h = loadPanel(reg, true);
    const chatId = await startOneChat(h);
    const chat = reg.get(chatId)!.chat;

    chat.bindingState = "failed-open";
    chat.bindingReason = "error";
    chat.bindingIntentKind = "historical-open";
    reg.notifyLifecycle("error");
    let card = [...h.posts].reverse().find((p) => p.t === "recovery") as { kind?: string } | undefined;
    assert.equal(card!.kind, "open-failed");

    chat.bindingIntentKind = "reconnect-restore";
    reg.notifyLifecycle("error");
    card = [...h.posts].reverse().find((p) => p.t === "recovery") as { kind?: string } | undefined;
    assert.equal(card!.kind, "restore-failed");

    chat.bindingReason = "unsupported";
    reg.notifyLifecycle("error");
    card = [...h.posts].reverse().find((p) => p.t === "recovery") as { kind?: string } | undefined;
    assert.equal(card!.kind, "unsupported");

    chat.bindingState = "established";
    reg.notifyLifecycle("ready");
    card = [...h.posts].reverse().find((p) => p.t === "recovery") as { kind?: string } | undefined;
    assert.equal(card!.kind, "none", "no card once recovered");
  });
});
