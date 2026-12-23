// The browser option pickers only apply an optimistic pick while the
// connection is live, and a pending pick does not survive a connection loss.

import assert from "node:assert/strict";
import { join } from "node:path";
import { loadWebviewModule, minimalContext, type Element } from "./support/fakeDom.js";

const OPTIONS = {
  source: "configOptions",
  options: [
    {
      id: "mode", name: "Mode", category: "mode", currentValue: "a",
      values: [{ value: "a", label: "Ask" }, { value: "b", label: "Build" }],
    },
  ],
};

type Mounted = {
  update(message: unknown): void;
  setConnectionLive(live: boolean): void;
  dispose(): void;
};

function mount() {
  const env = minimalContext();
  const module = loadWebviewModule(env.context, join(__dirname, "..", "src", "webview", "chatMount.js"));
  const sent: Record<string, unknown>[] = [];
  const view = (module.mountChatView as (input: {
    root: HTMLElement;
    bridge: { post(message: Record<string, unknown>): void; subscribe(listener: (message: unknown) => void): () => void; ready(): void };
    capabilities?: Record<string, unknown>;
  }) => Mounted)({
    root: env.root as unknown as HTMLElement,
    bridge: {
      post: message => { sent.push(JSON.parse(JSON.stringify(message)) as Record<string, unknown>); },
      subscribe: () => () => undefined,
      ready: () => undefined,
    },
    capabilities: {},
  });
  view.update({
    t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "demo-agent",
    sessionOptions: OPTIONS,
  });
  const input = (): Element => {
    const found = env.root.find(el => el.classList.contains("model-picker-input"));
    assert.ok(found, "status bar picker input");
    return found!;
  };
  const choose = (label: string): void => {
    const option = env.root.find(el =>
      el.classList.contains("model-picker-option")
      && el.find(child => child.classList.contains("model-picker-option-label"))?.textContent === label);
    assert.ok(option, `option ${label}`);
    option!.click();
  };
  const pickCommands = (): Record<string, unknown>[] => sent.filter(message => message.command === "chat/option-select");
  return { env, view, input, choose, sent, pickCommands };
}

describe("web app option picks and connection state", () => {
  it("does not emit or show a pending pick while the connection is not live", () => {
    const h = mount();
    h.env.root.dataset.connection = "reconnecting";
    h.choose("Build");
    assert.deepEqual(h.pickCommands(), []);
    assert.equal(h.input().value, "Ask");
    assert.equal(h.env.root.find(el => el.textContent === "applying…"), undefined);
  });

  it("clears a pending pick when the connection stops being live", () => {
    const h = mount();
    h.env.root.dataset.connection = "live";
    h.choose("Build");
    assert.equal(h.pickCommands().length, 1);
    assert.equal(h.input().value, "Build", "optimistic pick shown while pending");
    h.view.setConnectionLive(false);
    assert.equal(h.input().value, "Ask", "pending pick is gone");
  });
});
