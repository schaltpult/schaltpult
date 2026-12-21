// 54-01 Task 3: strict `captured/body` envelope authority. Bounded ids only;
// any extra key, text or path smuggling is refused before any dispatch.

import assert from "node:assert/strict";
import { validateCommandAuthority } from "../src/server/commandAuthority.js";
import type { AuthorityFacts } from "../src/server/authority/types.js";
import type { PanelHostState } from "../src/wire/intentValidator.js";

const tabId = "tab-a";
const facts: AuthorityFacts = {
  lease: () => "active",
  tabId: () => tabId,
  boundProjectId: () => undefined,
  projectExists: (id) => id === "p1",
  chatExists: (projectId, chatId) => projectId === "p1" && chatId === "c1",
  generationOf: (projectId, chatId) => (projectId === "p1" && chatId === "c1" ? 3 : undefined),
  turnTokenOf: () => 7,
  requestOwnerOf: () => "unknown",
  authRetryable: () => false,
  authFlowState: () => undefined,
  restartOfferedChatIds: () => [],
};
const state: PanelHostState = {
  view: "show-chat",
  chatId: "c1",
  live: true,
  crashed: false,
  openChatIds: ["c1"],
  pendingCloseChatId: undefined,
  pendingForm: undefined,
  pendingRemoveAgent: undefined,
  authFlow: undefined,
  pendingInteractions: [],
};

function envelope(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    command: "captured/body",
    projectId: "p1",
    tabId,
    chatId: "c1",
    toolCallId: "tc-1",
    diffIndex: 0,
    ...extra,
  };
}

function verdict(input: Record<string, unknown>) {
  return validateCommandAuthority(input, facts, state);
}

describe("captured/body authority validator (54-01)", () => {
  it("authorizes a diff-index envelope with a chat target", () => {
    const out = verdict(envelope());
    assert.equal(out.ok, true);
    if (out.ok) {
      assert.equal(out.command.command, "captured/body");
      assert.deepEqual((out.command as { target: unknown }).target, { kind: "chat", projectId: "p1", chatId: "c1" });
      assert.deepEqual((out.command as { payload: unknown }).payload, { toolCallId: "tc-1", diffIndex: 0 });
    }
  });

  it("authorizes a raw-field envelope with a chat target", () => {
    const input = envelope({ field: "output" });
    delete input.diffIndex;
    const out = verdict(input);
    assert.equal(out.ok, true);
    if (out.ok) assert.deepEqual((out.command as { payload: unknown }).payload, { toolCallId: "tc-1", field: "output" });
  });

  it("refuses an unknown key before any other check", () => {
    for (const key of ["path", "oldText", "newText", "text", "token", "absolutePath", "body"]) {
      for (const value of ["/etc/passwd", "", "<script>"]) {
        const out = verdict(envelope({ [key]: value }));
        assert.equal(out.ok, false, `${key} must be refused`);
        if (!out.ok) assert.match(out.reason, /unknown key/);
      }
    }
  });

  it("refuses a missing or non-string bounded id", () => {
    for (const key of ["projectId", "tabId", "chatId", "toolCallId"]) {
      const input = envelope();
      delete input[key];
      assert.equal(verdict(input).ok, false, `missing ${key}`);
      assert.equal(verdict(envelope({ [key]: 7 })).ok, false, `numeric ${key}`);
      assert.equal(verdict(envelope({ [key]: null })).ok, false, `null ${key}`);
    }
  });

  it("refuses empty, whitespace and over-long toolCallIds", () => {
    for (const toolCallId of ["", "   ", "x".repeat(257)]) {
      const out = verdict({ ...envelope(), toolCallId });
      assert.equal(out.ok, false);
      if (!out.ok) assert.match(out.reason, /tool call id/i);
    }
    assert.equal(verdict({ ...envelope(), toolCallId: "x".repeat(256) }).ok, true);
  });

  it("refuses negative, fractional, NaN, string and Infinity diffIndex values", () => {
    for (const diffIndex of [-1, 1.5, Number.NaN, "0", Number.POSITIVE_INFINITY, null]) {
      const out = verdict({ ...envelope(), diffIndex });
      assert.equal(out.ok, false, `diffIndex ${String(diffIndex)}`);
      if (!out.ok) assert.match(out.reason, /diffIndex/i);
    }
  });

  it("refuses an invalid field value", () => {
    for (const field of ["nope", "", 3, null, "INPUT"]) {
      const input = envelope({ field });
      delete input.diffIndex;
      const out = verdict(input);
      assert.equal(out.ok, false);
      if (!out.ok) assert.match(out.reason, /field/i);
    }
  });

  it("refuses both diffIndex and field, and neither", () => {
    const both = verdict(envelope({ field: "input" }));
    assert.equal(both.ok, false);
    if (!both.ok) assert.match(both.reason, /exactly one/i);
    const input = envelope();
    delete input.diffIndex;
    const neither = verdict(input);
    assert.equal(neither.ok, false);
    if (!neither.ok) assert.match(neither.reason, /exactly one/i);
  });

  it("refuses a foreign tab, project or chat before dispatch", () => {
    assert.equal(verdict(envelope({ tabId: "tab-b" })).ok, false);
    assert.equal(verdict(envelope({ projectId: "p2" })).ok, false);
    assert.equal(verdict(envelope({ chatId: "c2" })).ok, false);
  });

  it("never echoes a smuggled path or captured text in a refusal reason", () => {
    const out = verdict(envelope({ path: "/agent/reported/secret.ts", oldText: "secret body" }));
    assert.equal(out.ok, false);
    if (!out.ok) {
      assert.equal(out.reason.includes("/agent/reported"), false);
      assert.equal(out.reason.includes("secret body"), false);
      assert.match(out.reason, /unknown key "path"/);
    }
  });
});

