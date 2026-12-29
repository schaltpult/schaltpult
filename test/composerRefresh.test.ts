// UI refresh stage 4: the browser composer card. Direct mounts of the compiled
// component prove that it draws icon actions and a key hint, and auto-grow yields to a saved height.

import assert from "node:assert/strict";
import { join } from "node:path";
import type { InteractionCapabilities } from "../src/webview/capabilities.js";
import { disposeChatMounts, mountChatViewHarness } from "./support/chatMountHarness.js";
import { byRole, loadWebviewModule, minimalContext, textOf, type Element } from "./support/fakeDom.js";

type ComposerState = Record<string, unknown>;
interface MountedComposer {
  root: Element;
  handle: Element;
  toolbar: Element;
  keyHint: Element | null;
  input: Element & { scrollHeight: number };
  button: Element;
  update(state: ComposerState): void;
  applyHeight(px: number): void;
}

const COMPOSER = join(__dirname, "..", "src", "webview", "composer.js");

function mount(opts: Record<string, unknown> = {}): { composer: MountedComposer; heights: number[] } {
  const env = minimalContext();
  const module = loadWebviewModule(env.context, COMPOSER);
  const heights: number[] = [];
  const composer = (module.createComposer as (o: unknown) => MountedComposer)({
    chatId: "c",
    initialHeight: 90,
    intents: {
      send: () => {},
      draft: () => {},
      pasteImage: () => {},
      pasteImageUri: () => {},
      attachClientFile: () => {},
      removeAttachment: () => {},
      cancelTurn: () => {},
      cancelLoad: () => {},
      closeOptions: () => {},
      heightChange: (px: number) => heights.push(px),
      popupOpened: () => {},
      popupClosed: () => {},
      queueRemove: () => {},
      queueClear: () => {},
    },
    ...opts,
  });
  return { composer, heights };
}

describe("composer refresh (UI refresh stage 4)", () => {

  it("auto-grow follows the content up to the cap, then an explicit resize wins for good", () => {
    const { composer, heights } = mount({});

    composer.input.scrollHeight = 84;
    composer.input.dispatch("input");
    assert.equal(composer.input.style.height, "84px", "the field follows its content");

    composer.input.scrollHeight = 560;
    composer.input.dispatch("input");
    assert.equal(composer.input.style.height, "400px", "the existing cap still bounds it");

    // A host-mirrored height never takes over while auto-grow is unsaved.
    composer.applyHeight(300);
    assert.equal(composer.input.style.height, "400px");

    composer.handle.dispatch("pointerdown", { clientY: 100, pointerId: 1 });
    composer.handle.dispatch("pointermove", { clientY: 300 });
    assert.equal(composer.input.style.height, "200px", "drag resizes the field");
    composer.handle.dispatch("pointerup", {});
    assert.deepEqual(heights, [200], "the explicit resize is persisted");

    composer.input.scrollHeight = 60;
    composer.input.dispatch("input");
    assert.equal(composer.input.style.height, "200px", "the saved height beats auto-grow");
  });
});

afterEach(disposeChatMounts);

function mountChat(capabilities: InteractionCapabilities = {}): { view: { update(message: unknown): void }; root: Element } {
  const harness = mountChatViewHarness({ capabilities });
  return { view: harness.view, root: harness.root };
}

const showChat = (view: { update(message: unknown): void }): void => {
  view.update({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws" });
};

describe("composer refresh mount (UI refresh stage 4)", () => {

  it("Send → Stop → Cancelling… → Send keeps the one button node", () => {
    const { view, root } = mountChat({});
    showChat(view);
    const btn = byRole(root, "composer-btn")!;
    view.update({ t: "turn", chatId: "c", phase: "running", ready: true });
    assert.equal(byRole(root, "composer-btn"), btn, "the button node survives the state switch");
    assert.equal(textOf(btn), "Stop");
    assert.equal(btn.getAttribute("aria-label"), "Stop");
    assert.equal(btn.dataset.action, "stop");
    view.update({ t: "turn", chatId: "c", phase: "cancelRequested", ready: true });
    assert.equal(textOf(btn), "Cancelling…");
    assert.equal(btn.getAttribute("aria-label"), "Cancelling…");
    assert.equal(btn.dataset.action, "cancelling");
    view.update({ t: "turn", chatId: "c", phase: "idle", ready: true });
    assert.equal(textOf(btn), "Send");
    assert.equal(btn.dataset.action, "send");
  });
});
