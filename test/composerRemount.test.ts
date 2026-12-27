// A same-chat `view` rebuilds the composer. Its draft was read before the user's
// latest keystrokes could reach the host, so the rebuild must not drop them.

import assert from "node:assert/strict";
import { join } from "node:path";
import { Element, loadWebviewModule, minimalContext } from "./support/fakeDom.js";

type Composer = Element & { selectionStart?: number; selectionEnd?: number };

function mountChat(sharedQueue = false) {
  const env = minimalContext();
  const module = loadWebviewModule(env.context, join(__dirname, "..", "src", "webview", "chatMount.js"));
  const mount = module.mountChatView as (options: unknown) => { update(message: unknown): void };
  const sent: Record<string, unknown>[] = [];
  const view = mount({
    root: env.root,
    bridge: {
      post: (message: unknown) => sent.push(JSON.parse(JSON.stringify(message)) as Record<string, unknown>),
      subscribe: () => () => undefined,
      ready: () => undefined,
    },
    capabilities: { sharedQueue },
  });
  const show = (chatId: string, draft: string | null = null): void =>
    view.update({ t: "view", view: "show-chat", chatId, cwd: "/ws", draft });
  const input = (): Composer => env.root.querySelector("[data-role='composer-input']") as Composer;
  const type = (text: string): void => {
    input().focus();
    input().value = text;
    input().dispatch("input");
  };
  return { sent, show, input, type, update: view.update, document: env.document };
}

describe("composer across a same-chat view rebuild", () => {
  it("keeps the typed text, focus and selection and resends the draft the view missed", () => {
    const chat = mountChat();
    chat.show("c");
    chat.type("half a sentence");
    chat.input().selectionStart = 4;
    chat.input().selectionEnd = 6;
    const before = chat.input();
    chat.sent.length = 0;

    chat.show("c");
    assert.notEqual(chat.input(), before, "the composer was rebuilt");
    assert.equal(chat.input().value, "half a sentence");
    assert.equal(chat.document.activeElement, chat.input());
    assert.deepEqual((chat.input() as unknown as { selection: number[] }).selection, [4, 6]);
    assert.deepEqual(chat.sent.filter((m) => m.command === "chat/draft"),
      [{ command: "chat/draft", chatId: "c", text: "half a sentence" }]);

    chat.show("c");
    assert.equal(chat.input().value, "half a sentence", "a second rebuild keeps it too");
  });

  it("takes the host's draft over text it only mirrored", () => {
    const chat = mountChat();
    chat.show("c", "from the host");
    chat.show("c", "newer from the host");
    assert.equal(chat.input().value, "newer from the host");
  });

  it("never carries text into another chat", () => {
    const chat = mountChat();
    chat.show("c");
    chat.type("for c only");
    chat.show("d");
    assert.equal(chat.input().value, "");
  });

  it("does not carry a sent message whose answer is still outstanding", () => {
    const chat = mountChat(true);
    chat.show("c");
    chat.type("sent once");
    chat.input().dispatch("keydown", { key: "Enter" });
    assert.equal(chat.sent.filter((m) => m.command === "chat/send").length, 1);
    chat.show("c");
    assert.equal(chat.input().value, "");
  });

  it("a send is still pending when the user returns before the answer, so it goes out once", () => {
    const chat = mountChat(true);
    const sends = () => chat.sent.filter(m => m.command === "chat/send").length;
    const enter = () => chat.input().dispatch("keydown", { key: "Enter" });
    chat.show("c");
    chat.type("once");
    enter();
    chat.show("d");
    chat.show("c", "once");
    enter();
    assert.equal(sends(), 1);
    assert.equal(chat.input().readOnly, true);
    chat.update({ t: "submission-state", chatId: "c", state: "accepted" });
    assert.equal(chat.input().value, "");
    assert.equal(chat.input().readOnly, false);
  });
});
