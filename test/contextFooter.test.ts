// UI-06 (04-05): usage_update → {kind:"usage"} envelope → aggregate per-chat
// field → show-chat/session-meta tail → context footer with thresholds,
// placeholder, persistence, and reload restore.

import assert from "node:assert/strict";
import { createV1TimelineReducer } from "./support/v1Updates.js";
import { resolveUsage } from "../src/timeline/usage.js";
import type { Envelope } from "../src/timeline/types.js";
import { CLEAR, KEEP, set } from "../src/protocol/normalized.js";
import { normalizeV2Update } from "../src/protocol/v2/normalize.js";
import { flushTwice, loadHostPanel, startChatted, activateChat } from "./support/panelHostHarness.js";
import { renderer, Element as FakeElement } from "./support/fakeDom.js";

const text = (t: string) => ({ type: "text", text: t });

describe("context footer (UI-06)", () => {
  describe("reducer-level: usage/meta envelopes share the single rev space", () => {
    it("usage_update produces a {kind:\"usage\"} envelope with used/size/cost patches", () => {
      const r = createV1TimelineReducer("c");
      const cost = { amount: 0.045, currency: "USD" };
      // v1 replaces the whole record: every field is a set (or an explicit clear).
      const env = r.apply({ sessionUpdate: "usage_update", used: 53000, size: 200000, cost });
      assert.deepEqual(env, {
        chatId: "c", rev: 1,
        op: { kind: "usage", used: set(53000), size: set(200000), cost: set(cost) },
      } satisfies Envelope);
      const withoutCost = r.apply({ sessionUpdate: "usage_update", used: 53000, size: 200000 });
      if (withoutCost === null) throw new Error("expected a usage envelope");
      assert.deepEqual(withoutCost.op, { kind: "usage", used: set(53000), size: set(200000), cost: CLEAR });
    });

    it("a v2 usage envelope carries the patches unresolved; an all-keep update produces no envelope", () => {
      const r = createV1TimelineReducer("c");
      const partial = r.apply(normalizeV2Update({ sessionUpdate: "usage_update", cost: { amount: 0.3, currency: "USD" } })[0]);
      assert.deepEqual(partial, {
        chatId: "c", rev: 1,
        op: { kind: "usage", used: KEEP, size: KEEP, cost: set({ amount: 0.3, currency: "USD" }) },
      });
      const cleared = r.apply(normalizeV2Update({ sessionUpdate: "usage_update", used: null })[0]);
      if (cleared === null || cleared.op.kind !== "usage") throw new Error("expected a usage envelope");
      assert.deepEqual(cleared.op, { kind: "usage", used: CLEAR, size: KEEP, cost: KEEP });
      assert.equal(r.apply(normalizeV2Update({ sessionUpdate: "usage_update" })[0]), null, "nothing to apply");
      assert.equal(r.snapshot().length, 0, "usage never becomes a snapshot row");
    });

    it("resolveUsage folds a first patch with nothing held and treats a malformed set cost as keep", () => {
      const op = { kind: "usage", used: KEEP, size: set(5), cost: KEEP } as const;
      assert.deepEqual(resolveUsage(undefined, op), { size: 5 }, "keep on a first update stays absent");
      const held = { used: 3, size: 5, cost: { amount: 1, currency: "USD" } };
      assert.deepEqual(resolveUsage(held, { ...op, used: CLEAR, cost: set("malformed") }), { size: 5, cost: held.cost });
      assert.deepEqual(resolveUsage(held, { ...op, cost: CLEAR }), { used: 3, size: 5 }, "clear only drops the cleared member");
    });

    it("session_info_update produces a {kind:\"meta\", title} envelope; blank/absent titles are ignored", () => {
      const r = createV1TimelineReducer("c");
      assert.deepEqual(r.apply({ sessionUpdate: "session_info_update", title: "Fix the bug" }),
        { chatId: "c", rev: 1, op: { kind: "meta", title: "Fix the bug" } });
      assert.equal(r.apply({ sessionUpdate: "session_info_update" }), null);
      assert.equal(r.apply({ sessionUpdate: "session_info_update", title: "   " }), null);
    });

    it("invalid usage payloads (missing/non-number used or size) return null", () => {
      const r = createV1TimelineReducer("c");
      assert.equal(r.apply({ sessionUpdate: "usage_update", size: 200000 }), null);
      assert.equal(r.apply({ sessionUpdate: "usage_update", used: "42" as unknown as number, size: 200000 }), null);
      assert.equal(r.apply({ sessionUpdate: "usage_update", used: 42, size: null }), null);
      assert.equal(r.apply({ sessionUpdate: "usage_update", used: 42.5, size: 10 }), null, "non-integer");
      assert.equal(r.apply({ sessionUpdate: "usage_update", used: 42, size: -1 }), null, "negative");
    });

    it("rev stays monotonic when usage/meta interleave timeline ops; snapshot items stay row-shaped", () => {
      const r = createV1TimelineReducer("c");
      const envs: Envelope[] = [];
      const feed: unknown[] = [
        { sessionUpdate: "user_message_chunk", messageId: "u1", content: text("hi") },
        { sessionUpdate: "usage_update", used: 1000, size: 200000 },
        { sessionUpdate: "agent_message_chunk", messageId: "a1", content: text("yo") },
        { sessionUpdate: "session_info_update", title: "T" },
        { sessionUpdate: "usage_update", used: 42000, size: 200000, cost: { amount: 0.13, currency: "USD" } },
      ];
      for (const u of feed) {
        const env = r.apply(u);
        if (env) envs.push(env);
      }
      assert.deepEqual(envs.map((e) => e.op.kind), ["append", "usage", "append", "meta", "usage"]);
      let prev = 0;
      for (const env of envs) {
        assert.ok(env.rev > prev, `rev ${env.rev} must exceed ${prev}`);
        prev = env.rev;
      }
      const items = r.snapshot() as Array<{ type: string }>;
      assert.deepEqual(items.map((i) => i.type), ["user", "agent"], "usage/meta never become snapshot rows");
    });
  });

  describe("aggregate-level: latestUsage is a per-chat field, not a row", () => {
    it("stores the latest usage, keeps only the newest, and emits no timeline op for it", async () => {
      const h = loadHostPanel();
      const chatId = await startChatted(h);
      const chat = h.registry.get(chatId)!.chat;
      const itemsBefore = chat.snapshot().items.length;
      const opsBefore = h.posts.filter((p) => p.t === "op").length;
      h.toolsFor(chatId).mock.emitSessionUpdate("s1", { sessionUpdate: "usage_update", used: 42000, size: 200000, cost: { amount: 0.13, currency: "USD" } });
      await flushTwice();
      assert.deepEqual(chat.latestUsage(), { used: 42000, size: 200000, cost: { amount: 0.13, currency: "USD" } });
      h.toolsFor(chatId).mock.emitSessionUpdate("s1", { sessionUpdate: "usage_update", used: 50000, size: 200000 });
      await flushTwice();
      assert.deepEqual(chat.latestUsage(), { used: 50000, size: 200000 }, "latest wins");
      assert.equal(chat.snapshot().items.length, itemsBefore, "no timeline row appended");
      assert.equal(h.posts.filter((p) => p.t === "op").length, opsBefore, "no op posted for usage");
    });

    it("a v2 sequence resolves patch by patch: omitted keeps, null clears, a cost-only update touches only the cost", async () => {
      const h = loadHostPanel();
      const chatId = await startChatted(h);
      const chat = h.registry.get(chatId)!.chat;
      const postsBefore = h.posts.length;
      const lastMeta = (): Record<string, unknown> => {
        const posts = h.posts.slice(postsBefore).filter((p) => p.t === "session-meta");
        assert.equal(posts.length, metas + 1, "one session-meta post per applied update (all-keep emits none)");
        metas = posts.length;
        return posts.at(-1) as Record<string, unknown>;
      };
      let metas = 0;
      const expect = (usage: unknown, note?: string): void => {
        assert.deepEqual(chat.latestUsage(), usage, note);
        assert.deepEqual(lastMeta().usage, usage, "the session-meta push carries the resolved info");
      };
      const send = async (raw: Record<string, unknown>): Promise<void> => {
        const ops = normalizeV2Update({ sessionUpdate: "usage_update", ...raw });
        assert.equal(ops.length, 1, "the adapter must not drop this update");
        h.toolsFor(chatId).deliver({ sessionId: "s1", update: ops[0] });
        await flushTwice();
      };
      await send({ used: 1000, size: 200000, cost: { amount: 0.1, currency: "USD" } });
      expect({ used: 1000, size: 200000, cost: { amount: 0.1, currency: "USD" } });
      await send({ used: 42000 }); // partial: size and cost omitted
      expect({ used: 42000, size: 200000, cost: { amount: 0.1, currency: "USD" } }, "omitted fields keep their values");
      await send({ cost: { amount: 0.4, currency: "EUR" } }); // cost only
      expect({ used: 42000, size: 200000, cost: { amount: 0.4, currency: "EUR" } }, "cost-only update changes only the cost");
      await send({ size: null, cost: null }); // explicit clears
      expect({ used: 42000 }, "null clears, omitted used stays");
      await send({ cost: "malformed" }); // salvaged as omitted → nothing to apply
      assert.deepEqual(chat.latestUsage(), { used: 42000 }, "a malformed cost-only update is salvaged as omitted");
      assert.equal(h.posts.slice(postsBefore).filter((p) => p.t === "session-meta").length, metas, "all-keep → no push");
      await send({ used: null });
      expect({}, "a full clear leaves a reported record holding no values");
      await send({ used: 7, size: 10 });
      expect({ used: 7, size: 10 }, "a later value replaces a cleared one");
    });

    it("focused chat gets a session-meta post; unfocused chats only update the aggregate", async () => {
      const h = loadHostPanel();
      const a = await startChatted(h);
      const b = await startChatted(h); // b is now focused
      const postsBefore = h.posts.length;
      h.toolsFor(a).mock.emitSessionUpdate("s1", { sessionUpdate: "usage_update", used: 10, size: 100 });
      await flushTwice();
      assert.ok(!h.posts.slice(postsBefore).some((p) => p.t === "session-meta"), "unfocused chat posts no session-meta");
      assert.deepEqual(h.registry.get(a)!.chat.latestUsage(), { used: 10, size: 100 });
      h.toolsFor(b).mock.emitSessionUpdate("s1", { sessionUpdate: "usage_update", used: 20, size: 100 });
      await flushTwice();
      const meta = h.posts.slice(postsBefore).filter((p) => p.t === "session-meta");
      assert.equal(meta.length, 1);
      // 05-02: the session-meta post also carries the options/commands/
      // autoApprove meta tail (null/false before anything is advertised).
      assert.deepEqual({ ...meta[0], header: undefined }, {
        t: "session-meta",
        chatId: b,
        bannerTitle: "demo-agent",
        header: undefined, // 06.3-09: the §9.2 projection rides the same push
        usage: { used: 20, size: 100 },
        availableCommands: null,
        sessionOptions: { source: "none" },
        autoApprove: false,
      });
      assert.equal(typeof (meta[0] as { header?: { stateWord: string } }).header?.stateWord, "string");
      // Focusing the unfocused chat later carries its stored usage on the view tail.
      await activateChat(h, a);
      const view = [...h.posts].reverse().find((p) => p.t === "view" && p.view === "show-chat") as Record<string, unknown>;
      assert.deepEqual(view.usage, { used: 10, size: 100 });
    });

    it("reload (webview/ready) restores the footer from the tail — no new usage_update needed", async () => {
      const h = loadHostPanel();
      const chatId = await startChatted(h);
      h.toolsFor(chatId).mock.emitSessionUpdate("s1", { sessionUpdate: "usage_update", used: 42000, size: 200000, cost: { amount: 0.13, currency: "USD" } });
      await flushTwice();
      await h.receive({ command: "webview/ready" });
      const view = [...h.posts].reverse().find((p) => p.t === "view" && p.view === "show-chat") as Record<string, unknown>;
      assert.deepEqual(view.usage, { used: 42000, size: 200000, cost: { amount: 0.13, currency: "USD" } }, "usage rides the replayed tail");
    });
  });

  describe("renderer-level: footer strings, thresholds, persistence", () => {
    const footerOf = (r: ReturnType<typeof renderer>) =>
      r.root.find((el) => el.dataset.role === "ctx-footer")!;

    it("renders the populated `Context used/total (P%)` string", () => {
      const r = renderer();
      r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "T",
        usage: { used: 42000, size: 200000, cost: { amount: 0.13, currency: "USD" } } });
      const footer = footerOf(r);
      assert.equal(footer.textContent, "Context 42k/200k (21%) · $0.13");
      assert.equal(footer.title, "Context 42k/200k (21%) · $0.13", "tooltip carries the full detail");
      assert.equal(footer.className, "ctx-footer");
    });

    it("thresholds flip at 65 and 85 inclusive with the UI-SPEC titles", () => {
      const r = renderer();
      const at = (used: number): FakeElement => {
        r.receive({ t: "session-meta", chatId: "c", bannerTitle: "T", usage: { used, size: 200000 } });
        return footerOf(r);
      };
      let f = at(128000); // 64%
      assert.equal(f.className, "ctx-footer");
      assert.equal(f.textContent, "Context 128k/200k (64%)");
      f = at(130000); // 65%
      assert.equal(f.className, "ctx-footer warn");
      assert.ok(f.title.startsWith("Context window is filling up"), "text paired with the color");
      f = at(170000); // 85%
      assert.equal(f.className, "ctx-footer hot");
      assert.ok(f.title.startsWith("Context window is nearly full"), "text paired with the color");
      f = at(172000); // 86% — still hot
      assert.equal(f.className, "ctx-footer hot");
    });

    it("the last value persists when later non-usage ops arrive — never regresses to the placeholder", () => {
      const r = renderer();
      r.receive({ t: "session-meta", chatId: "c", bannerTitle: "T", usage: { used: 42000, size: 200000, cost: { amount: 0.13, currency: "USD" } } });
      r.receive({ t: "op", chatId: "c", rev: 9, op: { kind: "append", item: { type: "user", id: "u1", text: "more" } } });
      const footer = footerOf(r);
      assert.equal(footer.textContent, "Context 42k/200k (21%) · $0.13");
      // Switching to a zero-usage chat shows that chat's placeholder (per-chat field).
      r.receive({ t: "view", view: "show-chat", chatId: "d", cwd: "/ws", bannerTitle: "T", usage: null });
      assert.equal(footerOf(r).textContent, "Context unavailable");
    });
  });
});
