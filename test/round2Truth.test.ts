// R2-1 (F3, F4): the refreshed mount's local height state decides over the
// host mirror, and a ready session with no advertised options renders no
// shimmering pill. Native output stays byte-identical.

import assert from "node:assert/strict";
import { join } from "node:path";
import { Element as FakeElement, loadWebviewModule, minimalContext, textOf } from "./support/fakeDom.js";
import { buildStatusBar, type StatusBarState } from "../src/webview/statusBar.js";

const CHAT_MOUNT = join(__dirname, "..", "src", "webview", "chatMount.js");

type Mounted = {
  view: { update(message: unknown): void };
  root: FakeElement;
  state: () => Record<string, unknown>;
};

function mountChat(options: { capabilities?: Record<string, unknown>; state?: Record<string, unknown> } = {}): Mounted {
  const env = minimalContext();
  const module = loadWebviewModule(env.context, CHAT_MOUNT);
  let state: Record<string, unknown> = { ...(options.state ?? {}) };
  const view = (module.mountChatView as (o: unknown) => { update(message: unknown): void })({
    root: env.root,
    bridge: {
      post: () => undefined,
      subscribe: () => () => undefined,
      ready: () => undefined,
      getState: () => ({ ...state }),
      setState: (next: unknown) => { state = { ...(next as Record<string, unknown>) }; },
    },
    capabilities: options.capabilities ?? {},
  });
  return { view, root: env.root, state: () => state };
}

const inputOf = (root: FakeElement): FakeElement & { scrollHeight: number } => {
  const input = root.find((el) => el.dataset.role === "composer-input");
  assert.ok(input, "composer input mounted");
  return input as FakeElement & { scrollHeight: number };
};

const showChat = (view: Mounted["view"], composerHeight?: number): void => {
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
    it("refreshed: a locally saved 120px survives the host's default mirror", () => {
      const { view, root } = mountChat({ capabilities: { presentation: "refreshed" }, state: { composerHeight: 120 } });
      showChat(view, 120);
      const input = inputOf(root);
      assert.equal(input.style.height, "120px", "the saved height mounts");
      input.scrollHeight = 400;
      input.dispatch("input");
      assert.equal(input.style.height, "120px", "a saved 120 is not auto-grow");
    });

    it("refreshed: the local saved state decides — an unsaved host mirror never flips auto-grow", () => {
      const { view, root } = mountChat({ capabilities: { presentation: "refreshed" } });
      showChat(view, 250);
      const input = inputOf(root);
      assert.equal(input.style.height, "52px", "auto-grow keeps the two-line floor");
      input.scrollHeight = 400;
      input.dispatch("input");
      assert.equal(input.style.height, "400px", "the field still follows its content");
    });

    it("native: the host mirror still owns the height (120 and 250 both apply)", () => {
      const saved = mountChat({});
      showChat(saved.view, 120);
      assert.equal(inputOf(saved.root).style.height, "120px", "the shipped default applies");
      const resized = mountChat({});
      showChat(resized.view, 250);
      assert.equal(inputOf(resized.root).style.height, "250px", "a host resize applies");
      const input = inputOf(resized.root);
      input.scrollHeight = 400;
      input.dispatch("input");
      assert.equal(input.style.height, "250px", "the native mount never auto-grows");
    });
  });

  describe("status bar pending pill (F4)", () => {
    const g = globalThis as { document?: unknown };
    function build(state: Partial<StatusBarState>): FakeElement {
      const saved = g.document;
      g.document = { createElement: (tag: string) => new FakeElement(tag) };
      try {
        return buildStatusBar(
          {
            sessionOptions: null,
            usage: null,
            pendingPicks: {},
            favorites: {},
            ...state,
          },
          { onSelect: () => {}, onToggleFavorite: () => {}, onOpenBackground: () => {}, onOpenOptions: () => {} },
        ) as unknown as FakeElement;
      } finally {
        g.document = saved;
      }
    }

    it("refreshed + ready + null options renders no pill (the agent advertises none)", () => {
      const bar = build({ presentation: "refreshed", sessionReady: true });
      assert.equal(bar.find((el) => el.classList.contains("acp-skeleton")), undefined, "no shimmer");
      assert.equal(bar.find((el) => el.classList.contains("pending-note")), undefined, "no pending note");
      assert.equal(bar.querySelectorAll("[data-role='options-opener']").length, 0, "no opener");
    });

    it("refreshed + not ready keeps the pending pill", () => {
      const bar = build({ presentation: "refreshed", sessionReady: false });
      const note = bar.find((el) => el.classList.contains("pending-note"));
      assert.ok(note, "the provisional chat keeps its pill");
      assert.ok(note!.classList.contains("acp-skeleton"));
      assert.equal(textOf(note!), "Session options — pending");
    });

    it("native + ready still renders the shipped pending note text", () => {
      const bar = build({ sessionReady: true });
      const note = bar.find((el) => el.classList.contains("pending-note"));
      assert.ok(note, "the native note is unchanged");
      assert.equal(note!.classList.contains("acp-skeleton"), false);
      assert.equal(textOf(note!), "Session options — pending");
    });
  });
});
