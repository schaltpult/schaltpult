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
describe("welcome/remove-confirm intent security", () => {
  const removalPlan = (): Extract<RemovalHandle, { ok: true }> => ({
    ok: true,
    target: "user",
    apply: async () => ({}),
  });

  it("rejected without a host-owned pendingRemoveAgent — no teardown, no write, no posts", async () => {
    const reg = fakeRegistry();
    const writes: string[] = [];
    const h = loadPanel(reg, true, {
      removeAgent: async (name) => ({
        ...removalPlan(),
        apply: async () => {
          writes.push(name);
          return {};
        },
      }),
    });
    const chatId = await startOneChat(h);
    const chat = reg.get(chatId)!.chat;
    const postsBefore = h.posts.length;

    for (const payload of [
      { command: "welcome/remove-confirm", agentName: "demo-agent" },
      { command: "welcome/remove-confirm" },
      { command: "welcome/remove-confirm", agentName: 42 },
      { command: "welcome/remove-cancel", agentName: "demo-agent" },
      { command: "welcome/add-agent" }, // add-agent only acts on the welcome view
    ]) {
      await h.receive(payload as Record<string, unknown>);
    }

    assert.equal(
      chat.closeCalls,
      0,
      "no teardown without a pending confirmation",
    );
    assert.deepEqual(writes, [], "no settings write");
    assert.equal(h.posts.length, postsBefore, "rejected intents post nothing");
  });

  it("accepted when the payload matches the host-owned pending agent, then rejected again (consumed once)", async () => {
    const reg = fakeRegistry();
    const writes: string[] = [];
    const h = loadPanel(reg, true, {
      removeAgent: async (name) => ({
        ...removalPlan(),
        apply: async () => {
          writes.push(name);
          return {};
        },
      }),
      panelVisible: () => true,
    });
    const chatId = await startOneChat(h);
    const chat = reg.get(chatId)!.chat;
    h.panel.commands.connectToAgent(); // welcome via the palette command (D-03: chat/back removed)

    await h.panel.requestRemoveAgent("demo-agent");
    const card = h.posts.find((p) => p.t === "remove/confirm-card") as
      { agentName?: string } | undefined;
    assert.ok(card, "pending removal pins the confirmation card");
    assert.equal(card!.agentName, "demo-agent");

    await h.receive({ command: "welcome/remove-confirm", agentName: "demo-agent" });
    assert.equal(chat.closeCalls, 1, "the agent's chat is torn down once");
    assert.deepEqual(writes, ["demo-agent"], "the write follows the teardown");

    const postsAfter = h.posts.length;
    await h.receive({ command: "welcome/remove-confirm", agentName: "demo-agent" });
    await h.receive({ command: "welcome/remove-cancel", agentName: "demo-agent" });
    assert.equal(
      chat.closeCalls,
      1,
      "consumed pending state — duplicates are no-ops",
    );
    assert.equal(writes.length, 1);
    assert.equal(h.posts.length, postsAfter);
  });
});
