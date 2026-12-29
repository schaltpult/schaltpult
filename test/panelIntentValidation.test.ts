// Pure panel intent validation tests: auth, close/draft and view-state tracker.
import assert from "node:assert/strict";
import { createViewStateTracker } from "../src/wire/viewStateTracker.js";
import { validatePanelIntent, type PanelHostState } from "../src/wire/intentValidator.js";
import { panelHostState } from "./support/panelHostState.js";
import type { AuthCardState } from "../src/wire/protocol.js";

describe("panel", () => {
  describe("auth intent validation (D-06/D-07, T-2-15)", () => {
    const waiting = panelHostState({
      view: "show-chat",
      chatId: "a",
      live: true,
      openChatIds: ["a"],
      authFlow: { chatId: "a", state: "waiting-pick", methodIds: ["m1", "m2"] },
    });

    it("chat/auth-pick accepts an advertised methodId on the owning waiting chat", () => {
      assert.ok(
        validatePanelIntent(
          { command: "chat/auth-pick", chatId: "a", methodId: "m2" },
          waiting,
        ).accepted,
      );
    });

    it("chat/auth-pick rejects an unadvertised methodId (T-2-15 host validation)", () => {
      const verdict = validatePanelIntent(
        { command: "chat/auth-pick", chatId: "a", methodId: "evil" },
        waiting,
      );
      assert.ok(!verdict.accepted);
    });

    it("chat/auth-pick rejects wrong/unknown chatIds, non-string methodIds, and non-waiting flows", () => {
      assert.ok(
        !validatePanelIntent(
          { command: "chat/auth-pick", chatId: "b", methodId: "m1" },
          waiting,
        ).accepted,
      );
      assert.ok(
        !validatePanelIntent(
          { command: "chat/auth-pick", chatId: "a", methodId: 42 },
          waiting,
        ).accepted,
      );
      const running: PanelHostState = {
        ...waiting,
        authFlow: { chatId: "a", state: "agent-running", methodIds: ["m1"] },
      };
      assert.ok(
        !validatePanelIntent(
          { command: "chat/auth-pick", chatId: "a", methodId: "m1" },
          running,
        ).accepted,
        "picking is only valid while the card waits for a pick",
      );
      const noFlow: PanelHostState = {
        ...waiting,
        authFlow: undefined,
      };
      assert.ok(
        !validatePanelIntent(
          { command: "chat/auth-pick", chatId: "a", methodId: "m1" },
          noFlow,
        ).accepted,
      );
    });

    it("chat/auth-pick is rejected outside the chat view", () => {
      const welcome = panelHostState({
        ...waiting,
        view: "welcome",
        chatId: "",
      });
      assert.ok(
        !validatePanelIntent(
          { command: "chat/auth-pick", chatId: "a", methodId: "m1" },
          welcome,
        ).accepted,
      );
    });

    it("chat/auth-cancel accepts the owning chat with an active flow in any state", () => {
      for (const state of [
        "waiting-pick",
        "agent-running",
        "terminal-waiting",
      ] as const satisfies readonly AuthCardState[]) {
        const s = panelHostState({
          ...waiting,
          authFlow: { chatId: "a", state, methodIds: ["m1"] },
        });
        assert.ok(
          validatePanelIntent({ command: "chat/auth-cancel", chatId: "a" }, s)
            .accepted,
          state,
        );
      }
    });

    it("chat/auth-cancel rejects foreign chatIds and flows that do not exist", () => {
      assert.ok(
        !validatePanelIntent(
          { command: "chat/auth-cancel", chatId: "b" },
          waiting,
        ).accepted,
      );
      const noFlow: PanelHostState = {
        ...waiting,
        authFlow: undefined,
      };
      assert.ok(
        !validatePanelIntent(
          { command: "chat/auth-cancel", chatId: "a" },
          noFlow,
        ).accepted,
      );
    });
  });

  // 46-03: the additive browser states and the failed-method retry gate.
  describe("auth intent validation: browser states (46-03)", () => {
    const base = panelHostState({
      view: "show-chat",
      chatId: "a",
      live: true,
      openChatIds: ["a"],
    });

    it("accepts a pick from an auth-failed agent method and keeps the id allowlist", () => {
      const state = panelHostState({
        ...base,
        authFlow: { chatId: "a", state: "auth-failed", methodIds: ["m1"] },
      });
      assert.ok(validatePanelIntent({ command: "chat/auth-pick", chatId: "a", methodId: "m1" }, state).accepted);
      assert.ok(!validatePanelIntent({ command: "chat/auth-pick", chatId: "a", methodId: "terminal-1" }, state).accepted);
    });

    it("accepts manual-waiting and dismissed projections without widening the pick gate", () => {
      for (const flowState of ["manual-waiting", "dismissed"] as const) {
        const state = panelHostState({
          ...base,
          authFlow: { chatId: "a", state: flowState, methodIds: ["m1"] },
        });
        assert.ok(
          validatePanelIntent({ command: "chat/auth-cancel", chatId: "a" }, state).accepted,
          `${flowState}: cancel stays available`,
        );
        assert.ok(
          !validatePanelIntent({ command: "chat/auth-pick", chatId: "a", methodId: "m1" }, state).accepted,
          `${flowState}: picking is not offered`,
        );
      }
    });
  });

  describe("close/draft intent validation (T-2-04)", () => {
    const welcome = panelHostState({
      view: "welcome",
      chatId: "",
      live: false,
      openChatIds: ["a", "b"],
    });

    it("close-stop/close-keep require the pending confirmation to name the same chat", () => {
      const pending = panelHostState({
        ...welcome,
        pendingCloseChatId: "a",
      });
      assert.ok(
        validatePanelIntent(
          { command: "chat/close-stop", chatId: "a" },
          pending,
        ).accepted,
      );
      assert.ok(
        validatePanelIntent(
          { command: "chat/close-keep", chatId: "a" },
          pending,
        ).accepted,
      );
      assert.ok(
        !validatePanelIntent(
          { command: "chat/close-stop", chatId: "b" },
          pending,
        ).accepted,
      );
      assert.ok(
        !validatePanelIntent(
          { command: "chat/close-keep", chatId: "a" },
          welcome,
        ).accepted,
        "no pending confirmation → forged answer is rejected",
      );
    });

    it("chat/draft validates only on the chat view with the owning chatId and string text", () => {
      const show: PanelHostState = {
        ...welcome,
        view: "show-chat",
        chatId: "a",
        live: true,
      };
      assert.ok(
        validatePanelIntent(
          { command: "chat/draft", chatId: "a", text: "hi" },
          show,
        ).accepted,
      );
      assert.ok(
        !validatePanelIntent(
          { command: "chat/draft", chatId: "a", text: 7 },
          show,
        ).accepted,
      );
      assert.ok(
        !validatePanelIntent(
          { command: "chat/draft", chatId: "a", text: "x".repeat(100_001) },
          show,
        ).accepted,
      );
      assert.ok(
        !validatePanelIntent(
          { command: "chat/draft", chatId: "b", text: "hi" },
          show,
        ).accepted,
      );
      assert.ok(
        !validatePanelIntent(
          { command: "chat/draft", chatId: "a", text: "hi" },
          welcome,
        ).accepted,
      );
    });
  });

  it("view-state tracker: replays show-chat with same chatId/cwd once tracked; empty tracker replays welcome", () => {
    const empty = createViewStateTracker();
    const initial = empty.replay();
    assert.ok(initial.t === "view" && initial.view === "welcome");

    const tracker = createViewStateTracker();
    tracker.track({ t: "view", view: "welcome", catalog: [] });
    tracker.track({ t: "op", chatId: "c", rev: 1, op: { kind: "append" } });
    tracker.track({
      t: "view",
      view: "show-chat",
      chatId: "chat-9",
      cwd: "/w",
    });
    const replayed = tracker.replay();
    assert.strictEqual(replayed.t, "view");
    if (replayed.t === "view" && replayed.view === "show-chat") {
      assert.strictEqual(replayed.chatId, "chat-9");
      assert.strictEqual(replayed.cwd, "/w");
    }
  });
});
