// 8F7 (R-3): the chat-mount lifecycle on the shared fake DOM. `ensure()`
// mounts the real renderer and needs the full browser surface, so this file
// covers the switch/retire/draft/focus half the composition root drives.
// No private Element stub: the harness Element is the node type.

import assert from "node:assert/strict";
import { join } from "node:path";
import { messageText } from "../src/messages/catalog.js";
import type { MessageCode } from "../src/messages/model.js";
import { Element, loadWebviewModule, minimalContext } from "./support/fakeDom.js";

type ChatView = {
  update(message: unknown): void;
  flushAnchor(): void;
  retire(): void;
  dispose(): void;
};

type ChatMount = {
  ensure(): void;
  switchRoot(): void;
  retireStopped(): void;
  noteDraft(chatId: string, text: string): void;
  noteAnswer(message: Record<string, unknown>): void;
  applyRestoredDraft(): void;
  focusComposer(): void;
  consumeFocusAfterSwitch(): void;
};

type Setup = {
  env: ReturnType<typeof minimalContext>;
  chatMountFeature: ChatMount;
  chatMountRegion: Element;
  composer: Element;
  calls: string[];
  setCurrentChatId(next: string | undefined): void;
  setChatView(next: ChatView | undefined): void;
  getChatView(): ChatView | undefined;
  /** The mount's host-frame listener, captured by the fake `bridge.on`. */
  mountListener(message: unknown): void;
};

function setup(decorateHostFrame?: (message: unknown) => unknown): Setup {
  const env = minimalContext();
  const chatMountRegion = env.mountPoint("chat-mount");
  const composer = new Element("textarea");
  composer.dataset.role = "composer-input";
  composer.ownerDocument = env.document;
  chatMountRegion.ownerDocument = env.document;
  chatMountRegion.append(composer);
  const calls: string[] = [];
  let mountListener: (message: unknown) => void = () => assert.fail("the mount is not up");
  const session: { currentChatId: string | undefined } = { currentChatId: "c1" };
  let chatView: ChatView | undefined;
  const localStatus = {
    raise: (code: MessageCode, _scope: unknown, params?: unknown) => {
      calls.push(`status:${messageText(code, params as never)}`);
      return undefined;
    },
    clear: (key: string) => calls.push(`clear:${key}`),
  };
  const shell = {
    regions: { chatMount: chatMountRegion },
    showSurface: (surface: string) => calls.push(`surface:${surface}`),
  };
  const module = loadWebviewModule(
    env.context,
    join(__dirname, "..", "src", "webapp", "features", "chatMountFeature.js"),
  ) as { createChatMountFeature(ctx: Record<string, unknown>): ChatMount };
  const chatMountFeature = module.createChatMountFeature({
    shell,
    escapeStack: { close: (surface: string) => calls.push(`escape-close:${surface}`) },
    bridge: {
      on: (listener: (message: unknown) => void) => {
        mountListener = listener;
        return () => {};
      },
    },
    ...(decorateHostFrame ? { decorateHostFrame } : {}),
    browserActions: { copyText: async () => "copied", openSafeLink: () => "opened" },
    session,
    chatView: () => chatView,
    setChatView: (next: ChatView | undefined) => { chatView = next; },
    revisions: { forget: (chatId: string) => calls.push(`forget:${chatId}`), installed: () => {}, classify: () => "apply" },
    setDisplay: (state: string) => calls.push(`display:${state}`),
    postToHost: (message: Record<string, unknown>) => calls.push(`post:${String(message.command)}`),
    localStatus,
  });
  return {
    env,
    chatMountFeature,
    chatMountRegion,
    composer,
    calls,
    setCurrentChatId: next => { session.currentChatId = next; },
    setChatView: (next: ChatView | undefined) => { chatView = next; },
    getChatView: () => chatView,
    mountListener: message => mountListener(message),
  };
}

