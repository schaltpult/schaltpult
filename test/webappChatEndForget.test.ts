// BH-10: early/first-stage chat-end frames never reach files.noteFrame, so the
// stop and tab-lifecycle features explicitly hand the ended chat to the page
// records. These tests pin that each terminal frame invokes the forget hook and
// ignores malformed chat ids.

import assert from "node:assert/strict";
import { createStopFeature } from "../src/webapp/features/stopFeature.js";
import { createTabLifecycleFeature } from "../src/webapp/features/tabLifecycleFeature.js";
import { Element, minimalContext } from "./support/fakeDom.js";

const GLOBAL = globalThis as { document?: unknown };
const ORIGINAL_DOCUMENT = GLOBAL.document;
afterEach(() => { GLOBAL.document = ORIGINAL_DOCUMENT; });

function setupStop() {
  const env = minimalContext();
  const doc = env.context.document as unknown as Record<string, unknown>;
  doc.querySelector = () => null;
  GLOBAL.document = env.context.document;
  const elements = {
    chatBody: new Element("div"),
    rejectedWork: new Element("div"),
    chatMount: new Element("div"),
    resumeEnded: Object.assign(new Element("div"), { hidden: true }),
  };
  const forgotten: string[] = [];
  const session = { currentChatId: "chat-a" as string | undefined, currentChildId: "k1" as string | undefined };
  const feature = createStopFeature({
    shell: {
      regions: elements,
      setSelection: () => undefined,
    },
    session,
    applyShellSelection: () => undefined,
    forgetDisplayedChild: () => undefined,
    setDisplay: () => undefined,
    clearStoredChat: () => undefined,
    clearLoadingConversation: () => undefined,
    postToHost: () => undefined,
    announce: () => undefined,
    endReceiptOwner: () => undefined,
    forgetChat: (chatId: string) => { forgotten.push(chatId); },
    installed: () => undefined,
    retireChatView: () => undefined,
    resumeEndedTitle: () => undefined,
  } as never);
  return { feature, forgotten, session };
}

function setupTabLifecycle() {
  const forgotten: string[] = [];
  const ended: Array<[string, string]> = [];
  const feature = createTabLifecycleFeature({
    forgetChat: (chatId: string) => { forgotten.push(chatId); },
    showResumeEnded: (chatId: string, title: string) => { ended.push([chatId, title]); },
  } as never);
  return { feature, forgotten, ended };
}

describe("webapp chat-end record forget hooks (BH-10)", () => {
  it("stop/stopped forgets an ended chat", () => {
    const { feature, forgotten, session } = setupStop();
    feature.handleMessage({
      t: "stop/stopped", chatId: "chat-a", recordId: "", draft: { kind: "absent" }, transcriptItems: 0,
    });
    assert.deepEqual(forgotten, ["chat-a"]);
    assert.equal(session.currentChatId, undefined);
  });

  it("stop/ended forgets the stopped chat", () => {
    const { feature, forgotten } = setupStop();
    feature.handleMessage({ t: "stop/ended", chatId: "chat-b" });
    assert.deepEqual(forgotten, ["chat-b"]);
  });

  it("stop/ended and stop/stopped with malformed chat ids never invoke forget", () => {
    const { feature, forgotten } = setupStop();
    feature.handleMessage({ t: "stop/ended" });
    feature.handleMessage({ t: "stop/ended", chatId: 42 });
    assert.deepEqual(forgotten, []);
    const second = setupStop();
    second.session.currentChatId = undefined;
    second.feature.handleMessage({
      t: "stop/stopped", chatId: "", recordId: "", draft: { kind: "absent" }, transcriptItems: 0,
    });
    assert.deepEqual(second.forgotten, []);
  });

  it("tab/ended forgets the ended root and keeps the resume notice", () => {
    const { feature, forgotten, ended } = setupTabLifecycle();
    feature.frames.get("tab/ended")!.handle({ t: "tab/ended", chatId: "chat-a", title: "Chat A" });
    assert.deepEqual(forgotten, ["chat-a"]);
    assert.deepEqual(ended, [["chat-a", "Chat A"]]);
  });

  it("tab/ended with a malformed chat id never invokes forget", () => {
    const { feature, forgotten } = setupTabLifecycle();
    feature.frames.get("tab/ended")!.handle({ t: "tab/ended" });
    feature.frames.get("tab/ended")!.handle({ t: "tab/ended", chatId: "", title: "Empty" });
    assert.deepEqual(forgotten, []);
  });
});
