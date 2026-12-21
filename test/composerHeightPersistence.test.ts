// G-04-4 (04-06): composer height persistence across WebviewView disposal +
// re-resolve within one extension-host lifetime. The host owns the height
// mirror (drafts/customTitles precedent); the replay tail carries it.

import assert from "node:assert/strict";
import { validatePanelIntent, type PanelHostState } from "../src/wire/intentValidator.js";
import { loadHostPanel, startChat, startChatted, activateChat, type HostHarness } from "./support/panelHostHarness.js";
import { renderer } from "./support/fakeDom.js";

const lastChatView = (h: HostHarness): Record<string, unknown> =>
  [...h.posts].reverse().find((p) => p.t === "view" && p.view === "show-chat") as Record<string, unknown>;

const baseState = (): PanelHostState => ({
  view: "show-chat",
  chatId: "c1",
  live: true,
  crashed: false,
  openChatIds: ["c1"],
  pendingCloseChatId: undefined,
  pendingForm: undefined,
  pendingRemoveAgent: undefined,
  authFlow: undefined,
  pendingInteractions: [],
  toolItems: [],
  sessionOptions: null,
  loadInProgressChatId: undefined,
});

describe("composer height persistence (G-04-4, UI-09)", () => {
  describe("host trace: intent → replay tail", () => {
    it("a ui/composer-height intent rides every later show-chat view post", async () => {
      const h = loadHostPanel();
      await startChatted(h);
      await h.receive({ command: "ui/composer-height", px: 250 });
      await h.receive({ command: "webview/ready" });
      assert.equal(lastChatView(h).composerHeight, 250);
    });

    it("belt 2: re-resolve adopts context.state.composerHeight when no intent ever arrived", async () => {
      const h = loadHostPanel();
      await startChatted(h);
      h.disposeView();
      h.reResolve({ composerHeight: 310 });
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(lastChatView(h).composerHeight, 310);
    });

    it("belt 2 clamps out-of-range state and ignores non-finite state", async () => {
      const h = loadHostPanel();
      await startChatted(h);
      h.disposeView();
      h.reResolve({ composerHeight: 5000 });
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(lastChatView(h).composerHeight, 400);
      h.disposeView();
      h.reResolve({ composerHeight: "nope" });
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(lastChatView(h).composerHeight, 400, "stale junk state never overrides the scalar");
    });

    it("an intent-set height is never overridden by later context.state (host scalar wins)", async () => {
      const h = loadHostPanel();
      await startChatted(h);
      await h.receive({ command: "ui/composer-height", px: 120 });
      h.disposeView();
      h.reResolve({ composerHeight: 310 });
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(lastChatView(h).composerHeight, 120, "explicit user 120 beats stale state");
    });
  });

  describe("validation: ui/composer-height (T-4-12)", () => {
    it("clamps finite numbers into [90,400]", () => {
      for (const [px, expected] of [[5, 90], [900, 400], [250, 250]] as const) {
        const v = validatePanelIntent({ command: "ui/composer-height", px }, baseState());
        if (!v.accepted) throw new Error(`px=${String(px)} should be accepted`);
        assert.equal(v.intent.command, "ui/composer-height");
        assert.equal(v.intent.px, expected);
      }
    });

    it("rejects non-number and non-finite px without state change", () => {
      for (const px of ["250", NaN, Infinity, -Infinity, null, undefined, {}, [250]]) {
        const v = validatePanelIntent({ command: "ui/composer-height", px }, baseState());
        assert.equal(v.accepted, false, `px=${String(px)} must be rejected`);
      }
    });

    it("rejects the intent outside the chat view", () => {
      const v = validatePanelIntent(
        { command: "ui/composer-height", px: 250 },
        { ...baseState(), view: "welcome" },
      );
      assert.equal(v.accepted, false);
    });

    it("a rejected intent never mutates the mirrored height (host trace)", async () => {
      const h = loadHostPanel();
      await startChatted(h);
      await h.receive({ command: "ui/composer-height", px: 250 });
      await h.receive({ command: "ui/composer-height", px: NaN });
      await h.receive({ command: "webview/ready" });
      assert.equal(lastChatView(h).composerHeight, 250);
      assert.ok(h.log.some((l) => l.includes("rejected webview intent")), "rejection is logged");
    });
  });

  describe("renderer: host-posted height", () => {
    it("a show-chat view with composerHeight applies it to the textarea", () => {
      const r = renderer(false);
      r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", composerHeight: 250 });
      const input = r.root.find((el) => el.dataset.role === "composer-input")!;
      assert.equal(input.style.height, "250px");
    });

    it("a view without composerHeight falls back to saved state then 120", () => {
      const r = renderer(false, { composerHeight: 180 });
      r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws" });
      assert.equal(r.root.find((el) => el.dataset.role === "composer-input")!.style.height, "180px");
      const fresh = renderer(false);
      fresh.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws" });
      assert.equal(fresh.root.find((el) => el.dataset.role === "composer-input")!.style.height, "120px");
    });

    it("a later host height overrides the in-memory value (host is authoritative)", () => {
      const r = renderer(false);
      r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", composerHeight: 250 });
      r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", composerHeight: 310 });
      assert.equal(r.root.find((el) => el.dataset.role === "composer-input")!.style.height, "310px");
    });

    it("persisting posts the ui/composer-height intent with the clamped px", () => {
      const r = renderer(false);
      r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws" });
      const handle = r.root.find((el) => el.dataset.role === "composer-resize")!;
      handle.dispatch("keydown", { key: "ArrowUp" }); // 120 -> 128
      handle.dispatch("pointerdown", { clientY: 100 });
      handle.dispatch("pointermove", { clientY: 80 }); // up 20px → grows to 148
      handle.dispatch("pointerup", {});
      const posted = r.sent.filter((m) => m.command === "ui/composer-height");
      assert.ok(posted.length >= 2, "keydown and pointerup both persist");
      assert.deepEqual([...new Set(posted.map((m) => m.px))], [128, 148]);
    });

    it("never emits ui/composer-height on shell rebuild or session switch — only explicit user resize persists", () => {
      const r = renderer(false);
      r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", composerHeight: 250 });
      // A temporarily short pane rebuilds the shell (view churn, meta refresh,
      // switch away and back) — none of these may rewrite the preference.
      r.receive({ t: "view", view: "welcome", catalog: [] });
      r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", composerHeight: 250 });
      r.receive({ t: "session-meta", chatId: "c", bannerTitle: "t",
        usage: { used: 42000, size: 200000 } } as never);
      r.receive({ t: "view", view: "show-chat", chatId: "d", cwd: "/ws", draft: "x" } as never);
      assert.deepEqual(r.sent.filter((m) => m.command === "ui/composer-height"), [],
        "layout-driven rebuilds never persist a height");
      // Explicit user resize still persists (the only writer).
      const handle = r.root.find((el) => el.dataset.role === "composer-resize")!;
      handle.dispatch("keydown", { key: "ArrowUp" });
      assert.ok(r.sent.some((m) => m.command === "ui/composer-height"));
    });
  });

  describe("end-to-end persistence trace (G-04-4)", () => {
    it("the height survives chat-tab switches AND view disposal + re-resolve", async () => {
      const h = loadHostPanel();
      const first = await startChatted(h);
      await h.receive({ command: "ui/composer-height", px: 250 });
      // Chat-tab switch: the height is chat-agnostic view state.
      const second = await startChat(h);
      const switched = lastChatView(h);
      assert.equal(switched.chatId, second);
      assert.equal(switched.composerHeight, 250);
      await activateChat(h, first);
      assert.equal(lastChatView(h).composerHeight, 250);
      // Disposal + re-resolve within the same host lifetime.
      h.disposeView();
      h.reResolve();
      await new Promise((r) => setTimeout(r, 0));
      const replay = lastChatView(h);
      assert.equal(replay.chatId, first);
      assert.equal(replay.composerHeight, 250);
      // The replayed tail renders a 250px composer in a fresh renderer.
      const r = renderer(false);
      r.receive(replay);
      assert.equal(r.root.find((el) => el.dataset.role === "composer-input")!.style.height, "250px");
    });
  });
});
