// UI-11 draft retention (04-04): host-owned per-chat draft TEXT surviving
// switches, rejected sends, and (with the anchor work in Task 3) reloads.
// Host traces drive the compiled panel + real aggregates; renderer cases drive
// the compiled webview bundle through the shared fake DOM.

import assert from "node:assert/strict";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { validatePanelIntent, type PanelHostState } from "../src/wire/intentValidator.js";
import { loadHostPanel, startChatted, activateChat, type HostHarness } from "./support/panelHostHarness.js";
import { renderer, type Element } from "./support/fakeDom.js";

const MULTI = "hello wörld ✓ 𝄞🎉 — unsent";

async function disposeAll(h: HostHarness): Promise<void> {
  await Promise.all(h.registry.all().map((e) => e.chat.dispose()));
}

async function twoChats(h: HostHarness): Promise<[string, string]> {
  const a = await startChatted(h);
  const b = await startChatted(h);
  return [a, b];
}

const switchFocus = (h: HostHarness, chatId: string) => activateChat(h, chatId);

/** Last show-chat view posted for the chat — where the draft rides the wire. */
const lastViewFor = (h: HostHarness, chatId: string): { draft?: string | null } => {
  const view = h.posts.filter((p) => p.t === "view" && p.view === "show-chat" && p.chatId === chatId).at(-1);
  assert.ok(view, `no show-chat view for ${chatId}`);
  return view as { draft?: string | null };
};