describe("chat mount feature (compiled module via shared fakeDom)", () => {
  it("switches the root: forgets the outgoing base, disposes the mount and shows the loading line", () => {
    const s = setup();
    const view: ChatView = {
      update: () => {},
      flushAnchor: () => {},
      retire: () => {},
      dispose: () => s.calls.push("dispose"),
    };
    s.setChatView(view);
    s.setCurrentChatId("c1");
    s.chatMountFeature.switchRoot();
    assert.deepEqual(s.calls.filter(call => call !== "escape-close:launcher"), [
      "forget:c1",
      "dispose",
      "status:Loading conversation…",
      "display:loading",
    ]);
    assert.equal(s.getChatView(), undefined);
  });

  it("restores focus to the new composer only when the old mount owned it", () => {
    const s = setup();
    s.setChatView({ update: () => {}, flushAnchor: () => {}, retire: () => {}, dispose: () => {} });
    s.composer.focus();
    s.chatMountFeature.switchRoot();
    s.setChatView({ update: () => {}, flushAnchor: () => {}, retire: () => {}, dispose: () => {} });
    s.env.document.activeElement = null;
    s.chatMountFeature.consumeFocusAfterSwitch();
    assert.equal(s.env.document.activeElement, s.composer);

    // A switch while focus is outside the mount never steals focus.
    s.env.document.activeElement = null;
    s.chatMountFeature.switchRoot();
    s.chatMountFeature.consumeFocusAfterSwitch();
    assert.equal(s.env.document.activeElement, null);
  });

  it("retires (never disposes) a stopped chat's mount", () => {
    const s = setup();
    s.setChatView({ update: () => {}, flushAnchor: () => {}, retire: () => s.calls.push("retire"), dispose: () => s.calls.push("dispose") });
    s.chatMountFeature.retireStopped();
    assert.deepEqual(s.calls, ["retire"]);
  });

  it("applies a restore draft once, only to its presented chat", () => {
    const s = setup();
    const updates: unknown[] = [];
    s.setChatView({ update: message => { updates.push(message); }, flushAnchor: () => {}, retire: () => {}, dispose: () => {} });
    s.setCurrentChatId("c1");
    s.chatMountFeature.noteDraft("c2", "other");
    s.chatMountFeature.applyRestoredDraft();
    assert.deepEqual(updates, [], "a draft for another chat stays pending");

    s.setCurrentChatId("c2");
    s.chatMountFeature.applyRestoredDraft();
    assert.equal(JSON.stringify(updates), JSON.stringify([{ t: "draft-recovered", chatId: "c2", text: "other", source: "restore" }]));
    s.chatMountFeature.applyRestoredDraft();
    assert.equal(updates.length, 1, "the draft is consumed once");
  });

  it("host frames reach the mounted view through decorateHostFrame", () => {
    const stamped: string[] = [];
    const s = setup(message => {
      stamped.push(String((message as Record<string, unknown>).view));
      return { ...(message as Record<string, unknown>), displayDefaults: { reasoningMode: "collapsed", toolMode: "auto" } };
    });
    s.chatMountFeature.ensure();
    s.mountListener({ t: "view", view: "show-chat", chatId: "c1", cwd: "/ws" });
    assert.deepEqual(stamped, ["show-chat"]);
    const checked = s.chatMountRegion.find((e) =>
      e.dataset.role === "visibility-option" && e.dataset.kind === "reasoning" && e.getAttribute("aria-checked") === "true");
    assert.equal(checked?.dataset.mode, "collapsed");
  });

  it("the answer to a send reaches a chat that is not shown", () => {
    const s = setup();
    const show = (chatId: string, draft: string | null): Element & { readOnly?: boolean } => {
      s.setCurrentChatId(chatId);
      s.chatMountFeature.switchRoot();
      s.chatMountFeature.ensure();
      s.mountListener({ t: "view", view: "show-chat", chatId, cwd: "/ws", draft });
      return s.chatMountRegion.querySelector("[data-role='composer-input']")!;
    };
    const first = show("c1", null);
    first.value = "once";
    first.dispatch("input");
    first.dispatch("keydown", { key: "Enter" });
    assert.equal(show("c2", null).readOnly, false);
    assert.equal(show("c1", "once").readOnly, true, "still waiting for the answer");
    show("c2", null);
    s.chatMountFeature.noteAnswer({ t: "submission-state", chatId: "c1", state: "accepted" });
    assert.equal(show("c1", null).readOnly, false);
  });
});
