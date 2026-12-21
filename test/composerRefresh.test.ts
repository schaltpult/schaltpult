// UI refresh stage 4: the browser composer card. Direct mounts of the compiled
// component prove the native composer is untouched, the refreshed one draws
// icon actions and a key hint, and auto-grow yields to a saved height.

import assert from "node:assert/strict";
import { join } from "node:path";
import { loadWebviewModule, minimalContext, textOf, type Element } from "./support/fakeDom.js";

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

const byRole = (root: Element, role: string): Element | undefined => root.find((el) => el.dataset.role === role);
const isIcon = (el: Element): boolean => el.tag === "svg" && el.getAttribute("class") === "acp-icon";

describe("composer refresh (UI refresh stage 4)", () => {
  it("the native composer keeps its shipped structure, labels and the 90px floor", () => {
    const { composer } = mount({ initialHeight: 90 });
    assert.equal(composer.root.dataset.presentation, undefined, "no refreshed marker");
    assert.equal(composer.input.style.height, "90px", "the saved/clamped height applies");
    assert.equal(composer.keyHint, null, "no key hint on the native mount");

    const btn = byRole(composer.root, "composer-btn")!;
    assert.ok(!btn.classList.contains("acp-btn"), "the shipped button class is kept");
    assert.equal(btn.getAttribute("aria-label"), null, "the shipped text names the button");
    assert.equal(textOf(btn), "Send");
    assert.equal(btn.find(isIcon), undefined, "the shipped inline SVG is not the icon module");

    const attach = byRole(composer.root, "composer-attach")!;
    assert.equal(attach.getAttribute("aria-label"), "Attach files");
    assert.equal(textOf(attach), "Attach");
  });

  it("the refreshed composer draws icon actions and keeps the labels in the DOM", () => {
    const { composer } = mount({ presentation: "refreshed" });
    assert.equal(composer.root.dataset.presentation, "refreshed");
    assert.equal(composer.input.style.height, "52px", "auto-grow starts at the two-line floor");

    const btn = byRole(composer.root, "composer-btn")!;
    assert.ok(btn.classList.contains("acp-btn"), "the primary primitive carries the action");
    assert.equal(btn.dataset.variant, "primary");
    assert.equal(btn.getAttribute("aria-label"), "Send");
    assert.equal(btn.dataset.action, "send");
    assert.ok(btn.find(isIcon), "an acp-icon glyph is inside the button");
    assert.equal(textOf(btn), "Send", "the label stays as sr-only text for text locators");

    const attach = byRole(composer.root, "composer-attach")!;
    assert.ok(attach.classList.contains("acp-icon-btn"));
    assert.equal(attach.getAttribute("aria-label"), "Attach");
    assert.equal(textOf(attach), "Attach");
    assert.ok(attach.find(isIcon), "the paperclip is built by icon()");

    const hint = composer.keyHint!;
    assert.ok(hint, "the key hint is mounted");
    const keys = hint.querySelectorAll("kbd").filter((el) => el.classList.contains("acp-kbd"));
    assert.deepEqual(keys.map((el) => el.textContent), ["Enter", "Shift+Enter"]);
    const hintText = textOf(hint);
    assert.ok(hintText.includes("to send") && hintText.includes("for newline"), hintText);
    assert.equal(hint.getAttribute("aria-hidden"), "true", "the textarea help already says it");
  });

  it("auto-grow follows the content up to the cap, then an explicit resize wins for good", () => {
    const { composer, heights } = mount({ presentation: "refreshed" });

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

  it("a saved preferred height wins from the first mount", () => {
    const { composer } = mount({ presentation: "refreshed", initialHeight: 250, heightSaved: true });
    assert.equal(composer.input.style.height, "250px");
    composer.input.scrollHeight = 84;
    composer.input.dispatch("input");
    assert.equal(composer.input.style.height, "250px");
  });
});

function mountChat(capabilities: Record<string, unknown>): { view: { update(message: unknown): void }; root: Element } {
  const env = minimalContext();
  const module = loadWebviewModule(env.context, join(__dirname, "..", "src", "webview", "chatMount.js"));
  const view = (module.mountChatView as (o: unknown) => { update(message: unknown): void })({
    root: env.root,
    bridge: {
      post: () => {},
      subscribe: () => () => undefined,
      ready: () => undefined,
    },
    capabilities,
  });
  return { view, root: env.root };
}

const showChat = (view: { update(message: unknown): void }): void => {
  view.update({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws" });
};

describe("composer refresh mount (UI refresh stage 4)", () => {
  it("the native mount keeps the status bar below the composer and mounts no hint", () => {
    const { view, root } = mountChat({});
    showChat(view);
    const bar = byRole(root, "status-bar")!;
    assert.equal(bar.parentElement?.dataset.role, "bottom", "the bar stays a bottom row");
    assert.equal(root.find((el) => el.classList.contains("composer-key-hint")), undefined);
  });

  it("the refreshed mount carries the status bar inside the card, the hint below it", () => {
    const { view, root } = mountChat({ presentation: "refreshed" });
    showChat(view);
    const composer = root.find((el) => el.classList.contains("composer"))!;
    const bar = byRole(root, "status-bar")!;
    assert.ok(bar.closest(".composer") === composer, "the status bar rides the composer toolbar");
    const hint = root.find((el) => el.classList.contains("composer-key-hint"))!;
    assert.ok(hint, "the hint is mounted");
    assert.equal(hint.closest(".composer"), null, "the hint sits below the card");
    assert.equal(hint.parentElement?.dataset.role, "bottom");
  });

  it("Send → Stop → Cancelling… → Send keeps the one button node", () => {
    const { view, root } = mountChat({ presentation: "refreshed" });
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
