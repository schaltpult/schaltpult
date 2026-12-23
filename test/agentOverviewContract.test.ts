// 06.3-02 (AO-03/AO-08): the §11.4 overview wire contract — browser-safe
// snapshot DTOs plus the narrow intent command union. Type-level only
// assertions here; runtime validation lives in overviewIntentValidator.

import assert from "node:assert/strict";
import type { OverviewIntentCommand } from "../src/agentOverview/contract.js";
import { OVERVIEW_COMMAND_LIST, validateOverviewIntent } from "../src/agentOverview/overviewIntentValidator.js";

describe("agentOverviewContract", () => {

  describe("validateOverviewIntent", () => {
      const state = {
        openChatIds: ["chat-1", "chat-2"],
        restartOfferedChatIds: ["chat-1"],
        childIdsByChat: { "chat-1": ["c1", "ig:root"] } as Record<string, readonly string[]>,
      };

    it("rejects malformed payloads and unknown commands", () => {
      assert.deepEqual(validateOverviewIntent(null, state), { accepted: false, reason: "malformed payload" });
      assert.deepEqual(validateOverviewIntent("overview/ready", state), { accepted: false, reason: "malformed payload" });
      assert.deepEqual(validateOverviewIntent({ command: 7 }, state), { accepted: false, reason: "non-string command" });
      assert.deepEqual(validateOverviewIntent({ command: "overview/nonsense" }, state), { accepted: false, reason: "unknown command" });
      assert.deepEqual(validateOverviewIntent({ command: "overview/activate", chatId: 42 }, state), { accepted: false, reason: "non-string chatId" });
      assert.deepEqual(validateOverviewIntent({ command: "overview/activate", chatId: "" }, state), { accepted: false, reason: "non-string chatId" });
    });

    it("rejects targeted intents whose chatId is not an open chat (membership gate)", () => {
      const verdict = validateOverviewIntent({ command: "overview/activate", chatId: "chat-9" }, state);
      assert.deepEqual(verdict, { accepted: false, reason: "chatId is not an open chat" });
      assert.deepEqual(
        validateOverviewIntent({ command: "overview/cancel-turn", chatId: "chat-9" }, state),
        { accepted: false, reason: "chatId is not an open chat" },
      );
    });

    it("overview/rename obeys the T-4-03/T-4-08 bounds", () => {
      assert.deepEqual(
        validateOverviewIntent({ command: "overview/rename", chatId: "chat-1", title: "" }, state),
        { accepted: false, reason: "invalid title" },
      );
      assert.deepEqual(
        validateOverviewIntent({ command: "overview/rename", chatId: "chat-1", title: "   " }, state),
        { accepted: false, reason: "invalid title" },
      );
      assert.deepEqual(
        validateOverviewIntent({ command: "overview/rename", chatId: "chat-1", title: "x".repeat(1_001) }, state),
        { accepted: false, reason: "title exceeds the 1k cap" },
      );
      const ok = validateOverviewIntent({ command: "overview/rename", chatId: "chat-1", title: "New title" }, state);
      assert.deepEqual(ok, { accepted: true, intent: { command: "overview/rename", chatId: "chat-1", title: "New title" } });
    });

    it("accepts every OverviewIntentCommand with a valid payload (exhaustive)", () => {
      const payloads: Record<OverviewIntentCommand, unknown> = {
        "overview/ready": { command: "overview/ready" },
        "overview/local-ui": { command: "overview/local-ui", open: true },
        "overview/activate": { command: "overview/activate", chatId: "chat-1" },
        "overview/find": { command: "overview/find" },
        "overview/start": { command: "overview/start" },
        "overview/next-input": { command: "overview/next-input" },
        "overview/rename": { command: "overview/rename", chatId: "chat-1", title: "T" },
        "overview/pin": { command: "overview/pin", chatId: "chat-1", pinned: true },
        "overview/cancel-turn": { command: "overview/cancel-turn", chatId: "chat-1" },
        "overview/restart-request": { command: "overview/restart-request", chatId: "chat-1" },
        "overview/close-request": { command: "overview/close-request", chatId: "chat-1" },
        "overview/close-confirm": { command: "overview/close-confirm", chatId: "chat-1" },
        "overview/close-cancel": { command: "overview/close-cancel", chatId: "chat-1" },
        "overview/select-child": { command: "overview/select-child", chatId: "chat-1", childId: "c1" },
        "overview/toggle-expand": { command: "overview/toggle-expand", chatId: "chat-1", childId: "c1" },
        "overview/toggle-idle-group": { command: "overview/toggle-idle-group", chatId: "chat-1", childId: "ig:root" },
        "overview/child-cancel": { command: "overview/child-cancel", chatId: "chat-1", childId: "c1" },
      };
      // The exhaustive loop: a command missing from OVERVIEW_COMMAND_LIST
      // would never reach validate and fail the set membership assert.
      const listed = new Set<string>(OVERVIEW_COMMAND_LIST);
      for (const command of Object.keys(payloads) as OverviewIntentCommand[]) {
        assert.ok(listed.has(command), `${command} missing from OVERVIEW_COMMAND_LIST`);
        const verdict = validateOverviewIntent(payloads[command], state);
        assert.deepEqual(verdict.accepted, true, `${command} rejected: ${verdict.accepted ? "" : verdict.reason}`);
      }
      assert.equal(listed.size, 17);
    });

    it("overview/start accepts an optional prefill chatId — untargeted, never membership-gated (§10.1)", () => {
      assert.deepEqual(
        validateOverviewIntent({ command: "overview/start", chatId: "chat-not-open" }, state),
        { accepted: true, intent: { command: "overview/start", chatId: "chat-not-open" } },
        "a stale card id degrades to the default prefill host-side",
      );
      assert.deepEqual(
        validateOverviewIntent({ command: "overview/start", chatId: 7 }, state),
        { accepted: false, reason: "invalid chatId" },
      );
    });

    it("overview/next-input is untargeted (IN-01, 07-02): absent, member and stale source chatIds pass; non-string rejected", () => {
      assert.deepEqual(
        validateOverviewIntent({ command: "overview/next-input" }, state),
        { accepted: true, intent: { command: "overview/next-input" } },
        "no source card required",
      );
      assert.deepEqual(
        validateOverviewIntent({ command: "overview/next-input", chatId: "chat-2" }, state),
        { accepted: true, intent: { command: "overview/next-input", chatId: "chat-2" } },
        "a live source is a tolerated hint, never a gate",
      );
      assert.deepEqual(
        validateOverviewIntent({ command: "overview/next-input", chatId: "chat-not-open" }, state),
        { accepted: true, intent: { command: "overview/next-input", chatId: "chat-not-open" } },
        "a removed card's stale payload still reaches the coordinator",
      );
      assert.deepEqual(
        validateOverviewIntent({ command: "overview/next-input", chatId: 7 }, state),
        { accepted: false, reason: "invalid chatId" },
      );
    });

    it("targeted destructive intents still require a live member after the next-input exception (T-07-04)", () => {
      for (const command of ["overview/close-request", "overview/close-confirm", "overview/close-cancel"] as const) {
        assert.deepEqual(
          validateOverviewIntent({ command, chatId: "chat-not-open" }, state),
          { accepted: false, reason: "chatId is not an open chat" },
          `${command} must stay membership-gated`,
        );
      }
    });
  });
});
