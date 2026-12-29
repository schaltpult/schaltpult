// The browser option pickers only apply an optimistic pick while the
// connection is live, and a pending pick does not survive a connection loss.

import assert from "node:assert/strict";
import { disposeChatMounts, mountChatViewHarness } from "./support/chatMountHarness.js";
import { type Element } from "./support/fakeDom.js";

const OPTIONS = {
  source: "configOptions",
  options: [
    {
      id: "mode", name: "Mode", category: "mode", currentValue: "a",
      values: [{ value: "a", label: "Ask" }, { value: "b", label: "Build" }],
    },
  ],
};

function mount() {
  const harness = mountChatViewHarness({
    capabilities: {},
    prime: {
      t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "demo-agent",
      sessionOptions: OPTIONS,
    },
  });
  const { env, sent, view } = harness;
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

afterEach(disposeChatMounts);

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
