// A message over the host's limit: the box keeps the whole text and says so,
// nothing is sent, and the saved draft is the beginning of it.

import assert from "node:assert/strict";
import { join } from "node:path";
import { MESSAGE_CAP } from "../src/client/composerSubmission.js";
import { createChatMemory, type ChatMemory } from "../src/presentation/chatMemory.js";
import { loadWebviewModule, minimalContext, renderer, textOf, type Element } from "./support/fakeDom.js";

const LONG = `${"x".repeat(MESSAGE_CAP)} the question`;
const BEGINNING = LONG.slice(0, MESSAGE_CAP);

type View = { root: Element; sent: Record<string, unknown>[]; receive(message: unknown): void };

/** `shared`: the web app's message box, else VS Code's. */
function mount(shared: boolean, memory: ChatMemory = createChatMemory()): View {
  const env = minimalContext();
  const module = loadWebviewModule(env.context, join(__dirname, "..", "src", "webview", "chatMount.js"));
  const sent: Record<string, unknown>[] = [];
  const view = (module.mountChatView as (input: unknown) => { update(message: unknown): void })({
    root: env.root, memory,
    bridge: { post: (message: Record<string, unknown>) => sent.push(message), subscribe: () => () => undefined, ready: () => undefined },
    capabilities: { ...(shared ? { sharedQueue: true } : {}) },
  });
  const receive = (message: unknown): void => view.update(message);
  return { root: env.root, sent, receive };
}
function show(view: View, chatId = "c", draft?: string): void {
  view.receive({ t: "view", view: "show-chat", chatId, cwd: "/ws", bannerTitle: "demo-agent", ...(draft === undefined ? {} : { draft }) });
  view.receive({ t: "turn", chatId, phase: "idle", ready: true });
}
const role = (view: Pick<View, "root">, name: string): Element | undefined => view.root.find(el => el.dataset.role === name);
const box = (view: View): Element => role(view, "composer-input")!;
const of = (view: View, command: string): Record<string, unknown>[] => view.sent.filter(message => message.command === command);
function type(view: View, text: string): void {
  box(view).value = text;
  box(view).dispatch("input");
}

describe("composer: a message over the limit", () => {
  for (const shared of [true, false]) {
    it(`keeps the text, says how long it is and sends nothing (${shared ? "web app" : "VS Code"})`, () => {
      const view = mount(shared);
      show(view);
      view.receive({ t: "turn", chatId: "c", phase: "idle", ready: true, sendNowOffered: true });
      type(view, LONG);
      assert.equal(box(view).value, LONG);
      const note = role(view, "composer-length-note")!;
      assert.match(note.textContent, new RegExp(`too long: ${LONG.length} characters, at most ${MESSAGE_CAP}\\.`));
      assert.equal(box(view).getAttribute("aria-invalid"), "true");
      assert.equal(role(view, "composer-btn")!.disabled, true);
      box(view).dispatch("keydown", { key: "Enter" });
      box(view).dispatch("keydown", { key: "Enter", altKey: true });
      assert.equal(note.getAttribute("role"), "alert", "the refusal is read out");
      role(view, "composer-later")!.click();
      role(view, "send-later-form")!.dispatch("submit");
      assert.match(role(view, "send-later-problem")!.textContent, /too long/);
      assert.equal(of(view, "chat/send").length, 0);
      assert.equal(box(view).value, LONG);

      type(view, "short");
      assert.equal(role(view, "composer-length-note"), undefined);
      assert.equal(box(view).getAttribute("aria-invalid"), null);
      assert.equal(role(view, "composer-btn")!.disabled, false);
      box(view).dispatch("keydown", { key: "Enter" });
      assert.equal(of(view, "chat/send")[0]?.text, "short");
    });
  }

  it("saves the beginning once, and measures nothing at every key", () => {
    const view = mount(true);
    show(view);
    let measured = 0;
    Object.defineProperty(box(view), "scrollHeight", { get: () => { measured += 1; return 60; } });
    type(view, LONG);
    type(view, `${LONG}?`);
    type(view, `${LONG}??`);
    assert.deepEqual(of(view, "chat/draft").map(message => message.text === BEGINNING), [true]);
    assert.equal(measured, 0);
    type(view, "");
    type(view, LONG);
    assert.deepEqual(of(view, "chat/draft").map(message => (message.text as string).length), [MESSAGE_CAP, 0, MESSAGE_CAP]);
  });

  it("has the whole text again after another chat, also in a new mount, unless the draft changed elsewhere", () => {
    const memory = createChatMemory();
    const first = mount(true, memory);
    show(first);
    type(first, LONG);
    show(first, "d");
    assert.equal(box(first).value, "");
    show(first, "c", BEGINNING);
    assert.equal(box(first).value, LONG);
    assert.ok(role(first, "composer-length-note"));

    const second = mount(true, memory);
    show(second);
    second.receive({ t: "draft-recovered", chatId: "c", text: BEGINNING, source: "restore" });
    assert.equal(box(second).value, LONG);

    const third = mount(true, memory);
    show(third, "c", "written in another tab");
    assert.equal(box(third).value, "written in another tab");
  });

  it("refuses an edit of a scheduled message and a saved prompt that are too long", () => {
    const view = mount(true);
    show(view);
    view.receive({ t: "queued-prompts", chatId: "c", count: 0, items: [{ id: "q", preview: "later", truncated: false, attachments: 0, state: "scheduled", sendAt: Date.now() + 3_600_000 }] });
    view.root.find(el => el.classList.contains("queue-edit"))!.click();
    role(view, "send-later-text")!.value = LONG;
    role(view, "send-later-form")!.dispatch("submit");
    assert.match(role(view, "send-later-problem")!.textContent, /too long/);
    assert.equal(role(view, "send-later-text")!.value, LONG);
    assert.equal(of(view, "chat/queue-update").length, 0);

    type(view, LONG);
    view.root.find(el => el.dataset.role === "saved-prompts")!.click();
    role(view, "saved-prompt-name")!.value = "log";
    role(view, "saved-prompt-name")!.parent!.dispatch("submit");
    assert.match(role(view, "saved-prompt-state")!.textContent, /too long/);
    assert.equal(of(view, "chat/saved-prompt-set").length, 0);
  });

  it("in VS Code, does not hand a text to the editor tab that the host would refuse", () => {
    const dom = renderer(false, {}, false, false);
    const view: View = { root: dom.root, sent: dom.sent, receive: dom.receive };
    show(view);
    type(view, LONG);
    const item = dom.root.find(el => el.dataset.role === "edit-message");
    assert.ok(item, "the menu offers the editor tab");
    item!.click();
    assert.equal(of(view, "chat/edit-message").length, 0);
    assert.match(textOf(role(view, "composer-paste-note")!), /Shorten the message/);
  });
});
