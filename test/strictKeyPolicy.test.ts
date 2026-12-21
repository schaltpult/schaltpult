// FIX-25 (T-30-03): table-driven unknown-key policy over EVERY command of
// every surface. Each row drives the real compiled validator with one extra
// unknown key (rejection must name the key) and one known-key control
// (must not fail with an unexpected-field reason). Pure node — no DOM,
// no child processes.
import assert from "node:assert/strict";
import { PANEL_COMMANDS, AGENTS_COMMANDS, OVERVIEW_COMMANDS } from "../src/protocol/intentSurface.js";
import { validatePanelIntent, type PanelHostState } from "../src/wire/intentValidator.js";
import { validateAgentsIntent, type AgentsValidatorState } from "../src/agentsView/intentValidator.js";
import { validateOverviewIntent, type OverviewHostState } from "../src/agentOverview/overviewIntentValidator.js";
import { validateCommandAuthority } from "../src/server/commandAuthority.js";
import type { AuthorityFacts } from "../src/server/authority/types.js";

const UNKNOWN_KEY = "forgedExtraField";
const NON_FIELD_VALUE = "forged-value";

const agentsState: AgentsValidatorState = {
  agentNames: ["agent-a"],
  sessionIds: ["s1"],
  sessionRows: [{ agentName: "agent-a", cwd: "/w", sessionId: "s1" }],
};

const overviewState = (): OverviewHostState => ({
  openChatIds: ["chat-1"],
  restartOfferedChatIds: ["chat-1"],
  childIdsByChat: { "chat-1": ["child-1"] },
});

const panelState = (): PanelHostState =>
  ({
    view: "show-chat",
    chatId: "chat-1",
    live: true,
    crashed: true,
    openChatIds: ["chat-1"],
    pendingCloseChatId: "chat-1",
    pendingRemoveAgent: "agent-a",
    authFlow: { chatId: "chat-1", state: "waiting-pick", methodIds: ["m1"] },
    pendingInteractions: [
      { kind: "permission", interactionId: "i1", options: ["opt-1"], locationCount: 1 },
      { kind: "elicitation", interactionId: "i2", options: [], mode: "url" },
      { kind: "elicitation", interactionId: "i3", options: [], mode: "form" },
    ],
    toolItems: [
      {
        toolCallId: "t1",
        locations: [{ path: "/w/f", line: 1 }],
        diffs: [{ available: true }],
        hasRawInput: true,
        hasRawOutput: true,
      },
    ],
    sessionOptions: null,
    loadInProgressChatId: "chat-1",
    recovery: { chatId: "chat-1", retryable: true, offersNewSession: true },
    pendingNewSessionChatId: "chat-1",
    restartOfferedChatId: "chat-1",
    pendingRestartChatId: "chat-1",
    launcher: { cwdDir: null, returnChatId: "chat-1" },
    childIdsByChat: { "chat-1": ["child-1"] },
  }) as unknown as PanelHostState;