describe("draft retention (UI-11)", () => {
  describe("host trace (compiled panel + real aggregates)", () => {
    it("switching away and back round-trips the draft text code-point-exact", async () => {
      const h = loadHostPanel();
      try {
        const [a, b] = await twoChats(h); // b focused
        await h.receive({ command: "chat/draft", chatId: b, text: MULTI });
        await switchFocus(h, a);
        await switchFocus(h, b);
        assert.equal(lastViewFor(h, b).draft, MULTI, "byte-identical draft on the switch-back view");
        assert.equal(lastViewFor(h, a).draft ?? null, null, "the other chat never sees b's draft");
      } finally { await disposeAll(h); }
    });

    it("an accepted send clears the draft; a later round-trip posts none", async () => {
      const h = loadHostPanel();
      try {
        const [a, b] = await twoChats(h);
        await h.receive({ command: "chat/draft", chatId: b, text: "send me" });
        await h.receive({ command: "chat/send", chatId: b, text: "send me" });
        await switchFocus(h, a);
        await switchFocus(h, b);
        assert.equal(lastViewFor(h, b).draft ?? null, null, "accepted send consumed the draft");
      } finally { await disposeAll(h); }
    });

    it("a rejected send keeps the draft (prompt-error restores it)", async () => {
      const h = loadHostPanel(() => ({
        prompt: async () => { throw new RequestError(-32602, "agent exploded"); },
      }));
      try {
        const [a, b] = await twoChats(h);
        await h.receive({ command: "chat/draft", chatId: b, text: "will fail" });
        await h.receive({ command: "chat/send", chatId: b, text: "will fail" });
        const err = h.posts.filter((p) => p.t === "prompt-error" && p.chatId === b).at(-1) as { draft?: string } | undefined;
        assert.ok(err, "prompt-error posted");
        assert.equal(err!.draft, "will fail", "the dropped text rides the error back");
        await switchFocus(h, a);
        await switchFocus(h, b);
        assert.equal(lastViewFor(h, b).draft, "will fail", "rejected send keeps the draft");
      } finally { await disposeAll(h); }
    });

    it("rapid A→B→A interleaving ends with the finally focused chat's draft", async () => {
      const h = loadHostPanel();
      try {
        const [a, b] = await twoChats(h);
        await switchFocus(h, a);
        await h.receive({ command: "chat/draft", chatId: a, text: "alpha" });
        await switchFocus(h, b);
        await h.receive({ command: "chat/draft", chatId: b, text: "beta" });
        await switchFocus(h, a);
        await switchFocus(h, b);
        await switchFocus(h, a);
        assert.equal(lastViewFor(h, a).draft, "alpha");
        await switchFocus(h, b);
        assert.equal(lastViewFor(h, b).draft, "beta");
      } finally { await disposeAll(h); }
    });
  });

  describe("renderer (compiled webview bundle)", () => {
    const composer = (dom: ReturnType<typeof renderer>): Element => dom.root.querySelector("[data-role='composer-input']")!;
    const sendBtn = (dom: ReturnType<typeof renderer>): Element => dom.root.querySelector("[data-role='composer-btn']")!;
    const view = (dom: ReturnType<typeof renderer>, chatId: string, draft?: string | null): void =>
      dom.receive({ t: "view", view: "show-chat", chatId, cwd: "/w", ...(draft === undefined ? {} : { draft }) });

    it("a view carrying a draft restores it into the composer verbatim", () => {
      const dom = renderer(false);
      view(dom, "c1", MULTI);
      assert.equal(composer(dom).value, MULTI, "code-point-exact restore");
      assert.notEqual(composer(dom).value, "hello world ✓", "no normalization happened");
    });

    it("each input event emits the full current text", () => {
      const dom = renderer(false);
      view(dom, "c1");
      const input = composer(dom);
      input.value = "abc";
      input.dispatch("input");
      assert.deepEqual({ ...dom.sent.at(-1)! }, { command: "chat/draft", chatId: "c1", text: "abc" });
      input.value = "abcdef";
      input.dispatch("input");
      assert.deepEqual({ ...dom.sent.at(-1)! }, { command: "chat/draft", chatId: "c1", text: "abcdef" });
    });

    it("the renderer truncates at the host's 100k cap (T-4-08)", () => {
      const dom = renderer(false);
      view(dom, "c1");
      const input = composer(dom);
      input.value = "x".repeat(100_005);
      input.dispatch("input");
      const sent = dom.sent.at(-1) as { command: string; text: string };
      assert.equal(sent.text.length, 100_000, "emitted draft is capped");
      assert.equal(input.value.length, 100_000, "the composer itself is truncated");
    });

    it("an accepted send clears the composer and emits the empty draft", () => {
      const dom = renderer(false);
      view(dom, "c1");
      const input = composer(dom);
      input.value = "go";
      sendBtn(dom).dispatch("click");
      assert.equal(input.value, "", "composer cleared on send");
      const commands = dom.sent.map((m) => m.command);
      assert.ok(commands.includes("chat/send"), "send emitted");
      const drafts = dom.sent.filter((m) => m.command === "chat/draft") as { text: string }[];
      assert.equal(drafts.at(-1)!.text, "", "empty draft emitted after the send accepts");
    });

    it("a prompt-error restores the dropped text into the empty composer", () => {
      const dom = renderer(false);
      view(dom, "c1");
      dom.receive({ t: "prompt-error", chatId: "c1", reason: "boom", draft: "dropped text" });
      assert.equal(composer(dom).value, "dropped text");
    });

    it("rapid A→B→A view switches end with the finally focused chat's composer text", () => {
      const dom = renderer(false);
      view(dom, "c1", "alpha");
      view(dom, "c2", "beta");
      view(dom, "c1", "alpha");
      view(dom, "c2", "beta");
      view(dom, "c1", "alpha");
      assert.equal(composer(dom).value, "alpha", "final composer text matches the finally focused chat");
    });
  });

  describe("scroll anchors + first-unseen restore (UI-11, 04-04 Task 3)", () => {
    const ROW = 20; // fakeDom default row height

    describe("validatePanelIntent chat/anchor", () => {
      const state = (): PanelHostState =>
        ({ view: "welcome", chatId: "", live: false, crashed: false, openChatIds: ["a", "b"] }) as unknown as PanelHostState;

      it("accepts membership + string-or-omitted anchorItemId + boolean pinned from any view", () => {
        assert.ok(validatePanelIntent({ command: "chat/anchor", chatId: "a", pinned: false }, state()).accepted);
        assert.ok(validatePanelIntent({ command: "chat/anchor", chatId: "a", anchorItemId: "r1", pinned: true }, state()).accepted);
      });

      it("rejects unknown chats, non-string ids, and missing/non-boolean pinned", () => {
        for (const raw of [
          { command: "chat/anchor", pinned: false },
          { command: "chat/anchor", chatId: 7, pinned: false },
          { command: "chat/anchor", chatId: "zz", pinned: false },
          { command: "chat/anchor", chatId: "a", anchorItemId: 9, pinned: false },
          { command: "chat/anchor", chatId: "a" },
          { command: "chat/anchor", chatId: "a", pinned: "yes" },
        ]) {
          const v = validatePanelIntent(raw, state());
          assert.ok(!v.accepted, JSON.stringify(raw));
        }
      });
    });

    describe("renderer restore order (compiled webview bundle)", () => {
      const items = Array.from({ length: 6 }, (_, i) => ({ type: "notice", id: `r${i}`, text: `row ${i}` }));
      const view = (dom: ReturnType<typeof renderer>, extra: Record<string, unknown> = {}): void =>
        dom.receive({ t: "view", view: "show-chat", chatId: "c1", cwd: "/w", ...extra });
      const snap = (dom: ReturnType<typeof renderer>, firstUnseen?: string): void =>
        dom.receive({ t: "snapshot", chatId: "c1", rev: 1, items, ...(firstUnseen === undefined ? {} : { firstUnseenItemId: firstUnseen }) });
      const scrollTop = (dom: ReturnType<typeof renderer>): number => dom.root.querySelector("[data-role='timeline']")!.scrollTop;

      it("firstUnseen wins over anchor and pinned (order case 1)", () => {
        const dom = renderer(false);
        view(dom, { anchorItemId: "r2", pinned: true });
        snap(dom, "r3");
        assert.equal(scrollTop(dom), 3 * ROW, "scroll goes to the first unseen item");
      });

      it("no unread: the prior anchor restores (case 2)", () => {
        const dom = renderer(false);
        view(dom, { anchorItemId: "r2", pinned: false });
        snap(dom);
        assert.equal(scrollTop(dom), 2 * ROW, "anchored row at the viewport top");
      });

      it("restores the content offset regardless of the timeline's current scroll", () => {
        const dom = renderer(false);
        view(dom, { anchorItemId: "r2", pinned: false });
        // The container is already scrolled when the snapshot arrives; rowTop
        // must cancel that scroll instead of leaking it into the assignment.
        dom.root.querySelector("[data-role='timeline']")!.scrollTop = 5 * ROW + 7;
        snap(dom);
        assert.equal(scrollTop(dom), 2 * ROW, "same content offset, not scroll-shifted");
      });

      it("never-unfocused chat with pinned=true returns to the bottom (case 3)", () => {
        const dom = renderer(false);
        view(dom, { pinned: true });
        snap(dom);
        assert.equal(scrollTop(dom), 6 * ROW, "pinned chats land at the bottom");
      });

      it("no extras at all: bottom (case 4)", () => {
        const dom = renderer(false);
        view(dom);
        snap(dom);
        assert.equal(scrollTop(dom), 6 * ROW);
      });

      it("unknown ids degrade to the next stop, then bottom (T-4-09)", () => {
        const dom = renderer(false);
        view(dom, { anchorItemId: "nope" });
        snap(dom, "also-nope");
        assert.equal(scrollTop(dom), 6 * ROW, "no pixel state corrupted — plain bottom");
      });
    });

    describe("renderer anchor reporting on switch-away", () => {
      const items = Array.from({ length: 6 }, (_, i) => ({ type: "notice", id: `r${i}`, text: `row ${i}` }));
      const anchorSent = (dom: ReturnType<typeof renderer>) =>
        dom.sent.filter((m) => m.command === "chat/anchor").at(-1) as { chatId?: string; anchorItemId?: string; pinned?: boolean };

      it("switching away emits chat/anchor with the top visible row and pinned flag", () => {
        const dom = renderer(false);
        dom.receive({ t: "view", view: "show-chat", chatId: "c1", cwd: "/w" });
        dom.receive({ t: "snapshot", chatId: "c1", rev: 1, items });
        const tl = dom.root.querySelector("[data-role='timeline']")!;
        tl.clientHeight = 50;
        tl.scrollTop = 0; // distance 70 → not pinned; first visible row r0
        dom.receive({ t: "view", view: "show-chat", chatId: "c2", cwd: "/w" });
        assert.deepEqual({ ...anchorSent(dom), command: "chat/anchor" }, { command: "chat/anchor", chatId: "c1", anchorItemId: "r0", pinned: false });

        dom.receive({ t: "snapshot", chatId: "c2", rev: 1, items });
        const tl2 = dom.root.querySelector("[data-role='timeline']")!; // chatShell rebuilt the DOM
        tl2.clientHeight = 50;
        tl2.scrollTop = 70; // distance 0 → pinned; top visible row r3
        dom.receive({ t: "view", view: "show-chat", chatId: "c1", cwd: "/w" });
        assert.deepEqual({ ...anchorSent(dom), command: "chat/anchor" }, { command: "chat/anchor", chatId: "c2", anchorItemId: "r3", pinned: true });
      });

      it("a same-chat view re-render reports nothing (focus-toggle idempotence)", () => {
        const dom = renderer(false);
        dom.receive({ t: "view", view: "show-chat", chatId: "c1", cwd: "/w" });
        dom.receive({ t: "snapshot", chatId: "c1", rev: 1, items });
        dom.receive({ t: "view", view: "show-chat", chatId: "c1", cwd: "/w" });
        assert.ok(!dom.sent.some((m) => m.command === "chat/anchor"), "no anchor noise for same-chat views");
      });

      it("rapid A→B→A view switches end at the correct anchor", () => {
        const dom = renderer(false);
        const v = (chatId: string, anchorItemId: string): void =>
          dom.receive({ t: "view", view: "show-chat", chatId, cwd: "/w", anchorItemId, pinned: false });
        v("c1", "r1");
        v("c2", "r4");
        v("c1", "r2");
        v("c2", "r4");
        v("c1", "r1");
        dom.receive({ t: "snapshot", chatId: "c1", rev: 1, items });
        assert.equal(dom.root.querySelector("[data-role='timeline']")!.scrollTop, 1 * 20, "final anchor matches the finally focused chat");
      });
    });

    describe("host trace (compiled panel + real aggregates)", () => {
      it("an anchor reported on switch-away round-trips on the switch-back view", async () => {
        const h = loadHostPanel();
        try {
          const [a, b] = await twoChats(h); // b focused
          await h.receive({ command: "chat/anchor", chatId: b, anchorItemId: "item-7", pinned: false });
          await switchFocus(h, a);
          await switchFocus(h, b);
          const view = h.posts.filter((p) => p.t === "view" && p.view === "show-chat" && p.chatId === b).at(-1) as
            { anchorItemId?: string | null; pinned?: boolean };
          assert.equal(view.anchorItemId, "item-7");
          assert.equal(view.pinned, false);
        } finally { await disposeAll(h); }
      });
    });
  });
});
