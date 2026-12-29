// R2-1 (F3, F4): the refreshed mount's local height state decides over the
// host mirror, and a ready session with no advertised options renders no
// shimmering pill. Native output stays byte-identical.

import assert from "node:assert/strict";
import type { InteractionCapabilities } from "../src/webview/capabilities.js";
import { disposeChatMounts, type ChatMountViewHarness } from "./support/chatMountHarness.js";
import { loadSourceModule, minimalContext, textOf, type Element as FakeElement } from "./support/fakeDom.js";
import { mountChat as mountChatView } from "./support/webviewHarness.js";
import type { StatusBarState } from "../src/webview/statusBar.js";

afterEach(disposeChatMounts);

const mountChat = (
  options: { capabilities?: InteractionCapabilities; state?: Record<string, unknown> } = {},
): ChatMountViewHarness =>
  mountChatView(minimalContext(), { capabilities: options.capabilities ?? {}, ...(options.state !== undefined ? { state: options.state } : {}) });

const inputOf = (root: FakeElement): FakeElement & { scrollHeight: number } => {
  const input = root.find((el) => el.dataset.role === "composer-input");
  assert.ok(input, "composer input mounted");
  return input as FakeElement & { scrollHeight: number };
};

const showChat = (view: ChatMountViewHarness["view"], composerHeight?: number): void => {
  view.update({
    t: "view",
    view: "show-chat",
    chatId: "c",
    cwd: "/ws",
    ...(composerHeight === undefined ? {} : { composerHeight }),
  });
};

describe("R2-1 truthful small fixes (F3, F4)", () => {
  describe("composer height (F3)", () => {
    it("a locally saved 120px survives the host's default mirror", () => {
      const { view, root } = mountChat({ capabilities: {}, state: { composerHeight: 120 } });
      showChat(view, 120);
      const input = inputOf(root);
      assert.equal(input.style.height, "120px", "the saved height mounts");
      input.scrollHeight = 400;
      input.dispatch("input");
      assert.equal(input.style.height, "120px", "a saved 120 is not auto-grow");
    });

    it("the host's default does not count as a size somebody chose: the box follows its content", () => {
      const { view, root } = mountChat({ capabilities: {} });
      showChat(view, 120);
      const input = inputOf(root);
      assert.equal(input.style.height, "52px", "auto-grow keeps the two-line floor");
      input.scrollHeight = 400;
      input.dispatch("input");
      assert.equal(input.style.height, "400px", "the field still follows its content");
    });

    it("a height the host kept (VS Code, reopened panel) applies and stays", () => {
      const { view, root } = mountChat({ capabilities: {} });
      showChat(view, 250);
      const input = inputOf(root);
      assert.equal(input.style.height, "250px", "the kept height applies");
      input.scrollHeight = 400;
      input.dispatch("input");
      assert.equal(input.style.height, "250px", "a chosen height is not auto-grow");
    });
  });

  describe("status bar pending pill (F4)", () => {
    function build(state: Partial<StatusBarState>): FakeElement {
      const env = minimalContext();
      const mod = loadSourceModule<{ buildStatusBar: (s: Partial<StatusBarState>, handlers: unknown) => FakeElement }>(
        env,
        "src/webview/statusBar.js",
      );
      return mod.buildStatusBar(
        {
          sessionOptions: null,
          usage: null,
          pendingPicks: {},
          favorites: {},
          ...state,
        },
        { onSelect: () => {}, onToggleFavorite: () => {}, onOpenBackground: () => {}, onOpenOptions: () => {} },
      );
    }

    it("ready + null options renders no pill (the agent advertises none)", () => {
      const bar = build({ sessionReady: true });
      assert.equal(bar.find((el) => el.classList.contains("acp-skeleton")), undefined, "no shimmer");
      assert.equal(bar.find((el) => el.classList.contains("pending-note")), undefined, "no pending note");
      assert.equal(bar.querySelectorAll("[data-role='options-opener']").length, 0, "no opener");
    });

    it("not ready keeps the pending pill", () => {
      const bar = build({ sessionReady: false });
      const note = bar.find((el) => el.classList.contains("pending-note"));
      assert.ok(note, "the provisional chat keeps its pill");
      assert.ok(note!.classList.contains("acp-skeleton"));
      assert.equal(textOf(note!), "Session options — pending");
    });

  });
});