/** One recognized payload body per command (the keys its validator branch reads). */
function payloadFor(command: string): Record<string, unknown> {
  const withChat = { command, chatId: "chat-1" };
  const withAgent = { command, agentName: "agent-a" };
  switch (command) {
    case "welcome/click":
      return { command, name: "agent-a" };
    case "welcome/change-folder":
    case "welcome/launcher-cancel":
      return { ...panelState().launcher === undefined ? { command } : { command } };
    case "consent/accept":
    case "consent/decline":
      return withChat;
    case "chat/send":
      return { command, chatId: "chat-1", text: "hi" };
    case "chat/draft":
      return { command, chatId: "chat-1", text: "d" };
    case "chat/attach":
      return withChat;
    case "chat/attach-paste-image":
      return { command, chatId: "chat-1", bytesBase64: "QUJD" };
    case "chat/attach-paste-uri":
      return { command, chatId: "chat-1", uri: "file:///w/f" };
    case "chat/attach-client-file":
      return { command, chatId: "chat-1", bytesBase64: "QUJD", name: "f.txt" };
    case "chat/attach-remove":
      return { command, chatId: "chat-1", attachmentId: "a1" };
    case "chat/anchor":
      return { command, chatId: "chat-1", pinned: false };
    case "chat/auth-pick":
      return { command, chatId: "chat-1", methodId: "m1" };
    case "chat/auth-cancel":
    case "chat/auth-return":
      return withChat;
    case "chat/permission-answer":
      // childId omitted: the root-targeted form. (The child-targeted form
      // carries childId and is exercised in the subagents suites.)
      return { command, chatId: "chat-1", interactionId: "i1", optionId: "opt-1" };
    case "chat/elicitation-answer":
      return { command, chatId: "chat-1", interactionId: "i3", action: "cancel" };
    case "chat/auto-approve-toggle":
      return { command, chatId: "chat-1", enabled: true };
    case "tool/open-location":
      return { command, chatId: "chat-1", toolCallId: "t1", locationIndex: 0 };
    case "tool/review-diff":
      return { command, chatId: "chat-1", toolCallId: "t1", diffIndex: 0 };
    case "tool/copy-raw":
      return { command, chatId: "chat-1", toolCallId: "t1", field: "input" };
    case "chat/url-open":
      return { command, chatId: "chat-1", interactionId: "i2" };
    case "chat/option-select":
      return { command, chatId: "chat-1", configId: "mode", value: "m" };
    case "chat/option-favorite":
      return { command, chatId: "chat-1", configId: "cfg", value: "v", favorite: true };
    case "chat/popup-state":
      return { command, chatId: "chat-1", open: true };
    case "ui/composer-height":
      return { command, px: 200 };
    case "ui/display-mode":
      return { command, kind: "tool", mode: "show" };
    case "agent-form/submit-argv":
      return { command, values: { name: "n", displayName: "d", command: "c", args: [] } };
    case "welcome/remove-confirm":
    case "welcome/remove-cancel":
      return withAgent;
    case "child/cancel-work":
      return { command, chatId: "chat-1", childId: "child-1" };
    case "child/select":
      return { command, chatId: "chat-1" };
    case "directed/open":
      return { command, chatId: "chat-1", messageId: "m1" };
    case "agents/toggle-expand":
    case "agents/refresh":
    case "agents/edit":
    case "agents/remove":
    case "agents/load-more":
    case "agents/consent":
    case "agents/authenticate":
    case "agents/retry":
    case "agents/choose-folder-hint":
      return withAgent;
    case "agents/copy-session-id":
    case "agents/forget-session":
      return { command, sessionId: "s1" };
    case "agents/open-session":
    case "agents/copy-result":
      return { command, agentName: "agent-a", cwd: "/w", sessionId: "s1", ...(command === "agents/copy-result" ? { outcome: "copied" } : {}) };
    case "overview/local-ui":
      return { command, open: true };
    case "overview/activate":
    case "overview/cancel-turn":
    case "overview/restart-request":
    case "overview/close-request":
    case "overview/close-confirm":
    case "overview/close-cancel":
      return withChat;
    case "overview/start":
    case "overview/next-input":
      return { command };
    case "overview/rename":
      return { command, chatId: "chat-1", title: "t" };
    case "overview/select-child":
    case "overview/toggle-expand":
    case "overview/toggle-idle-group":
    case "overview/child-cancel":
      return { command, chatId: "chat-1", childId: "child-1" };
    default:
      return { command };
  }
}

type Row = {
  surface: "panel" | "agentsView" | "agentOverview";
  command: string;
  validate: (raw: unknown) => { accepted: false; reason: string } | { accepted: true };
};

const ROWS: Row[] = [
  ...PANEL_COMMANDS.map((command) => ({
    surface: "panel" as const,
    command,
    validate: (raw: unknown) => validatePanelIntent(raw, panelState()),
  })),
  ...AGENTS_COMMANDS.map((command) => ({
    surface: "agentsView" as const,
    command,
    validate: (raw: unknown) => validateAgentsIntent(raw, agentsState),
  })),
  ...OVERVIEW_COMMANDS.map((command) => ({
    surface: "agentOverview" as const,
    command,
    validate: (raw: unknown) => validateOverviewIntent(raw, overviewState()),
  })),
];

