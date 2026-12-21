// Extracted from ./chatMountFeature.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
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
  let currentChatId: string | undefined = "c1";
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
    currentChatId: () => currentChatId,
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
    setCurrentChatId: next => { currentChatId = next; },
    setChatView: (next: ChatView | undefined) => { chatView = next; },
    getChatView: () => chatView,
    mountListener: message => mountListener(message),
  };
}

describe("chat mount feature (compiled module via shared fakeDom)", () => {

  it("focuses the composer directly", () => {
    const s = setup();
    s.composer.ownerDocument = s.env.document;
    s.chatMountFeature.focusComposer();
    assert.equal(s.env.document.activeElement, s.composer);
  });
});
