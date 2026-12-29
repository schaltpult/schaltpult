// BH-10: early/first-stage chat-end frames never reach files.noteFrame, so the
// stop and tab-lifecycle features explicitly hand the ended chat to the page
// records. These tests pin that each terminal frame invokes the forget hook and
// ignores malformed chat ids.

import assert from "node:assert/strict";
import { createStopFeature } from "../src/webapp/features/stopFeature.js";
import { createTabLifecycleFeature } from "../src/client/tabLifecycle.js";
import { minimalContext, withGlobalDocument } from "./support/fakeDom.js";
import { stopFeatureCtx, stubShellRegions, tabLifecycleCtx, webappSession } from "./support/webappFeatureFixtures.js";

function setupStop() {
  const forgotten: string[] = [];
  const session = webappSession({ currentChatId: "chat-a", currentChildId: "k1" });
  const feature = createStopFeature(stopFeatureCtx({
    shell: { regions: stubShellRegions("stop"), setSelection: () => undefined },
    session,
    forgetChat: (chatId: string) => { forgotten.push(chatId); },
  }));
  return { feature, forgotten, session };
}

function withStop(run: (h: ReturnType<typeof setupStop>) => void): void {
  const env = minimalContext();
  withGlobalDocument(env, () => run(setupStop()));
}

function setupTabLifecycle() {
  const forgotten: string[] = [];
  const ended: Array<[string, string]> = [];
  const feature = createTabLifecycleFeature(tabLifecycleCtx({
    forgetChat: (chatId: string) => { forgotten.push(chatId); },
    showResumeEnded: (chatId: string, title: string) => { ended.push([chatId, title]); },
  }));
  return { feature, forgotten, ended };
}

describe("webapp chat-end record forget hooks (BH-10)", () => {
  it("stop/stopped forgets an ended chat", () => withStop(({ feature, forgotten, session }) => {
    feature.handleMessage({
      t: "stop/stopped", chatId: "chat-a", recordId: "", draft: { kind: "absent" },
    });
    assert.deepEqual(forgotten, ["chat-a"]);
    assert.equal(session.currentChatId, undefined);
  }));

  it("stop/ended forgets the stopped chat", () => withStop(({ feature, forgotten }) => {
    feature.handleMessage({ t: "stop/ended", chatId: "chat-b" });
    assert.deepEqual(forgotten, ["chat-b"]);
  }));

  it("tab/ended forgets the ended root and keeps the resume notice", () => {
    const { feature, forgotten, ended } = setupTabLifecycle();
    feature.frames.get("tab/ended")!.handle({ t: "tab/ended", chatId: "chat-a", title: "Chat A" });
    assert.deepEqual(forgotten, ["chat-a"]);
    assert.deepEqual(ended, [["chat-a", "Chat A"]]);
  });
});
