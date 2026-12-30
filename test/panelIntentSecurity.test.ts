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
// --- Task 1: owning Stop identity at the actual bridge -------------------------

describe("panel intent security", () => {
  it("a rejected prompt posts prompt-error with the dropped draft instead of failing silently", async () => {
    const h = loadPanel(fakeRegistry(), true);
    const chatId = await startOneChat(h);
    const chat = h.registry.get(chatId)!.chat;
    chat.prompt = async () => {
      throw new Error("a turn is already in progress, key ENV-SECRET");
    };
    chat.redactText = text => text.replace("ENV-SECRET", "[redacted]");

    await h.receive({ command: "chat/send", chatId, text: "hello" });

    const err = h.posts.find((p) => p.t === "prompt-error") as
      { reason?: string; draft?: string } | undefined;
    assert.ok(err, "prompt rejection is surfaced to the renderer");
    assert.equal(err!.reason, "a turn is already in progress, key [redacted]");
    assert.equal(
      err!.draft,
      "hello",
      "the dropped draft travels back for recovery",
    );
    assert.equal(chat.notices.length, 1, "the failure is also a host-side notice row (WR-04)");
  });

  it("rejects chat/send text over the 100k cap on the trust boundary (WR-01)", async () => {
    const h = loadPanel(fakeRegistry(), true);
    const chatId = await startOneChat(h);
    const chat = h.registry.get(chatId)!.chat;
    let prompts = 0;
    chat.prompt = async () => {
      prompts++;
    };
    await h.receive({
      command: "chat/send",
      chatId,
      text: "x".repeat(100_001),
    });
    assert.equal(prompts, 0, "oversized prompt never reaches the agent");
    assert.ok(
      h.logs.some((l) => l.startsWith(PANEL_LOG_PREFIX.rejectedIntent) && l.includes(PROMPT_TOO_LONG_REASON)),
      "rejection is logged with the cap reason",
    );
  });

  describe("chat/cancel-turn ownership", () => {
    it("rejects welcome and consent view cancellation without starting or granting anything", async () => {
      const h = loadPanel(fakeRegistry(), false);
      const welcomePosts = h.posts.length;
      await h.receive({ command: "chat/cancel-turn", chatId: "" });
      assert.equal(h.posts.length, welcomePosts);
      await h.receive({ command: "welcome/click", name: "demo-agent" });
      const consentPosts = h.posts.length;
      await h.receive({
        command: "chat/cancel-turn",
        chatId: h.lastView("consent")!.chatId,
      });
      assert.equal(h.posts.length, consentPosts);
      assert.equal(h.registry.startCalls, 0);
      assert.deepEqual(h.grants, []);
      assert.deepEqual(h.turnContext, []);
    });

    it("refocusing a chat recomputes the turn-in-progress context key from its current turn phase", async () => {
      const h = loadPanel(fakeRegistry(), true);
      const chatId = await startOneChat(h);
      const chat = h.registry.get(chatId)!.chat;

      chat.turnPhase = "running";
      await activate(chatId, h);

      assert.equal(
        h.turnContext[h.turnContext.length - 1],
        true,
        "a running turn is visible to the Escape keybinding right after the switch",
      );

      chat.turnPhase = "idle";
      await activate(chatId, h);
      assert.equal(
        h.turnContext[h.turnContext.length - 1],
        false,
        "switching to an idle chat clears the key",
      );
    });

    it("rejects missing, wrong and non-string identities without any cancellation, teardown, view or context mutation", async () => {
      const h = loadPanel(fakeRegistry(), true);
      await startOneChat(h);
      const chat = h.registry.current!;
      const posts = h.posts.length;
      const contexts = h.turnContext.length;
      for (const chatId of [undefined, "wrong", "", null, 42, [], {}]) {
        await h.receive({ command: "chat/cancel-turn", chatId });
      }
      assert.equal(chat.cancelCalls, 0);
      assert.equal(chat.closeCalls, 0);
      assert.equal(chat.disposeCalls, 0);
      assert.equal(h.posts.length, posts);
      assert.equal(h.turnContext.length, contexts);
    });

    it("matching cancellation invokes only the owning cancelTurn and keeps the view and context", async () => {
      const h = loadPanel(fakeRegistry(), true);
      const chatId = await startOneChat(h);
      const chat = h.registry.current!;
      const posts = h.posts.length;
      const contexts = h.turnContext.length;
      // 40-13 (AM-08): the captured identity is mandatory — an identity-less
      // cancel is logged and inert, never a compatibility bypass.
      await h.receive({ command: "chat/cancel-turn", chatId });
      assert.equal(chat.cancelCalls, 0, "no captured identity → no effect");
      await h.receive({ command: "chat/cancel-turn", chatId, generation: 1, turnToken: 1 });
      assert.equal(chat.cancelCalls, 1);
      assert.equal(chat.closeCalls, 0);
      assert.equal(chat.disposeCalls, 0);
      assert.equal(h.posts.length, posts);
      assert.equal(h.turnContext.length, contexts);
      assert.equal(h.lastView("show-chat")!.chatId, chatId);
    });

    it("rejects cancellation outside show-chat even with the current host-issued identity", async () => {
      const h = loadPanel(fakeRegistry(), true);
      const { live, liveId } = await startChatAndGoBack(h);
      const posts = h.posts.length;
      const contexts = h.turnContext.length;
      await h.receive({ command: "chat/cancel-turn", chatId: liveId, generation: 1, turnToken: 1 });
      assert.equal(live.cancelCalls, 0);
      assert.equal(live.closeCalls, 0);
      assert.equal(live.disposeCalls, 0);
      assert.equal(h.posts.length, posts);
      assert.equal(h.turnContext.length, contexts);
    });

    it("rejects retired identities after replacement; a closed owner reaches the aggregate, which acts on nothing", async () => {
      const h = loadPanel(fakeRegistry(), true);
      // start a chat, go back, start a second one: the first id is retired
      const { live, liveId } = await startChatAndGoBack(h);
      await h.receive({ command: "welcome/click", name: "demo-agent" });
      const owner = h.registry.current!;
      const ownerId = h.lastView("show-chat")!.chatId;
      const posts = h.posts.length;
      const contexts = h.turnContext.length;
      await h.receive({ command: "chat/cancel-turn", chatId: liveId, generation: 1, turnToken: 1 });
      owner.lifecyclePhase = "closed";
      await h.receive({ command: "chat/cancel-turn", chatId: ownerId, generation: 1, turnToken: 1 });
      assert.equal(live.cancelCalls, 0);
      // P-1: `live` follows the view, not the phase, so the validator admits the
      // closed owner's cancel; the aggregate (a no-op without a live turn) decides.
      assert.equal(owner.cancelCalls, 1);
      assert.equal(
        live.closeCalls,
        0,
        "the unfocused first chat is never torn down by the second",
      );
      assert.equal(owner.closeCalls, 0);
      assert.equal(owner.disposeCalls, 0);
      assert.equal(h.posts.length, posts);
      assert.equal(h.turnContext.length, contexts);
    });
  });

  describe("chat/stop ownership", () => {
    it("forged stop with a wrong chatId is a no-op (cannot stop another or retired chat)", async () => {
      const h = loadPanel(fakeRegistry(), true);
      await startOneChat(h);
      const chat = h.registry.current!;
      const postsBefore = h.posts.length;

      await h.receive({ command: "chat/stop", chatId: "chat-evil" });
      await h.receive({ command: "chat/stop", chatId: "" });

      assert.equal(chat.closeCalls, 0);
      assert.equal(h.posts.length, postsBefore);
    });

    it("stop with non-string chatId payloads (array/null/number) is a no-op", async () => {
      const h = loadPanel(fakeRegistry(), true);
      await startOneChat(h);
      const chat = h.registry.current!;

      await h.receive({ command: "chat/stop", chatId: ["chat-x"] });
      await h.receive({ command: "chat/stop", chatId: null });
      await h.receive({ command: "chat/stop", chatId: 42 });

      assert.equal(chat.closeCalls, 0);
    });

    it("stop in the wrong view (welcome, no chat) invokes zero stops", async () => {
      const h = loadPanel(fakeRegistry(), true);
      // no chat started: the panel is on the welcome view
      await h.receive({ command: "chat/stop", chatId: "chat-anything" });
      assert.equal(h.registry.current, undefined);
      assert.ok(h.lastView("welcome"));
    });

    it("matching owning Stop in the active chat view stops exactly that chat once", async () => {
      const h = loadPanel(fakeRegistry(), true);
      const chatId = await startOneChat(h);
      const chat = h.registry.current!;

      await h.receive({ command: "chat/stop", chatId });

      assert.equal(
        chat.closeCalls,
        1,
        "owning stop must tear the chat down exactly once",
      );
      assert.equal(
        chat.disposeCalls,
        0,
        "stop path uses close(), not bare dispose",
      );
    });

    it("duplicate owning Stop is a no-op after the chat is no longer live", async () => {
      const h = loadPanel(fakeRegistry(), true);
      const chatId = await startOneChat(h);
      const chat = h.registry.current!;
      await h.receive({ command: "chat/stop", chatId });
      // the aggregate is now retired (lifecycle left the live phases)
      chat.lifecyclePhase = "closed";
      await h.receive({ command: "chat/stop", chatId });
      assert.equal(chat.closeCalls, 1);
    });
  });

  // P-1: `live` follows the view, not the lifecycle phase, so the validator no
  // longer refuses Stop/Cancel/Dismiss for a crashed or errored chat.
  describe("chat/stop and chat/cancel-turn on a crashed chat", () => {
    for (const phase of ["crashed"]) {
      it(`Stop from the chat view of a ${phase} chat takes the normal close path`, async () => {
        const h = loadPanel(fakeRegistry(), true);
        const chatId = await startOneChat(h);
        const chat = h.registry.current!;
        h.registry.notifyLifecycle(phase);

        await h.receive({ command: "chat/stop", chatId });

        assert.equal(chat.closeCalls, 1, "the validator admits Stop and closeChat tears the chat down once");
        assert.equal(h.registry.get(chatId), undefined);
      });
    }

    it("cancel-turn for a crashed chat is admitted by the validator and posts nothing", async () => {
      const h = loadPanel(fakeRegistry(), true);
      const chatId = await startOneChat(h);
      const chat = h.registry.current!;
      h.registry.notifyLifecycle("crashed");
      const posts = h.posts.length;

      await h.receive({ command: "chat/cancel-turn", chatId, generation: 1, turnToken: 1 });

      assert.equal(chat.cancelCalls, 1, "admitted: the aggregate decides (it acts on nothing without a live turn)");
      assert.equal(chat.closeCalls, 0);
      assert.equal(chat.disposeCalls, 0);
      assert.notEqual(h.registry.get(chatId), undefined, "the chat stays open");
      assert.equal(h.posts.length, posts, "no stray frame");
    });
  });

  // --- Reconnect state binding ---------------------------------------------------

  describe("chat/reconnect state binding", () => {
    it("forged reconnect with a wrong or missing chatId is a no-op (no teardown, no new chat)", async () => {
      const h = loadPanel(fakeRegistry(), true);
      await startOneChat(h);
      const chat = h.registry.current!;
      h.registry.notifyLifecycle("crashed"); // owning chat crashed: reconnect becomes eligible
      const startsBefore = h.registry.startCalls;
      const postsBefore = h.posts.length;

      await h.receive({ command: "chat/reconnect", chatId: "chat-evil" });
      await h.receive({ command: "chat/reconnect" });
      await h.receive({ command: "chat/reconnect", chatId: null });

      assert.equal(chat.closeCalls, 0);
      assert.equal(
        chat.disposeCalls,
        0,
        "forged reconnect must not retire the crashed aggregate",
      );
      assert.equal(
        h.registry.startCalls,
        startsBefore,
        "forged reconnect must not start a new chat",
      );
      assert.equal(
        h.posts.length,
        postsBefore,
        "forged reconnect must not change the host view",
      );
    });

    it("reconnect while the chat is still running is a no-op", async () => {
      const h = loadPanel(fakeRegistry(), true);
      const chatId = await startOneChat(h);
      const chat = h.registry.current!;
      const startsBefore = h.registry.startCalls;

      await h.receive({ command: "chat/reconnect", chatId });

      assert.equal(
        chat.closeCalls,
        0,
        "a running chat must not be torn down by reconnect",
      );
      assert.equal(chat.disposeCalls, 0);
      assert.equal(h.registry.startCalls, startsBefore);
    });

    it("valid crashed reconnect reconnects the same chat without retrying the old prompt", async () => {
      const h = loadPanel(fakeRegistry(), true);
      const chatId = await startOneChat(h);
      const crashed = h.registry.current!;
      h.registry.notifyLifecycle("crashed");

      await h.receive({ command: "chat/reconnect", chatId });

      assert.equal(crashed.reconnectCalls, 1, "the shared reconnect runs on the same aggregate");
      assert.equal(crashed.closeCalls, 0, "the chat is not torn down");
      assert.equal(crashed.disposeCalls, 0, "the chat is not disposed");
      assert.equal(h.registry.get(chatId)?.chat, crashed, "the same chat stays open");
      assert.equal(h.registry.startCalls, 1, "no new chat is started");
      const shown = h.lastView("show-chat");
      assert.ok(shown && shown.chatId === chatId, "the same chat is shown");
      assert.deepEqual(
        crashed.prompts,
        [],
        "reconnect must not retry the old prompt (D-14)",
      );
    });
  });

  describe("chat/close affordances (D-03)", () => {
    it("closing an idle chat from the welcome view closes it immediately — no card, other chats undisturbed", async () => {
      const h = loadPanel(fakeRegistry(), true);
      const firstId = await startOneChat(h);
      h.panel.commands.connectToAgent();
      await h.receive({ command: "welcome/click", name: "demo-agent" });
      const secondId = h.lastView("show-chat")!.chatId as string;
      h.panel.commands.connectToAgent();
      const first = h.registry.get(firstId)!.chat;
      const second = h.registry.get(secondId)!.chat;

      await closeRequest(firstId, h);

      assert.equal(first.closeCalls, 1, "idle close tears the chat down once");
      assert.equal(second.closeCalls, 0, "chat B is undisturbed by A's close");
      assert.ok(
        !h.posts.some((p) => p.t === "close/confirm"),
        "no Stop/Keep card for an idle chat",
      );
      assert.deepEqual(
        h.panel.overview.snapshot().cards.map((c) => c.chatId),
        [secondId],
        "the overview snapshot drops the closed chat",
      );
    });

    it("closing a chat with a running turn shows the inline Stop/Keep card and closes nothing", async () => {
      const h = loadPanel(fakeRegistry(), true);
      const chatId = await startOneChat(h);
      const chat = h.registry.current!;
      chat.turnPhase = "running";
      h.panel.commands.connectToAgent();

      await closeRequest(chatId, h);

      assert.equal(
        chat.closeCalls,
        0,
        "a running turn is never closed without confirmation",
      );
      const confirm = h.posts.find((p) => p.t === "close/confirm");
      assert.ok(confirm, "inline chat-scoped Stop/Keep card is posted");
      assert.equal((confirm as { chatId?: string }).chatId, chatId);
    });

    it("Stop and close cancels-and-closes the confirmed chat; a duplicate close-stop is a no-op", async () => {
      const h = loadPanel(fakeRegistry(), true);
      const chatId = await startOneChat(h);
      const chat = h.registry.current!;
      chat.turnPhase = "running";
      h.panel.commands.connectToAgent();
      await closeRequest(chatId, h);

      await h.receive({ command: "chat/close-stop", chatId });
      await h.receive({ command: "chat/close-stop", chatId });

      assert.equal(chat.closeCalls, 1, "Stop closes exactly once");
      assert.deepEqual(
        h.registry.openIds,
        [],
        "registry is empty after the last close",
      );
    });

    it("Keep dismisses the card and keeps the chat; a later forged close-stop without a pending card is a no-op", async () => {
      const h = loadPanel(fakeRegistry(), true);
      const chatId = await startOneChat(h);
      const chat = h.registry.current!;
      chat.turnPhase = "running";
      h.panel.commands.connectToAgent(); // welcome via the palette command (D-03: chat/back removed)
      await closeRequest(chatId, h);

      await h.receive({ command: "chat/close-keep", chatId });
      await h.receive({ command: "chat/close-stop", chatId });

      assert.equal(
        chat.closeCalls,
        0,
        "Keep never closes; a forged stop cannot close either",
      );
      assert.deepEqual(h.registry.openIds, [chatId], "the chat stays open");
      assert.ok(
        h.lastView("welcome"),
        "card dismissed back to the welcome rows",
      );
    });

    it("a natural agent exit retires a pending Stop/Keep card — no stale confirm card, forged close-stop is inert (WR-01)", async () => {
      const h = loadPanel(fakeRegistry(), true);
      const chatId = await startOneChat(h);
      const chat = h.registry.current!;
      chat.turnPhase = "running";
      h.panel.commands.connectToAgent();
      await closeRequest(chatId, h);
      assert.ok(h.posts.some((p) => p.t === "close/confirm"));

      // The agent exits on its own — the chatId retires without doClose.
      h.registry.notifyLifecycle("closed");
      await flushTwice();
      const confirms = h.posts.filter((p) => p.t === "close/confirm").length;

      await h.receive({ command: "chat/close-stop", chatId });
      await h.receive({ command: "chat/close-keep", chatId });
      assert.equal(
        chat.closeCalls,
        1,
        "the closed event tore the chat down exactly once; the retired card's answers are inert",
      );
      assert.equal(
        h.posts.filter((p) => p.t === "close/confirm").length,
        confirms,
        "no stale confirm card is re-posted for the retired chatId",
      );
    });

    it("an unsent draft makes close show the card; clearing the draft restores immediate close", async () => {
      const h = loadPanel(fakeRegistry(), true);
      const chatId = await startOneChat(h);
      const chat = h.registry.current!;

      await h.receive({ command: "chat/draft", chatId, text: "unsent" });
      h.panel.commands.connectToAgent(); // welcome via the palette command (D-03: chat/back removed)
      await closeRequest(chatId, h);
      assert.equal(chat.closeCalls, 0);
      assert.ok(
        h.posts.some((p) => p.t === "close/confirm"),
        "draft alone triggers the card",
      );
      await h.receive({ command: "chat/close-keep", chatId });

      await activate(chatId, h);
      await h.receive({ command: "chat/draft", chatId, text: "" });
      h.panel.commands.connectToAgent(); // welcome via the palette command (D-03: chat/back removed)
      const postsBeforeFinalClose = h.posts.length;
      await closeRequest(chatId, h);

      assert.equal(chat.closeCalls, 1, "no draft + no turn closes immediately");
      assert.ok(
        !h.posts
          .slice(postsBeforeFinalClose)
          .some((p) => p.t === "close/confirm"),
        "no card was posted for the cleared draft",
      );
    });

    it("closing the focused chat from the chat view focuses a neighbor; closing the last chat returns to welcome", async () => {
      const h = loadPanel(fakeRegistry(), true);
      const firstId = await startOneChat(h);
      h.panel.commands.connectToAgent();
      await h.receive({ command: "welcome/click", name: "demo-agent" });
      const secondId = h.lastView("show-chat")!.chatId as string;

      await closeRequest(secondId, h);

      const shown = h.lastView("show-chat")!;
      assert.equal(
        shown.chatId,
        firstId,
        "focus moves to the surviving neighbor",
      );

      await closeRequest(firstId, h);
      assert.ok(
        h.lastView("welcome"),
        "last close returns to the welcome view",
      );
      assert.deepEqual(h.registry.openIds, []);
    });

    it("closing chat A mid-turn leaves chat B's stream untouched (SESS-04)", async () => {
      const h = loadPanel(fakeRegistry(), true);
      const firstId = await startOneChat(h);
      const first = h.registry.get(firstId)!.chat;
      first.turnPhase = "running";
      h.panel.commands.connectToAgent();
      await h.receive({ command: "welcome/click", name: "demo-agent" });
      const secondId = h.lastView("show-chat")!.chatId as string;
      const second = h.registry.get(secondId)!.chat;
      second.turnPhase = "running";
      h.panel.commands.connectToAgent();

      await closeRequest(firstId, h);
      await h.receive({ command: "chat/close-stop", chatId: firstId });

      assert.equal(first.closeCalls, 1);
      assert.equal(second.closeCalls, 0, "B keeps streaming through A's close");
      assert.equal(second.turnPhase, "running");
      assert.equal(
        h.lastView("show-chat")!.chatId,
        secondId,
        "the viewed chat is unchanged",
      );
    });
  });

  describe("chat/rename + widened chat/new accept/reject matrix (04-02)", () => {
    it("forged renames (unknown chatId, empty title, non-strings) post nothing; a valid rename publishes the snapshot (06.3-09)", async () => {
      const h = loadPanel(fakeRegistry(), true);
      const chatId = await startOneChat(h);
      for (const payload of [
        { command: "chat/rename" },
        { command: "chat/rename", chatId },
        { command: "chat/rename", chatId, title: "  " },
        { command: "chat/rename", chatId: "chat-evil", title: "x" },
        { command: "chat/rename", chatId: 42, title: "x" },
        { command: "chat/rename", chatId, title: "x".repeat(1_001) },
      ]) {
        await h.receive(payload as Record<string, unknown>);
      }
      assert.ok(
        h.panel.overview.snapshot().cards.every((c) => c.title !== "x"),
        "no rejected rename changed any card title",
      );
      await renameConversation(chatId, "Custom", h);
      assert.equal(
        h.panel.overview.snapshot().cards.find((c) => c.chatId === chatId)!.title,
        "Custom",
      );
    });

    it("a title at the 1k cap is accepted; an oversized chat/anchor is rejected without storing (WR-02/WR-03)", async () => {
      const h = loadPanel(fakeRegistry(), true);
      const chatId = await startOneChat(h);
      await renameConversation(chatId, "x".repeat(1_000), h);
      assert.equal(
        h.panel.overview.snapshot().cards.find((c) => c.chatId === chatId)!.title.length,
        1_000,
        "a title exactly at the cap is accepted",
      );
      const postsBefore = h.posts.length;
      await h.receive({
        command: "chat/anchor",
        chatId,
        anchorItemId: "a".repeat(257),
        pinned: true,
      });
      assert.equal(
        h.posts.length,
        postsBefore,
        "an oversized anchorItemId posts nothing",
      );
    });
  });
});
