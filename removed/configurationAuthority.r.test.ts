// Extracted from ./configurationAuthority.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 42 Nyquist audit (CONF-01, T-42-04): the strict agent definition save payload is the
// shared validation boundary for both layers. Nothing in the pre-audit suite
// exercised its refusals, bounds or literal preservation, so a forged/invalid
// payload could regress to a write without any test failing.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { validateCommandAuthority } from "../src/server/commandAuthority.js";
import type { AuthorityFacts } from "../src/server/authority/types.js";
import type { PanelHostState } from "../src/wire/intentValidator.js";

const tabId = randomBytes(8).toString("hex");

function facts(overrides: Partial<AuthorityFacts> = {}): AuthorityFacts {
  return {
    lease: () => "active",
    tabId: () => tabId,
    boundProjectId: () => undefined,
    projectExists: projectId => projectId === "p1" || projectId === "p2",
    chatExists: () => false,
    generationOf: () => undefined,
    turnTokenOf: () => undefined,
    requestOwnerOf: () => "unknown",
    authRetryable: () => false,
    authFlowState: () => undefined,
    ...overrides,
  };
}

function state(): PanelHostState {
  return {
    view: "welcome",
    chatId: "",
    live: false,
    crashed: false,
    openChatIds: [],
    pendingCloseChatId: undefined,
    pendingForm: undefined,
    pendingRemoveAgent: undefined,
    authFlow: undefined,
    pendingInteractions: [],
  };
}

function saveEnvelope(agentDefinition: Record<string, unknown>, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    command: "configuration/agent-definition-save",
    projectId: "p1",
    tabId,
    scope: "project",
    name: "agent",
    agentDefinition,
    expectedRevision: null,
    ...extra,
  };
}

// 44-03 (SET-01/SET-02/SET-04, T-44-05/T-44-06): the settings family and the
// temporary root-chat toggle ride the same typed authority chain as the
// configuration family, with bounded values and no new panel intents.
describe("settings command authority (SET-01/02/04)", () => {
  function settingsEnvelope(command: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return { command, projectId: "p1", tabId, ...extra };
  }

  function chatFacts(overrides: Partial<AuthorityFacts> = {}): AuthorityFacts {
    return facts({ chatExists: (projectId, chatId) => projectId === "p1" && chatId === "c1", ...overrides });
  }

  function saveEnvelope(key: string, value: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return settingsEnvelope("settings/save", { scope: "project", key, value, expectedRevision: null, ...extra });
  }

  it("requires expectedRevision to be null or a non-empty string", () => {
    for (const expectedRevision of [undefined, 1, ""]) {
      const save = validateCommandAuthority(saveEnvelope("inactivityWarningSeconds", 300, { expectedRevision }), facts(), state());
      assert.equal(save.ok, false, `save expectedRevision ${JSON.stringify(expectedRevision)} must be refused`);
      const remove = validateCommandAuthority(settingsEnvelope("settings/remove", {
        scope: "project", key: "inactivityWarningSeconds", expectedRevision,
      }), facts(), state());
      assert.equal(remove.ok, false, `remove expectedRevision ${JSON.stringify(expectedRevision)} must be refused`);
    }
  });

  it("dispatch pin: every new command is dispatched, never silently dropped", () => {
    const cases: Array<[Record<string, unknown>, string, string]> = [
      [settingsEnvelope("settings/read"), "settings/read", "settings"],
      [saveEnvelope("inactivityWarningSeconds", 300), "settings/save", "settings"],
      [settingsEnvelope("settings/remove", { scope: "project", key: "inactivityWarningSeconds", expectedRevision: null }), "settings/remove", "settings"],
      [settingsEnvelope("chat/auto-approve-toggle", { chatId: "c1", enabled: false }), "chat/auto-approve-toggle", "chat"],
    ];
    for (const [envelope, command, kind] of cases) {
      const verdict = validateCommandAuthority(envelope, chatFacts(), state());
      assert.equal(verdict.ok, true, `${command}: ${JSON.stringify(verdict)}`);
      if (verdict.ok) {
        assert.equal(verdict.command.command, command);
        assert.equal(verdict.command.target.kind, kind);
      }
    }
  });
});
