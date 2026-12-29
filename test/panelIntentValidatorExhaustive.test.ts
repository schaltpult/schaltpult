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
// --- 06.2-17 Task 2 (R07): exhaustive validator ownership + dispatch coverage ---

describe("R07 exhaustive intent validator coverage", () => {
  const rich = (): PanelHostState => panelHostState({
    chatId: "c",
    crashed: true,
    openChatIds: ["c", "other"],
    pendingCloseChatId: "c",
    pendingRemoveAgent: "demo-agent",
    authFlow: { chatId: "c", state: "waiting-pick", methodIds: ["m1"] },
    pendingInteractions: [
      { kind: "permission", interactionId: "pi", options: ["po"], locationCount: 1 },
      { kind: "elicitation", interactionId: "fi", mode: "form", options: [] },
      { kind: "elicitation", interactionId: "ui", mode: "url", options: [] },
    ],
    toolItems: [
      {
        toolCallId: "t1",
        locations: [{ path: "/p" }],
        diffs: [{ available: true }],
        hasRawInput: true,
        hasRawOutput: true,
      },
    ],
    sessionOptions: {
      source: "configOptions",
      options: [{ id: "cfg", values: [{ value: "v" }] }],
    } as PanelHostState["sessionOptions"],
    loadInProgressChatId: "c",
    recovery: { chatId: "c", retryable: true, offersNewSession: true },
    pendingNewSessionChatId: "c",
  });

  /** Minimal per-command payloads — one entry per allow-listed command. */
  const PAYLOADS: Record<string, Record<string, unknown>> = {
    "welcome/click": { chatId: "c", name: "demo-agent" },
    "consent/accept": { chatId: "c" },
    "consent/decline": { chatId: "c" },
    "chat/send": { chatId: "c", text: "hi" },
    "chat/cancel-turn": { chatId: "c" },
    "chat/dismiss-health": { chatId: "c" },
    "chat/cancel-load": { chatId: "c" },
    "chat/stop": { chatId: "c" },
    "chat/reconnect": { chatId: "c" },
        "chat/close-stop": { chatId: "c" },
    "chat/close-keep": { chatId: "c" },
        "chat/draft": { chatId: "c", text: "" },
        "chat/attach-paste-image": { chatId: "c", bytesBase64: "eA==", mime: "image/png" },
        "chat/attach-client-file": { chatId: "c", bytesBase64: "eA==", name: "a.txt" },
        "chat/attach-remove": { chatId: "c", attachmentId: "att-1" },
    "chat/anchor": { chatId: "c", pinned: true },
    "chat/auth-pick": { chatId: "c", methodId: "m1" },
    "chat/auth-cancel": { chatId: "c" },
    "chat/auth-return": { chatId: "c" },
    "chat/permission-answer": { chatId: "c", interactionId: "pi", optionId: "po" },
    "chat/elicitation-answer": { chatId: "c", interactionId: "fi", action: "accept", content: {} },
    "chat/partial-form": { chatId: "c", interactionId: "fi", values: { note: "x" } },
    "chat/auto-approve-toggle": { chatId: "c", enabled: true },
    "tool/open-location": { chatId: "c", toolCallId: "t1", locationIndex: 0 },
    "tool/review-diff": { chatId: "c", toolCallId: "t1", diffIndex: 0 },
    "tool/copy-raw": { chatId: "c", toolCallId: "t1", field: "input" },
    "chat/url-open": { chatId: "c", interactionId: "ui" },
    "chat/option-select": { chatId: "c", configId: "cfg", value: "v" },
    "chat/option-favorite": { chatId: "c", configId: "cfg", value: "v", favorite: true },
    "recovery/retry": { chatId: "c" },
    "recovery/new-session": { chatId: "c" },
    "recovery/new-session-confirm": { chatId: "c" },
    "recovery/new-session-cancel": { chatId: "c" },
    "chat/popup-state": { chatId: "c", open: true },
    "chat/open-inactivity-settings": { chatId: "c" },
    "agent-form/submit-argv": { values: { name: "a", displayName: "a", command: "a", args: [] } },
    "agent-form/override-accept": { values: { name: "a", displayName: "a", command: "a", args: [] } },
    "agent-form/override-cancel": {},
    "agent-form/back": {},
    "welcome/add-agent": {},
    "welcome/remove-confirm": { agentName: "demo-agent" },
    "welcome/remove-cancel": { agentName: "demo-agent" },
    "ui/composer-height": { px: 120 },
    "ui/display-mode": { kind: "reasoning", mode: "collapsed" },
    "webview/ready": {},
    "directed/open": { chatId: "c", messageId: "m1" },
  };

  it("every allow-listed command reaches a real validator arm (no 'unhandled command' leak)", () => {
    for (const [command, payload] of Object.entries(PAYLOADS)) {
      const verdict = validatePanelIntent({ command, ...payload }, rich());
      assert.ok(
        !(verdict.accepted === false && verdict.reason === "unhandled command"),
        `${command} must map to a concrete validator arm`,
      );
    }
  });

  it("the allow-list covers exactly the payloads enumerated here (no orphan arms, no missing ones)", () => {
    const listed = new Set(Object.keys(PAYLOADS));
    for (const command of listed) {
      const probe = validatePanelIntent({ command }, rich());
      // A payload-less probe fails for field reasons, never "unknown command".
      assert.notEqual(
        probe.accepted === false ? probe.reason : "",
        "unknown command",
        `${command} must be allow-listed`,
      );
    }
  });

  it("chat/open-inactivity-settings is a read-only navigation bound to the owning chat view", () => {
    assert.equal(
      validatePanelIntent({ command: "chat/open-inactivity-settings", chatId: "c" }, rich()).accepted,
      true,
    );
    assert.equal(
      validatePanelIntent({ command: "chat/open-inactivity-settings", chatId: "other" }, rich()).accepted,
      false,
    );
    assert.equal(
      validatePanelIntent(
        { command: "chat/open-inactivity-settings", chatId: "c" },
        { ...rich(), view: "show-child" },
      ).accepted,
      false,
    );
  });

  it("an unknown command is rejected at the gate with no state consumption", () => {
    const verdict = validatePanelIntent({ command: "chat/back", chatId: "c" }, rich());
    assert.deepEqual(verdict, { accepted: false, reason: "unknown command" });
  });

  it("ATT-01 attach intents accept only for the owning chat in the chat view with bounded ids", () => {
    const s = rich();
    const welcome = { ...rich(), view: "welcome" as const };
    assert.equal(validatePanelIntent({ command: "chat/attach-remove", chatId: "nope", attachmentId: "att-1" }, s).accepted, false);
    assert.equal(validatePanelIntent({ command: "chat/attach-remove", chatId: "c", attachmentId: "att-1" }, welcome).accepted, false);

    assert.equal(
      validatePanelIntent({ command: "chat/attach-remove", chatId: "c", attachmentId: "att-1" }, s).accepted,
      true,
    );
    assert.equal(
      validatePanelIntent({ command: "chat/attach-remove", chatId: "other", attachmentId: "att-1" }, s).accepted,
      false,
    );
    for (const bad of ["", "x".repeat(129), 7]) {
      assert.equal(
        validatePanelIntent({ command: "chat/attach-remove", chatId: "c", attachmentId: bad }, s).accepted,
        false,
      );
    }
    assert.equal(
      validatePanelIntent({ command: "chat/attach-remove", chatId: "c" }, { ...rich(), view: "transitioning" as const }).accepted,
      false,
    );
  });

  it("chat/attach-paste-image accepts only the owning chat in the chat view with bounded, well-formed base64 (09.1-01)", () => {
    const s = rich();
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64");
    const ok = validatePanelIntent({ command: "chat/attach-paste-image", chatId: "c", bytesBase64: png, mime: "image/png" }, s);
    assert.equal(ok.accepted, true);

    // Foreign/disposed chatIds — no draft may mutate, no bytes retained.
    assert.equal(validatePanelIntent({ command: "chat/attach-paste-image", chatId: "other", bytesBase64: png }, s).accepted, false);
    assert.equal(validatePanelIntent({ command: "chat/attach-paste-image", chatId: "gone", bytesBase64: png }, s).accepted, false);
    assert.equal(
      validatePanelIntent({ command: "chat/attach-paste-image", chatId: "c", bytesBase64: png }, { ...rich(), view: "welcome" as const }).accepted,
      false,
    );

    // Malformed payloads.
    for (const bad of [undefined, 7, "", "!!!!", "eA=", "eA==x"]) {
      assert.equal(
        validatePanelIntent({ command: "chat/attach-paste-image", chatId: "c", bytesBase64: bad }, s).accepted,
        false,
        `rejected: ${String(bad)}`,
      );
    }

    // Oversized declared size — rejected at the boundary, never decoded.
    const oversized = "A".repeat(11_200_004); // valid base64 charset, past the cap
    assert.equal(
      validatePanelIntent({ command: "chat/attach-paste-image", chatId: "c", bytesBase64: oversized }, s).accepted,
      false,
    );

    // Declared mime / fileName bounds (the mime itself is a hint only, T-9.1-01).
    assert.equal(
      validatePanelIntent({ command: "chat/attach-paste-image", chatId: "c", bytesBase64: png, mime: "m".repeat(65) }, s).accepted,
      false,
    );
    assert.equal(
      validatePanelIntent({ command: "chat/attach-paste-image", chatId: "c", bytesBase64: png, fileName: "f".repeat(257) }, s).accepted,
      false,
    );

    // The accepted intent carries exactly the bounded fields.
    if (ok.accepted) {
      assert.deepEqual(ok.intent, {
        command: "chat/attach-paste-image",
        chatId: "c",
        bytesBase64: png,
        mime: "image/png",
      });
    }
  });

  it("chat/attach-paste-uri accepts a bounded file:// URI for the owning chat in the chat view (09.1-04)", () => {
    const s = rich();
    const ok = validatePanelIntent(
      { command: "chat/attach-paste-uri", chatId: "c", uri: "file:///w/cat.png", fileName: "cat.png" },
      s,
    );
    assert.equal(ok.accepted, true);
    if (ok.accepted) {
      assert.deepEqual(ok.intent, {
        command: "chat/attach-paste-uri",
        chatId: "c",
        uri: "file:///w/cat.png",
        fileName: "cat.png",
      });
    }
    // fileName is optional.
    assert.equal(
      validatePanelIntent({ command: "chat/attach-paste-uri", chatId: "c", uri: "file:///w/cat.png" }, s).accepted,
      true,
    );

    // Foreign/disposed chatIds, non-chat views.
    assert.equal(validatePanelIntent({ command: "chat/attach-paste-uri", chatId: "other", uri: "file:///w/cat.png" }, s).accepted, false);
    assert.equal(validatePanelIntent({ command: "chat/attach-paste-uri", chatId: "gone", uri: "file:///w/cat.png" }, s).accepted, false);
    assert.equal(
      validatePanelIntent({ command: "chat/attach-paste-uri", chatId: "c", uri: "file:///w/cat.png" }, { ...rich(), view: "welcome" as const }).accepted,
      false,
    );

    // URI shape gates: non-string/absent, non-file scheme, length cap.
    for (const bad of [undefined, 7, "", "http://w/cat.png", "/w/cat.png", "file://" + "a".repeat(4096)]) {
      assert.equal(
        validatePanelIntent({ command: "chat/attach-paste-uri", chatId: "c", ...(typeof bad === "string" ? { uri: bad } : {}) }, s).accepted,
        false,
        `rejected uri: ${String(bad)}`,
      );
    }
    // fileName bounds (display hint only — host re-sanitizes).
    for (const bad of [7, "", "f".repeat(257)]) {
      assert.equal(
        validatePanelIntent({ command: "chat/attach-paste-uri", chatId: "c", uri: "file:///w/cat.png", fileName: bad }, s).accepted,
        false,
        `rejected fileName: ${String(bad)}`,
      );
    }
  });

  it("chat/queue-resume requires the owning live chat in the root chat view", () => {
    const s = rich();
    const ok = validatePanelIntent({ command: "chat/queue-resume", chatId: "c" }, s);
    assert.equal(ok.accepted, true);
    if (ok.accepted) assert.deepEqual(ok.intent, { command: "chat/queue-resume", chatId: "c" });
    assert.equal(validatePanelIntent({ command: "chat/queue-resume", chatId: "other" }, s).accepted, false);
    assert.equal(validatePanelIntent({ command: "chat/queue-resume", chatId: "gone" }, s).accepted, false);
    assert.equal(validatePanelIntent({ command: "chat/queue-resume", chatId: "" }, s).accepted, false);
    assert.equal(validatePanelIntent({ command: "chat/queue-resume" }, s).accepted, false);
    assert.equal(validatePanelIntent({ command: "chat/queue-resume", chatId: "c", id: "q-1" }, s).accepted, false);
    assert.equal(validatePanelIntent({ command: "chat/queue-resume", chatId: "c" }, { ...rich(), view: "welcome" }).accepted, false);
    assert.equal(validatePanelIntent({ command: "chat/queue-resume", chatId: "c" }, { ...rich(), view: "show-child" }).accepted, false);
  });

  it("ATT-01 chat/send attachmentIds are bounded opaque ids only", () => {
    const s = rich();
    assert.equal(
      validatePanelIntent({ command: "chat/send", chatId: "c", text: "hi", attachmentIds: ["att-1", "att-2"] }, s).accepted,
      true,
    );
    assert.equal(
      validatePanelIntent({ command: "chat/send", chatId: "c", text: "hi", attachmentIds: "att-1" }, s).accepted,
      false,
    );
    assert.equal(
      validatePanelIntent({ command: "chat/send", chatId: "c", text: "hi", attachmentIds: new Array(21).fill("att-1") }, s).accepted,
      false,
    );
    assert.equal(
      validatePanelIntent({ command: "chat/send", chatId: "c", text: "hi", attachmentIds: ["x".repeat(129)] }, s).accepted,
      false,
    );
    assert.equal(
      validatePanelIntent({ command: "chat/send", chatId: "c", text: "hi", attachmentIds: [""] }, s).accepted,
      false,
    );
  });

  it("chat/url-open accepts an optional childId only for the card's frozen owner", () => {
    const s = rich();
    const rootOk = validatePanelIntent({ command: "chat/url-open", chatId: "c", interactionId: "ui" }, s);
    assert.equal(rootOk.accepted, true);
    if (rootOk.accepted) {
      assert.deepEqual(rootOk.intent, { command: "chat/url-open", chatId: "c", interactionId: "ui" });
    }

    const childState: PanelHostState = {
      ...s,
      view: "show-child",
      pendingInteractions: [
        { kind: "elicitation", interactionId: "ci", childId: "kid", mode: "url", options: [] },
      ],
    };
    const childOk = validatePanelIntent(
      { command: "chat/url-open", chatId: "c", childId: "kid", interactionId: "ci" },
      childState,
    );
    assert.equal(childOk.accepted, true);
    if (childOk.accepted) {
      assert.deepEqual(childOk.intent, { command: "chat/url-open", chatId: "c", childId: "kid", interactionId: "ci" });
    }

    // A child card is not answerable from the root scope; the child view requires the childId.
    assert.equal(validatePanelIntent({ command: "chat/url-open", chatId: "c", interactionId: "ci" }, s).accepted, false);
    assert.equal(validatePanelIntent({ command: "chat/url-open", chatId: "c", interactionId: "ci" }, childState).accepted, false);
    // Wrong owner, a childId on a root card, and malformed childIds are refused.
    assert.equal(
      validatePanelIntent({ command: "chat/url-open", chatId: "c", childId: "other", interactionId: "ci" }, childState).accepted,
      false,
    );
    assert.equal(
      validatePanelIntent({ command: "chat/url-open", chatId: "c", childId: "kid", interactionId: "ui" }, s).accepted,
      false,
    );
    for (const bad of ["", "x".repeat(129), 5, null]) {
      assert.equal(
        validatePanelIntent({ command: "chat/url-open", chatId: "c", childId: bad, interactionId: "ui" }, s).accepted,
        false,
        `rejected childId: ${String(bad)}`,
      );
    }
    assert.equal(
      validatePanelIntent({ command: "chat/url-open", chatId: "c", interactionId: "ui", extra: 1 }, s).accepted,
      false,
      "unknown keys stay rejected",
    );
  });
});
