// 06.3-08 (§15.3 step 5, Task 3): the unified §10.1 launcher behind every New
// entry point and the AO-11 palette/card close-guard parity — driven through
// the shared host harness (real panel controller + real registry).

import assert from "node:assert/strict";
import { flushTwice, attachFiles, loadHostPanel, startChatted, startChat, activateChat, waitUntil, type HostHarness } from "./support/panelHostHarness.js";
import { overviewRenderer, textOf, type Element as FakeElement } from "./support/fakeDom.js";
import { DEFAULT_INACTIVITY_WARNING_SECONDS } from "../src/host/turnWatchdog.js";
import type { OverviewPermittedAction } from "../src/agentOverview/contract.js";
import { snapshotOf, workingCard } from "./support/overviewFixtures.js";
import { validateOverviewIntent } from "../src/agentOverview/overviewIntentValidator.js";
import { BROWSER_ROOTS_ACTIONS } from "../src/agentOverview/rootsProjection.js";
import { createRootsPresentation } from "../src/server/rootsPresentation.js";
import { manualPorts } from "./support/manualTimer.js";
import { createChatApplication } from "../src/application/chatApplication.js";
import { fakeChat } from "./support/fakeChat.js";
import { hostDepsStub, registryStub } from "./support/panelStubs.js";
import { noopLog } from "../src/util/log.js";
import type { TurnState } from "../src/domain/turn.js";

type PanelHandle = HostHarness["panel"];

function lastView(h: HostHarness, view: string): Record<string, unknown> | undefined {
  return [...h.posts].reverse().find((p) => p.t === "view" && p.view === view);
}
describe("unified New-conversation launcher (06.3-08 §10.1)", () => {
  it("New prefills the current conversation's agent/cwd; cancel before registration creates no card and returns to it", async () => {
    const h = loadHostPanel();
    const first = await startChatted(h);
    h.panel.commands.newConversation();
    const welcome = lastView(h, "welcome");
    assert.ok(welcome, "launcher opens the welcome view");
    assert.deepEqual(welcome!.prefill, { agentName: "demo-agent", cwdDir: "/w", returnChatId: first });
    assert.equal(h.registry.all().length, 1, "cancel-pending: still exactly one conversation");
    await h.receive({ command: "welcome/launcher-cancel" });
    const shown = lastView(h, "show-chat");
    assert.equal(shown?.chatId, first, "cancel returns to the previous displayed conversation");
    assert.equal(h.registry.all().length, 1, "no phantom card from the cancelled launcher");
  });

  it("Start conversation registers exactly one new conversation with the shown directory", async () => {
    const h = loadHostPanel();
    await startChatted(h);
    h.panel.commands.newConversation();
    await h.receive({ command: "welcome/click", name: "demo-agent", cwdDir: "/w" });
    assert.equal(h.registry.all().length, 2, "exactly one registration");
    assert.equal(h.registry.all().filter((e) => e.cwd === "/w").length, 2, "prefilled cwd carried");
  });

  it("Change folder… re-picks the launcher directory through the native picker", async () => {
    const h = loadHostPanel(undefined, undefined, {
      pickFolder: () => Promise.resolve("/other"),
    });
    await startChatted(h);
    h.panel.commands.newConversation();
    await h.receive({ command: "welcome/change-folder" });
    const welcome = lastView(h, "welcome");
    assert.equal((welcome!.prefill as { cwdDir: string }).cwdDir, "/other");
  });
});
describe("overview view-title actions (06.3-08 §8.2/§10.2/§10.3)", () => {
  it("find opens the attention-ranked Quick Pick; nextInput is a visible no-op at zero targets", async () => {
    const h = loadHostPanel();
    await startChat(h);
    await h.panel.overviewActions.find();
    assert.equal(h.quickPicks.length, 1);
    h.panel.overviewActions.nextInput(); // zero needs-input chats → info message, no crash
    assert.equal(h.registry.all().length, 1);
    const notice = [...h.posts].reverse().find((p) => p.t === "message/set") as
      { message?: { code?: string; text?: string } } | undefined;
    assert.equal(notice?.message?.code, "overview.none-need-input");
    assert.equal(notice?.message?.text, "No conversation needs input.");
  });

  it("overview rename shares the one title write (overview card + Chat header + snapshot)", async () => {
    const h = loadHostPanel();
    const chatId = await startChat(h);
    h.panel.overviewActions.rename(chatId, "Renamed");
    assert.equal(
      h.panel.overview.snapshot().cards.find((c) => c.chatId === chatId)!.title,
      "Renamed",
    );
  });
});

describe("untargeted Next input (07-02 IN-01, §8.2)", () => {
  const needsInput = (h: HostHarness, chatId: string, toolCallId: string) =>
    void h.toolsFor(chatId).mock.requestPermission({
      sessionId: "s1",
      toolCall: { toolCallId, title: "run tests", kind: "other" },
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
    });

  it("arrivals update counts without selection changes; nextInput cycles creation order with zero ACP RPCs", async () => {
    const h = loadHostPanel();
    const a = await startChatted(h);
    const b = await startChatted(h);
    needsInput(h, a, "t-a");
    needsInput(h, b, "t-b");
    await flushTwice();
    await flushTwice();

    const arrived = h.panel.overview.snapshot();
    assert.equal(arrived.counts.needsInput, 2, "counts stay live");
    assert.deepEqual(arrived.selection, { t: "conversation", chatId: b }, "arrival never changes selection (still the last-started chat)");

    const rpcBefore = h.rpcCount();
    h.panel.overviewActions.nextInput();
    await flushTwice();
    assert.deepEqual(h.panel.overview.snapshot().selection, { t: "conversation", chatId: a }, "first target is the earliest in creation order");
    h.panel.overviewActions.nextInput();
    await flushTwice();
    assert.deepEqual(h.panel.overview.snapshot().selection, { t: "conversation", chatId: b }, "then the next in creation order");
    assert.equal(h.rpcCount(), rpcBefore, "attention navigation sends no ACP RPC");
  });
});
