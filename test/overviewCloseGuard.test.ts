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
describe("palette/card close-guard parity (06.3-08 §10.3/AO-11)", () => {
  async function chattedWithDraft(): Promise<{ h: HostHarness; chatId: string }> {
    const h = loadHostPanel();
    const chatId = await startChat(h);
    // A draft alone arms the §10.4 confirmation (no destructive bypass).
    await h.receive({ command: "chat/draft", chatId, text: "unsent" });
    return { h, chatId };
  }

  it("the palette stop routes through the SAME guard: drafted chat gets the confirmation, not a teardown", async () => {
    let picked: unknown;
    const h = loadHostPanel(undefined, undefined, { pickResult: () => picked });
    const chatId = await startChat(h);
    await h.receive({ command: "chat/draft", chatId, text: "unsent" });
    picked = { chatId };
    await h.panel.commands.stopChat();
    assert.equal(h.quickPicks.length, 1, "one pick");
    const items = h.quickPicks[0] as { label: string; description: string; detail: string; chatId: string }[];
    assert.equal(items[0].chatId, chatId);
    assert.ok(items[0].description.length > 0, "state shown");
    assert.ok(items[0].detail.includes("demo-agent"), "agent shown");
    assert.ok(
      h.posts.some((p) => p.t === "close/confirm" && p.chatId === chatId),
      "the guard armed the single host-owned confirmation",
    );
    assert.equal(h.registry.all().length, 1, "the chat was NOT torn down without approval");
  });

  const confirmsClose = (h: HostHarness, chatId: string): boolean =>
    h.posts.some((p) => p.t === "close/confirm" && p.chatId === chatId);

  it("an attached file counts as unsent work", async () => {
    const h = loadHostPanel();
    const chatId = await startChat(h);
    await attachFiles(h, chatId, "notes.txt");
    h.panel.overviewActions.closeRequest(chatId);
    await waitUntil(() => confirmsClose(h, chatId), "close confirmation");
    assert.ok(confirmsClose(h, chatId));
    assert.equal(h.registry.all().length, 1);
  });

  it("the card close-request rides the same guard; approval then closes exactly once", async () => {
    const { h, chatId } = await chattedWithDraft();
    h.panel.overviewActions.closeRequest(chatId);
    await waitUntil(() => confirmsClose(h, chatId), "close confirmation");
    assert.ok(confirmsClose(h, chatId));
    assert.equal(h.registry.all().length, 1, "guard holds without approval");
    h.panel.overviewActions.closeConfirm(chatId);
    await waitUntil(() => h.registry.all().length === 0, "chat torn down");
    assert.equal(h.registry.all().length, 0, "approval tears down exactly once");
    assert.ok(!h.posts.some((p) => p.t === "view" && p.view === "welcome" && (p as { prefill?: unknown }).prefill !== undefined));
  });

  it("close-cancel withdraws the stop guard so a late close-stop cannot close the chat", async () => {
    const { h, chatId } = await chattedWithDraft();
    h.panel.overviewActions.closeRequest(chatId);
    await waitUntil(() => confirmsClose(h, chatId), "close confirmation");
    h.panel.overviewActions.closeCancel(chatId);
    await flushTwice();
    await h.receive({ command: "chat/close-stop", chatId });
    assert.equal(h.registry.all().length, 1, "Keep withdrew the guarded confirmation");
  });
});