describe("strict unknown-key policy over every command (FIX-25)", () => {
  for (const { surface, command, validate } of ROWS) {
    it(`${surface} ${command}: an extra unknown key rejects naming the key`, () => {
      const payload = payloadFor(command);
      payload[UNKNOWN_KEY] = NON_FIELD_VALUE;
      const verdict = validate({ ...payload });
      assert.ok(!verdict.accepted, `${surface}/${command} accepted a payload carrying "${UNKNOWN_KEY}"`);
      assert.ok(!verdict.accepted);
      if (verdict.accepted) return;
      assert.strictEqual(verdict.reason, `unexpected field: ${UNKNOWN_KEY}`);
    });
  }

  it(`covers every command of every surface (${ROWS.length} rows)`, () => {
    assert.strictEqual(ROWS.length, PANEL_COMMANDS.length + AGENTS_COMMANDS.length + OVERVIEW_COMMANDS.length);
  });

  it("known-key control: the same payloads without the forged key never fail on an unexpected-field reason", () => {
    for (const { command, validate } of ROWS) {
      const verdict = validate(payloadFor(command));
      if (!verdict.accepted && verdict.reason.startsWith("unexpected field:")) {
        assert.fail(`${command}: known-key control rejected as unknown key: ${verdict.reason}`);
      }
    }
  });

  it("chat/option-favorite: the four-key payload is recognized and a forged key is named", () => {
    const command = "chat/option-favorite";
    const complete = { command, chatId: "chat-1", configId: "cfg", value: "v", favorite: true };
    const forged = validatePanelIntent({ ...complete, [UNKNOWN_KEY]: NON_FIELD_VALUE }, panelState());
    assert.ok(!forged.accepted);
    if (!forged.accepted) {
      assert.strictEqual(forged.reason, `unexpected field: ${UNKNOWN_KEY}`);
    }
    // panelState() carries no session options, so a complete payload may fail
    // for state reasons — never for the key set.
    const control = validatePanelIntent(complete, panelState());
    assert.ok(
      control.accepted || !control.reason.startsWith("unexpected field:"),
      `complete payload rejected as unknown key: ${control.accepted ? "" : control.reason}`,
    );
  });
});

// 49-07 (D-01/T-49-17): the standalone handshake carries `resumeToken`. The
// authority chain strips it before the shared strict-key validator, so the
// handshake passes while any forged key is still named and refused.
describe("authority resumeToken key policy (49-07)", () => {
  const tabId = "0123456789abcdef";
  const welcomeState = { ...panelState(), view: "welcome", chatId: "" } as unknown as PanelHostState;
  const facts = (): AuthorityFacts => ({
    lease: () => "active",
    tabId: () => tabId,
    boundProjectId: () => undefined,
    projectExists: projectId => projectId === "p1",
    chatExists: () => false,
    generationOf: () => undefined,
    turnTokenOf: () => undefined,
    requestOwnerOf: () => "unknown",
    authRetryable: () => false,
    authFlowState: () => undefined,
  });

  it("webview/ready accepts resumeToken and refuses a forged key", () => {
    const accepted = validateCommandAuthority(
      { command: "webview/ready", projectId: "p1", tabId, resumeToken: "A".repeat(22) },
      facts(),
      welcomeState,
    );
    assert.equal(accepted.ok, true, accepted.ok ? "" : accepted.reason);

    const forged = validateCommandAuthority(
      { command: "webview/ready", projectId: "p1", tabId, resumeToken: "A".repeat(22), [UNKNOWN_KEY]: NON_FIELD_VALUE },
      facts(),
      welcomeState,
    );
    assert.equal(forged.ok, false);
    if (!forged.ok) assert.equal(forged.reason, `intent rejected: unexpected field: ${UNKNOWN_KEY}`);
  });

  it("webview/ready refuses a resume token that is not the minted shape", () => {
    for (const resumeToken of ["a".repeat(21), `${"a".repeat(11)}/${"b".repeat(10)}`, 42]) {
      const verdict = validateCommandAuthority(
        { command: "webview/ready", projectId: "p1", tabId, resumeToken },
        facts(),
        welcomeState,
      );
      assert.equal(verdict.ok, false, `accepted ${String(resumeToken)}`);
      if (!verdict.ok) assert.equal(verdict.reason, "malformed resume token");
    }
  });

  // 49-09 (D-08/A-1): the client reports the chat it already has mounted; the
  // authority strips the field from the shared intent and refuses a bad shape.
  it("webview/ready accepts mountedChatId and refuses a malformed one", () => {
    const accepted = validateCommandAuthority(
      { command: "webview/ready", projectId: "p1", tabId, resumeToken: "A".repeat(22), mountedChatId: "chat-1" },
      facts(),
      welcomeState,
    );
    assert.equal(accepted.ok, true, accepted.ok ? "" : accepted.reason);

    for (const mountedChatId of ["not-a-chat", "", 42]) {
      const verdict = validateCommandAuthority(
        { command: "webview/ready", projectId: "p1", tabId, resumeToken: "A".repeat(22), mountedChatId },
        facts(),
        welcomeState,
      );
      assert.equal(verdict.ok, false, `accepted ${String(mountedChatId)}`);
      if (!verdict.ok) assert.equal(verdict.reason, "malformed mounted chat id");
    }
  });
});

