// The welcome frame is the one launch boundary: a declined/failed start ends
// there, whether a live chat view stays mounted behind it or not.

import assert from "node:assert/strict";
import { join } from "node:path";
import { loadWebviewModule, minimalContext } from "./support/fakeDom.js";
import { viewPresentationCtx, webappSession } from "./support/webappFeatureFixtures.js";
import type { ChatDisplay } from "../src/client/ackGate.js";

type Presented = { calls: string[]; starting: boolean; clears: number; display: ChatDisplay; session: { currentChatId?: string; currentChildId?: string } };

function setup(mounted: boolean): { state: Presented; present(record: Record<string, unknown>): string } {
  const env = minimalContext();
  const session = webappSession({ currentChatId: "c1", currentChildId: "k1" });
  const state: Presented = { calls: [], starting: true, clears: 0, display: "consent", session };
  type ViewCtx = ReturnType<typeof viewPresentationCtx>;
  const module = loadWebviewModule(
    env.context,
    join(__dirname, "..", "src", "client", "viewPresentation.js"),
  ) as { createViewPresentationFeature(ctx: ViewCtx): { present(record: Record<string, unknown>): string } };
  const feature = module.createViewPresentationFeature(viewPresentationCtx({
    display: () => state.display,
    launcher: {
      setStarting: (next: boolean) => { state.starting = next; state.calls.push(`starting:${next}`); },
      conversationPresented: (chatId: string, startId?: string) => { state.calls.push(`presented:${chatId}:${startId ?? ""}`); },
      clearPendingPrompt: () => { state.clears += 1; state.calls.push("clear-pending"); },
    },
    chatView: () => mounted ? {} : undefined,
    session,
    setDisplay: (display: ChatDisplay) => { state.display = display; state.calls.push(`display:${display}`); },
  }));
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
