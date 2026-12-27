// The welcome frame is the one launch boundary: a declined/failed start ends
// there, whether a live chat view stays mounted behind it or not.

import assert from "node:assert/strict";
import { join } from "node:path";
import { loadWebviewModule, minimalContext } from "./support/fakeDom.js";

type Presented = { calls: string[]; starting: boolean; clears: number; display: string; session: { currentChatId?: string; currentChildId?: string } };

function setup(mounted: boolean): { state: Presented; present(record: Record<string, unknown>): string } {
  const env = minimalContext();
  const state: Presented = { calls: [], starting: true, clears: 0, display: "consent", session: { currentChatId: "c1", currentChildId: "k1" } };
  const module = loadWebviewModule(
    env.context,
    join(__dirname, "..", "src", "client", "viewPresentation.js"),
  ) as { createViewPresentationFeature(ctx: Record<string, unknown>): { present(record: Record<string, unknown>): string } };
  const feature = module.createViewPresentationFeature({
    showChatSurface: () => {},
    display: () => state.display,
    clearEndedSurfaces: () => {},
    navigation: { accepts: () => true, settle: () => {} },
    chatMount: { switchRoot: () => {}, ensure: () => {}, consumeFocusAfterSwitch: () => {}, applyRestoredDraft: () => {} },
    ack: { beginPresentation: () => {}, forgetDisplayedChild: () => {}, scheduleMeasure: () => {} },
    launcher: {
      setStarting: (next: boolean) => { state.starting = next; state.calls.push(`starting:${next}`); },
      conversationPresented: (chatId: string, startId?: string) => { state.calls.push(`presented:${chatId}:${startId ?? ""}`); },
      clearPendingPrompt: () => { state.clears += 1; state.calls.push("clear-pending"); },
    },
    stop: {
      resetForChat: () => {},
      onChatPresented: () => {},
    },
    failed: { onChatPresented: () => {} },
    projects: { renderRecents: () => {} },
    chatView: () => mounted ? {} : undefined,
    reconnect: () => undefined,
    session: Object.assign(state.session, { selection: { kind: "absent" }, restoring: false, awaitingNextInput: false }),
    rememberChat: () => {},
    clearStoredChat: () => {},
    welcome: () => {},
    setDisplay: (display: string) => { state.display = display; state.calls.push(`display:${display}`); },
    clearLoadingConversation: () => {},
    applyShellSelection: () => {},
  });
  return { state, present: record => feature.present(record) };
}

describe("view presentation feature", () => {
  it("clears the pending launcher prompt and start on a welcome over a mounted chat", () => {
    const h = setup(true);
    assert.equal(h.present({ view: "welcome" }), "continue");
    assert.equal(h.state.starting, false);
    assert.equal(h.state.clears, 1);
    assert.equal(h.state.display, "empty", "the consent display does not survive the welcome");
    assert.deepEqual([h.state.session.currentChatId, h.state.session.currentChildId], [undefined, undefined], "the covered chat is not shown any more");
  });

  it("clears the pending launcher prompt and start on a welcome without a mounted chat", () => {
    const h = setup(false);
    assert.equal(h.present({ view: "welcome" }), "stop");
    assert.equal(h.state.starting, false);
    assert.equal(h.state.clears, 1);
  });

  it("forwards a show-chat frame's startId to the launcher", () => {
    const h = setup(true);
    assert.equal(h.present({ view: "show-chat", chatId: "c1", cwd: "/w", startId: "start-7" }), "continue");
    assert.ok(h.state.calls.includes("presented:c1:start-7"), "the frame's startId reaches conversationPresented");
  });
});