// 49-11 (D-13/T-49-32): the receipt commands are tab-context scoped. Only
// identity rides the envelope — a payload, an outcome claim or a draft is an
// unknown key, and a malformed action id is refused before any lookup.
describe("authority receipt key policy (49-11)", () => {
  const tabId = "0123456789abcdef";
  const chatState = { ...panelState(), view: "show-chat", chatId: "chat-1" } as unknown as PanelHostState;
  const facts = (): AuthorityFacts => ({
    lease: () => "active",
    tabId: () => tabId,
    boundProjectId: () => "p1",
    projectExists: projectId => projectId === "p1",
    chatExists: (projectId, chatId) => projectId === "p1" && chatId === "chat-1",
    generationOf: () => 1,
    turnTokenOf: () => undefined,
    requestOwnerOf: () => "unknown",
    authRetryable: () => false,
    authFlowState: () => undefined,
  });

  for (const command of ["receipt/read", "receipt/ack", "receipt/restore"]) {
    it(`${command} accepts the five identity keys and refuses a forged one`, () => {
      const accepted = validateCommandAuthority(
        { command, projectId: "p1", tabId, chatId: "chat-1", actionId: "act-1" },
        facts(),
        chatState,
      );
      assert.equal(accepted.ok, true, accepted.ok ? "" : accepted.reason);
      if (accepted.ok && accepted.command.target.kind === "receipt") {
        assert.equal(accepted.command.target.actionId, "act-1");
        assert.equal(accepted.command.target.chatId, "chat-1");
      }

      const forged = validateCommandAuthority(
        { command, projectId: "p1", tabId, chatId: "chat-1", actionId: "act-1", [UNKNOWN_KEY]: NON_FIELD_VALUE },
        facts(),
        chatState,
      );
      assert.equal(forged.ok, false, `${command} accepted an unknown key`);
      if (!forged.ok) assert.equal(forged.reason, `${command} has unknown key "${UNKNOWN_KEY}"`);
    });

    it(`${command} refuses a malformed action id or chat id`, () => {
      for (const actionId of ["bad id!", "", "a".repeat(129), 42]) {
        const verdict = validateCommandAuthority(
          { command, projectId: "p1", tabId, chatId: "chat-1", actionId },
          facts(),
          chatState,
        );
        assert.equal(verdict.ok, false, `${command} accepted action id ${String(actionId)}`);
        if (!verdict.ok) {
          assert.equal(verdict.reason, `${command} without a bounded action id`);
          if (typeof actionId === "string" && actionId.length > 0) {
            assert.equal(verdict.reason.includes(actionId), false, "the malformed value is never echoed");
          }
        }
      }
      for (const chatId of ["not-a-chat", "", 42]) {
        const verdict = validateCommandAuthority(
          { command, projectId: "p1", tabId, chatId, actionId: "act-1" },
          facts(),
          chatState,
        );
        assert.equal(verdict.ok, false, `${command} accepted chat id ${String(chatId)}`);
        if (!verdict.ok) assert.equal(verdict.reason, `${command} without a bounded chat id`);
      }
    });
  }
});