describe("captured/copy-result authority validator (54-07)", () => {
  function ack(extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      command: "captured/copy-result",
      projectId: "p1",
      tabId,
      chatId: "c1",
      toolCallId: "tc-1",
      field: "input",
      outcome: "copied",
      ...extra,
    };
  }

  it("authorizes every literal clipboard verdict with a chat target", () => {
    for (const outcome of ["copied", "failed", "no-adapter"] as const) {
      const out = verdict(ack({ outcome }));
      assert.equal(out.ok, true, `${outcome} is authorized`);
      if (out.ok) {
        assert.equal(out.command.command, "captured/copy-result");
        assert.deepEqual((out.command as { target: unknown }).target, { kind: "chat", projectId: "p1", chatId: "c1" });
        assert.deepEqual((out.command as { payload: unknown }).payload, { toolCallId: "tc-1", field: "input", outcome });
      }
    }
  });

  it("refuses a verdict carrying any extra key, text or handle", () => {
    for (const key of ["text", "token", "path", "oldText", "newText", "body", "clipboard"]) {
      for (const value of ["captured body", "/etc/passwd", ""]) {
        const out = verdict(ack({ [key]: value }));
        assert.equal(out.ok, false, `${key} must be refused`);
        if (!out.ok) assert.match(out.reason, /unknown key/);
      }
    }
  });

  it("refuses an outcome outside the literal vocabulary", () => {
    for (const outcome of ["success", "copied ", "COPIED", "", 1, null, undefined]) {
      const out = verdict(ack({ outcome }));
      assert.equal(out.ok, false, `outcome ${String(outcome)}`);
      if (!out.ok) assert.match(out.reason, /outcome/i);
    }
  });

  it("refuses a missing or invalid field and a diff-index shaped verdict", () => {
    for (const field of ["nope", "", 3, null, "INPUT"]) {
      const out = verdict(ack({ field }));
      assert.equal(out.ok, false, `field ${String(field)}`);
      if (!out.ok) assert.match(out.reason, /field/i);
    }
    const missing = ack();
    delete missing.field;
    assert.equal(verdict(missing).ok, false);
  });

  it("refuses an unknown chat, project or tab before dispatch", () => {
    assert.equal(verdict(ack({ chatId: "c2" })).ok, false);
    assert.equal(verdict(ack({ projectId: "p2" })).ok, false);
    assert.equal(verdict(ack({ tabId: "tab-b" })).ok, false);
  });

  it("never echoes smuggled text or a handle in a refusal reason", () => {
    const out = verdict(ack({ text: "agent secret output", token: "handle-1" }));
    assert.equal(out.ok, false);
    if (!out.ok) {
      assert.equal(out.reason.includes("agent secret"), false);
      assert.equal(out.reason.includes("handle-1"), false);
      assert.match(out.reason, /unknown key "text"/);
    }
  });
});
