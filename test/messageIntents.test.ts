// Messages refactor 3A: the renderer -> host intents message/dismiss and
// message/action through both validators (the panel's shared intent validator
// and the standalone command authority) and the command table rows.
import assert from "node:assert/strict";
import { COMMAND_TABLE } from "../src/protocol/commandTable.js";
import { PANEL_COMMANDS } from "../src/protocol/intentSurface.js";
import { MAX_MESSAGE_ACTION_ID_LENGTH, MAX_MESSAGE_KEY_LENGTH } from "../src/messages/model.js";
import { validateCommandAuthority } from "../src/server/commandAuthority.js";
import type { AuthorityFacts } from "../src/server/authority/types.js";
import { validatePanelIntent, type PanelHostState } from "../src/wire/intentValidator.js";

const tabId = "0123456789abcdef";

function facts(overrides: Partial<AuthorityFacts> = {}): AuthorityFacts {
  return {
    lease: () => "active",
    tabId: () => tabId,
    boundProjectId: () => "p1",
    projectExists: (projectId) => projectId === "p1" || projectId === "p2",
    chatExists: () => true,
    generationOf: () => 1,
    turnTokenOf: () => 1,
    requestOwnerOf: () => "unknown",
    authRetryable: () => false,
    authFlowState: () => undefined,
    ...overrides,
  };
}

function state(view: PanelHostState["view"], chatId = ""): PanelHostState {
  return {
    view, chatId, live: false, crashed: false, openChatIds: [], pendingCloseChatId: undefined,
    pendingForm: undefined, pendingRemoveAgent: undefined, authFlow: undefined, pendingInteractions: [],
    toolItems: [], sessionOptions: undefined, recovery: undefined,
  } as unknown as PanelHostState;
}

const authority = (envelope: Record<string, unknown>, overrides: Partial<AuthorityFacts> = {}, view: PanelHostState["view"] = "show-chat") =>
  validateCommandAuthority({ projectId: "p1", tabId, ...envelope }, facts(overrides), state(view, "c1"));

describe("message intents: command table (3A)", () => {
  it("both rows are shared, project-targeted and need a project claim", () => {
    for (const command of ["message/dismiss", "message/action"] as const) {
      assert.deepEqual(COMMAND_TABLE[command], { surface: "both", target: "project", project: { kind: "required" } });
      assert.ok((PANEL_COMMANDS as readonly string[]).includes(command));
    }
  });
});

describe("message intents: panel validator (3A)", () => {
  for (const view of ["welcome", "show-chat", "show-child", "consent"] as const) {
    it(`accepts message/dismiss from the ${view} view`, () => {
      assert.deepEqual(validatePanelIntent({ command: "message/dismiss", key: "k:1" }, state(view, "c1")),
        { accepted: true, intent: { command: "message/dismiss", key: "k:1" } });
      assert.deepEqual(validatePanelIntent({ command: "message/dismiss", key: "k:1", episode: 4 }, state(view, "c1")),
        { accepted: true, intent: { command: "message/dismiss", key: "k:1", episode: 4 } });
    });
  }

  it("accepts message/action and returns only the validated fields", () => {
    assert.deepEqual(validatePanelIntent({ command: "message/action", key: "k:1", actionId: "details" }, state("show-chat", "c1")),
      { accepted: true, intent: { command: "message/action", key: "k:1", actionId: "details" } });
  });

  it("refuses extra fields, a missing or oversized key, and bad episodes or action ids", () => {
    const s = state("show-chat", "c1");
    const refused = (raw: Record<string, unknown>): void => {
      assert.equal(validatePanelIntent(raw, s).accepted, false, JSON.stringify(raw));
    };
    refused({ command: "message/dismiss", key: "k", chatId: "c1" });
    refused({ command: "message/dismiss", key: "k", extra: 1 });
    refused({ command: "message/dismiss" });
    refused({ command: "message/dismiss", key: "" });
    refused({ command: "message/dismiss", key: "k".repeat(MAX_MESSAGE_KEY_LENGTH + 1) });
    refused({ command: "message/dismiss", key: "k", episode: -1 });
    refused({ command: "message/dismiss", key: "k", episode: "2" });
    refused({ command: "message/action", key: "k" });
    refused({ command: "message/action", key: "k", actionId: "a".repeat(MAX_MESSAGE_ACTION_ID_LENGTH + 1) });
    refused({ command: "message/action", key: "k", actionId: "a", episode: 1 });
  });

  it("refuses a child-targeted envelope (restricted operation)", () => {
    assert.equal(validatePanelIntent({ command: "message/dismiss", key: "k", childId: "k1" }, state("show-chat", "c1")).accepted, false);
  });
});

describe("message intents: standalone authority (3A)", () => {
  it("authorizes message/dismiss with a project target and a payload", () => {
    const verdict = authority({ command: "message/dismiss", key: "turn.stalled:chat:c1", episode: 2 });
    assert.ok(verdict.ok);
    assert.deepEqual(verdict.command, {
      command: "message/dismiss",
      target: { kind: "project", projectId: "p1" },
      payload: { key: "turn.stalled:chat:c1", episode: 2 },
    });
  });

  it("authorizes message/action", () => {
    const verdict = authority({ command: "message/action", key: "k", actionId: "details" });
    assert.ok(verdict.ok);
    assert.deepEqual(verdict.command, {
      command: "message/action",
      target: { kind: "project", projectId: "p1" },
      payload: { key: "k", actionId: "details" },
    });
  });

  it("works from every view (no chat is named)", () => {
    for (const view of ["welcome", "show-chat", "show-child"] as const) {
      assert.ok(authority({ command: "message/dismiss", key: "k" }, {}, view).ok, view);
    }
  });

  it("refuses without or with a foreign project claim", () => {
    const noProject = validateCommandAuthority({ command: "message/dismiss", tabId, key: "k" }, facts(), state("show-chat", "c1"));
    assert.equal(noProject.ok, false);
    const unknown = validateCommandAuthority({ command: "message/dismiss", projectId: "nope", tabId, key: "k" }, facts(), state("show-chat", "c1"));
    assert.equal(unknown.ok, false);
    const foreign = validateCommandAuthority({ command: "message/dismiss", projectId: "p2", tabId, key: "k" }, facts(), state("show-chat", "c1"));
    assert.equal(foreign.ok, false, "the connection is bound to p1");
  });

  it("refuses unknown keys, bad fields, a foreign tab id and a named child", () => {
    const bad: Record<string, unknown>[] = [
      { command: "message/dismiss", key: "k", chatId: "c1" },
      { command: "message/dismiss", key: "k", extra: true },
      { command: "message/dismiss" },
      { command: "message/dismiss", key: "k".repeat(MAX_MESSAGE_KEY_LENGTH + 1) },
      { command: "message/dismiss", key: "k", episode: 1.5 },
      { command: "message/action", key: "k" },
      { command: "message/action", key: "k", actionId: "a", episode: 1 },
      { command: "message/action", key: "k", actionId: "a".repeat(MAX_MESSAGE_ACTION_ID_LENGTH + 1) },
      { command: "message/dismiss", key: "k", childId: "k1" },
    ];
    for (const envelope of bad) assert.equal(authority(envelope).ok, false, JSON.stringify(envelope));
    assert.equal(validateCommandAuthority({ command: "message/dismiss", projectId: "p1", tabId: "ffffffffffffffff", key: "k" }, facts(), state("show-chat", "c1")).ok, false);
  });

  it("refuses when the lease is not active", () => {
    assert.equal(authority({ command: "message/dismiss", key: "k" }, { lease: () => "superseded" }).ok, false);
  });
});
