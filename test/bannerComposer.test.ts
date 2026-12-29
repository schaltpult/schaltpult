// UI-09 (04-05): banner title precedence (customTitle ?? sessionTitle ??
// agentDisplayName) across tab/banner/switcher, and the 90–400px drag +
// keyboard resizable composer persisted via vscode.setState.

import assert from "node:assert/strict";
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
    it("live session-meta updates the banner title in place", () => {
      const r = renderer();
      r.receive({ t: "session-meta", chatId: "c", bannerTitle: "Renamed by agent", usage: null });
      assert.equal(r.root.find((el) => el.dataset.role === "banner-title-text")!.textContent, "Renamed by agent");
    });

    it("live session-meta renames the composer placeholder without re-seeding", () => {
      const r = renderer();
      const commands = [{ name: "help", description: "Help" }];
      r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "Old", availableCommands: commands });
      const input = (): FakeElement => r.root.find((el) => el.dataset.role === "composer-input")!;
      assert.equal(input().placeholder, "Old — / for commands");
      r.receive({ t: "session-meta", chatId: "c", bannerTitle: "New", usage: null, availableCommands: commands });
      assert.equal(input().placeholder, "New — / for commands");
    });
  });

  describe("renderer: composer resize", () => {
    const handleOf = (r: ReturnType<typeof renderer>): FakeElement => r.root.find((el) => el.dataset.role === "composer-resize")!;
    const inputOf = (r: ReturnType<typeof renderer>): FakeElement => r.root.find((el) => el.dataset.role === "composer-input")!;

    describe("saved composer height validation (T-4-11)", () => {
      const cases: { label: string; saved: number; expected: number }[] = [
        ...[
          [89, 90], [250, 250], [401, 400],
        ].map(([saved, expected]) => ({ label: String(saved), saved: saved!, expected: expected! })),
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

    it("ignores a saved NaN: the box follows its content and still resizes safely", () => {
      const r = renderer(true, { composerHeight: NaN });
      assert.equal(inputOf(r).style.height, "52px", "the two-line floor of a box nobody resized");
      handleOf(r).dispatch("keydown", { key: "ArrowUp" });
      assert.equal(inputOf(r).style.height, "90px", "the first step lands inside the manual range");
      assert.equal(r.state.composerHeight, 90);
    });

    it("captures the pointer on drag start and persists on pointercancel (WR-07)", () => {
      const r = renderer();
      const handle = handleOf(r);
      handle.dispatch("pointerdown", { clientY: 100, pointerId: 7 });
      assert.deepEqual(handle.pointerCaptures, [7], "drag start captures the pointer");
      handle.dispatch("pointermove", { clientY: 0 }); // up 100px, delivered via capture
      handle.dispatch("pointercancel");
      assert.equal(inputOf(r).style.height, "152px");
      assert.equal(r.state.composerHeight, 152, "a cancelled drag still persists the height");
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
      const r = renderer(true, { composerHeight: 120 });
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
  });
});
