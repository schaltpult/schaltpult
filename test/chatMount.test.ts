import * as assert from "node:assert/strict";
import * as path from "node:path";
import { Element, loadWebviewModule, minimalContext } from "./support/fakeDom";

describe("chat mount", () => {

  it("isolates mount updates and ignores messages after disposal", () => {
    const { context } = minimalContext();
    const file = path.resolve(__dirname, "../src/webview/chatMount.js");
    const { mountChatView } = loadWebviewModule(context, file) as {
      mountChatView: (options: { root: Element; bridge: { post(message: unknown): void; subscribe(listener: (message: unknown) => void): () => void; ready(): void } }) => { update(message: unknown): void; dispose(): void };
    };
    const roots = [new Element("div"), new Element("div")];
    const listeners: Array<(message: unknown) => void> = [];
    let unsubscribed = 0;
    const mounts = roots.map(root => mountChatView({ root, bridge: {
      post: () => undefined,
      subscribe: listener => { listeners.push(listener); return () => { unsubscribed++; }; },
      ready: () => undefined,
    } }));
    listeners[0]({ t: "view", view: "welcome", catalog: [] });
    // Each mount owns a message bar (the last child of its root) next to the view.
    assert.equal(roots[0].children.length, 2);
    assert.equal(roots[0].children[1]!.dataset.role, "message-bar", "the bar is the last child");
    assert.equal(roots[1].children.length, 1);
    mounts[0].dispose();
    mounts[0].dispose();
    listeners[0]({ t: "view", view: "welcome", catalog: [] });
    assert.equal(roots[0].children.length, 0);
    assert.equal(unsubscribed, 1);
    mounts[1].dispose();
  });
});
