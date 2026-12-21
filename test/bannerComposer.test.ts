// UI-09 (04-05): banner title precedence (customTitle ?? sessionTitle ??
// agentDisplayName) across tab/banner/switcher, and the 90–400px drag +
// keyboard resizable composer persisted via vscode.setState.

import assert from "node:assert/strict";
import { PANEL_STYLES } from "../src/webview/styles.js";
import { loadHostPanel, startChatted, flushTwice, renameConversation } from "./support/panelHostHarness.js";
import { renderer, Element as FakeElement } from "./support/fakeDom.js";

describe("banner + composer resize (UI-09)", () => {
  describe("title precedence (host trace)", () => {
    it("falls back to the agent display name before any session title", async () => {
      const h = loadHostPanel();
      const chatId = await startChatted(h);
      // §5.2 overview cards use the ordinal rung until a real title exists;
      // the Chat banner keeps the agent-display-name fallback (UI-09).
      const card = h.panel.overview.snapshot().cards.find((c) => c.chatId === chatId)!;
      assert.match(card.title, /^Conversation \d+$/);
      const view = [...h.posts].reverse().find((p) => p.t === "view" && p.view === "show-chat") as Record<string, unknown>;
      assert.equal(view.bannerTitle, "demo-agent");
    });

    it("session_info_update titles the tab, the banner, and the switcher label", async () => {
      const h = loadHostPanel();
      const chatId = await startChatted(h);
      h.toolsFor(chatId).mock.emitSessionUpdate("s1", { sessionUpdate: "session_info_update", title: "Fix auth" });
      await flushTwice();
      assert.equal(h.panel.overview.snapshot().cards.find((c) => c.chatId === chatId)!.title, "Fix auth", "overview card");
      const meta = [...h.posts].reverse().find((p) => p.t === "session-meta") as { bannerTitle: string };
      assert.equal(meta.bannerTitle, "Fix auth", "banner (live post)");
      await h.receive({ command: "webview/ready" });
      const view = [...h.posts].reverse().find((p) => p.t === "view" && p.view === "show-chat") as Record<string, unknown>;
      assert.equal(view.bannerTitle, "Fix auth", "banner (reload tail)");
      await h.panel.overviewActions.find();
      const items = h.quickPicks[h.quickPicks.length - 1] as { label: string; chatId: string }[];
      assert.equal(items.find((i) => i.chatId === chatId)!.label, "Fix auth", "switcher label");
    });

    it("a custom rename title outranks a later session title", async () => {
      const h = loadHostPanel();
      const chatId = await startChatted(h);
      h.toolsFor(chatId).mock.emitSessionUpdate("s1", { sessionUpdate: "session_info_update", title: "Agent title" });
      await flushTwice();
      await renameConversation(h, chatId, "Mine");
      h.toolsFor(chatId).mock.emitSessionUpdate("s1", { sessionUpdate: "session_info_update", title: "Newer agent title" });
      await flushTwice();
      assert.equal(h.panel.overview.snapshot().cards.find((c) => c.chatId === chatId)!.title, "Mine");
      const meta = [...h.posts].reverse().find((p) => p.t === "session-meta") as { bannerTitle: string };
      assert.equal(meta.bannerTitle, "Mine", "custom title wins the banner");
    });
  });

  describe("renderer: banner structure (06.1 D-11 compact header)", () => {
    it("renders the two-line banner: 600-weight ellipsized title, agent · directory · state sub-line", () => {
      const r = renderer();
      r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/very/long/path/to/the/workspace/root", bannerTitle: "Fix the bug", usage: null,
        header: { title: "Fix the bug", agent: "demo-agent", directoryLabel: "root", directory: "/very/long/path/to/the/workspace/root", stateWord: "Working" } });
      // 33-01: line 1's text node is the title span (flex row title + toggles).
      const title = r.root.find((el) => el.dataset.role === "banner-title-text")!;
      assert.equal(title.textContent, "Fix the bug");
      assert.equal(title.title, "Fix the bug");
      assert.ok(title.className.includes("banner-title"));
      const banner = title.parent!.parent!; // 33-01: the title span sits inside [data-role=banner-title]
      assert.equal(banner.className, "banner");
      const sub = banner.children.find((el) => el.dataset.role === "banner-sub")!;
      assert.equal(sub.children.find((el) => el.dataset.role === "banner-agent")!.textContent, "demo-agent");
      const dir = sub.children.find((el) => el.dataset.role === "banner-dir")!;
      assert.equal(dir.textContent, "root", "directory label from the shared projection");
      assert.equal(dir.title, "/very/long/path/to/the/workspace/root");
      assert.equal(dir.getAttribute("aria-label"), "/very/long/path/to/the/workspace/root");
      assert.equal(sub.children.find((el) => el.dataset.role === "banner-state")!.textContent, "Working");
      // Structural CSS: 600-weight title, ellipsized two-line header, ns-resize handle.
      assert.ok(PANEL_STYLES.includes(".banner .banner-title { font-weight: 600;"));
      assert.ok(/\.banner \.banner-title \.banner-title-text\s*\{[^}]*text-overflow:\s*ellipsis/.test(PANEL_STYLES));
      assert.ok(PANEL_STYLES.includes("cursor: ns-resize"));
      assert.ok(/\.banner \.banner-sub \.(agent|dir)/.test(PANEL_STYLES));
      assert.ok(PANEL_STYLES.includes("cursor: ns-resize"));
    });

    it("live session-meta updates the banner title in place", () => {
      const r = renderer();
      r.receive({ t: "session-meta", chatId: "c", bannerTitle: "Renamed by agent", usage: null });
      assert.equal(r.root.find((el) => el.dataset.role === "banner-title-text")!.textContent, "Renamed by agent");
    });
  });

  describe("renderer: composer resize", () => {
    const handleOf = (r: ReturnType<typeof renderer>): FakeElement => r.root.find((el) => el.dataset.role === "composer-resize")!;
    const inputOf = (r: ReturnType<typeof renderer>): FakeElement => r.root.find((el) => el.dataset.role === "composer-input")!;

    describe("saved composer height validation (T-4-11)", () => {
      const cases: { label: string; saved: unknown; expected: number }[] = [
        ...[
          { label: "NaN", saved: NaN },
          { label: "Infinity", saved: Infinity },
          { label: "-Infinity", saved: -Infinity },
          { label: "numeric string", saved: "250" },
          { label: "empty string", saved: "" },
          { label: "null", saved: null },
          { label: "undefined", saved: undefined },
          { label: "boolean", saved: true },
          { label: "object", saved: {} },
          { label: "array", saved: [250] },
        ].map((entry) => ({ ...entry, expected: 120 })),
        ...[
          [-Number.MAX_VALUE, 90], [0, 90], [89, 90], [90, 90], [91, 91],
          [90.5, 90.5], [120, 120], [250, 250], [250.5, 250.5],
          [399, 399], [400, 400], [401, 400], [Number.MAX_VALUE, 400],
        ].map(([saved, expected]) => ({ label: String(saved), saved, expected })),
      ];

      for (const { label, saved, expected } of cases) {
        it(`restores ${label} as ${expected}px and retains safe resize controls`, () => {
          const r = renderer(true, { composerHeight: saved });
          const assertHeight = (height: number): void => {
            const css = inputOf(r).style.height;
            assert.equal(css, `${height}px`);
            const px = Number(css.slice(0, -2));
            assert.ok(Number.isFinite(px) && px >= 90 && px <= 400);
          };
          assertHeight(expected);
          r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws" });
          assertHeight(expected);
          handleOf(r).dispatch("keydown", { key: "ArrowUp" });
          const stepped = Math.min(400, expected + 8);
          assertHeight(stepped);
          assert.equal(r.state.composerHeight, stepped);
          handleOf(r).dispatch("pointerdown", { clientY: 100 });
          handleOf(r).dispatch("pointermove", { clientY: 90 });
          handleOf(r).dispatch("pointerup");
          const dragged = Math.min(400, stepped + 10); // drag up grows (WR-01)
          assertHeight(dragged);
          assert.equal(r.state.composerHeight, dragged);
        });
      }
    });

    it("pointer drag resizes and persists via setState", () => {
      const r = renderer();
      const handle = handleOf(r);
      assert.equal(inputOf(r).style.height, "120px", "default height");
      handle.dispatch("pointerdown", { clientY: 100 });
      handle.dispatch("pointermove", { clientY: 50 }); // -50, up grows
      handle.dispatch("pointerup");
      assert.equal(inputOf(r).style.height, "170px");
      assert.equal(r.state.composerHeight, 170);
    });

    it("captures the pointer on drag start and persists on pointercancel (WR-07)", () => {
      const r = renderer();
      const handle = handleOf(r);
      handle.dispatch("pointerdown", { clientY: 100, pointerId: 7 });
      assert.deepEqual(handle.pointerCaptures, [7], "drag start captures the pointer");
      handle.dispatch("pointermove", { clientY: 60 }); // -40, delivered via capture
      handle.dispatch("pointercancel");
      assert.equal(inputOf(r).style.height, "160px");
      assert.equal(r.state.composerHeight, 160, "a cancelled drag still persists the height");
    });

    it("clamps at both bounds: below 90 → 90, above 400 → 400", () => {
      const r = renderer();
      const handle = handleOf(r);
      handle.dispatch("pointerdown", { clientY: 0 });
      handle.dispatch("pointermove", { clientY: -1000 });
      handle.dispatch("pointerup");
      assert.equal(inputOf(r).style.height, "400px");
      handle.dispatch("pointerdown", { clientY: 0 });
      handle.dispatch("pointermove", { clientY: 5000 });
      handle.dispatch("pointerup");
      assert.equal(inputOf(r).style.height, "90px");
      assert.equal(r.state.composerHeight, 90);
    });

    it("ArrowUp/ArrowDown step ±8px while the handle has focus; other keys ignored", () => {
      const r = renderer();
      const handle = handleOf(r);
      handle.focus();
      handle.dispatch("keydown", { key: "ArrowUp" });
      assert.equal(inputOf(r).style.height, "128px");
      handle.dispatch("keydown", { key: "ArrowDown" });
      handle.dispatch("keydown", { key: "ArrowDown" });
      assert.equal(inputOf(r).style.height, "112px");
      assert.equal(r.state.composerHeight, 112);
      handle.dispatch("keydown", { key: "Enter" });
      assert.equal(inputOf(r).style.height, "112px", "non-arrow keys do nothing");
      // keyboard clamps too
      for (let i = 0; i < 30; i++) handle.dispatch("keydown", { key: "ArrowDown" });
      assert.equal(inputOf(r).style.height, "90px");
    });

    it("repeated identical drags are no-ops (idempotent height and persisted value)", () => {
      const r = renderer();
      const handle = handleOf(r);
      for (const _ of [1, 2]) {
        void _;
        handle.dispatch("pointerdown", { clientY: 0 });
        handle.dispatch("pointermove", { clientY: -1000 }); // identical clamp-bound drag, twice
        handle.dispatch("pointerup");
      }
      assert.equal(inputOf(r).style.height, "400px");
      assert.equal(r.state.composerHeight, 400);
    });

    it("restores the persisted height on load (clamped); no settings writes exist", () => {
      const r = renderer(true, { composerHeight: 250 });
      assert.equal(r.root.find((el) => el.dataset.role === "composer-input")!.style.height, "250px");
      const clamped = renderer(true, { composerHeight: 5000 });
      assert.equal(clamped.root.find((el) => el.dataset.role === "composer-input")!.style.height, "400px", "corrupted state clamps (T-4-11)");
    });
  });
});
