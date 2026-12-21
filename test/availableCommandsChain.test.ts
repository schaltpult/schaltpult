// G-05-4 (05-07 Task 2): the empty available_commands_update end-to-end chain.
// Every prior slash test stubbed a NON-empty list — the exact coverage hole
// that kept the suite green while the real (zero-command) demo-agent agent could
// never open a popup. This file drives the REAL chain with an EMPTY list:
// agent notification → chatAggregate meta interception → panel session-meta
// push → renderer outcome. No non-empty list is stubbed anywhere except the
// replacement-semantics fixture, which exists only to prove the EMPTY update
// replaces it.

import assert from "node:assert/strict";
import { loadHostPanel, startChatted, type HostHarness } from "./support/panelHostHarness.js";
import { renderer, type Element as FakeElement } from "./support/fakeDom.js";
import { waitFor } from "./support/waitFor.js";

type MetaPost = { t?: string; chatId?: string; availableCommands?: { name: string }[] | null };

function lastCommandsMeta(posts: Record<string, unknown>[]): { name: string }[] | null | undefined {
  const metas = posts.filter((p) => p.t === "session-meta" && (p as MetaPost).availableCommands !== undefined) as MetaPost[];
  return metas[metas.length - 1]?.availableCommands;
}

async function disposeAll(h: HostHarness): Promise<void> {
  await Promise.all(h.registry.all().map((e) => e.chat.dispose()));
}

/** Delivers a raw session/update notification from the agent side. */
function deliverCommands(
  h: HostHarness,
  chatId: string,
  availableCommands: unknown,
): void {
  h.toolsFor(chatId).deliver({ sessionId: "s1", update: { sessionUpdate: "available_commands_update", availableCommands } });
}

describe("available commands chain (G-05-4)", () => {
  it("an EMPTY available_commands_update crosses the aggregate as a well-formed [] (never undefined)", async () => {
    const h = loadHostPanel();
    try {
      const chatId = await startChatted(h);
      deliverCommands(h, chatId, []);
      await waitFor(() => lastCommandsMeta(h.posts) !== undefined, "empty list to cross the meta boundary");
      assert.deepEqual(lastCommandsMeta(h.posts), [], "panel session-meta carries availableCommands: []");
      assert.deepEqual(h.registry.get(chatId)!.chat.availableCommands(), [], "aggregate keeps [] — empty is a full-list replacement, not absent");
    } finally { await disposeAll(h); }
  });

  it("an empty update REPLACES a non-empty list through the aggregate and the panel push", async () => {
    const h = loadHostPanel();
    try {
      const chatId = await startChatted(h);
      deliverCommands(h, chatId, [{ name: "build", description: "Build it" }]);
      await waitFor(() => lastCommandsMeta(h.posts)?.[0]?.name === "build", "non-empty list to land");
      deliverCommands(h, chatId, []);
      await waitFor(() => lastCommandsMeta(h.posts) !== undefined && lastCommandsMeta(h.posts)!.length === 0, "empty replacement");
      const meta = lastCommandsMeta(h.posts);
      assert.ok(Array.isArray(meta) && meta.length === 0, "replacement, not a merge");
      assert.deepEqual(h.registry.get(chatId)!.chat.availableCommands(), [], "aggregate state replaced");
    } finally { await disposeAll(h); }
  });

  it("malformed update (non-array) keeps the previous list (parseAvailableCommands → undefined)", async () => {
    const h = loadHostPanel();
    try {
      const chatId = await startChatted(h);
      deliverCommands(h, chatId, [{ name: "build", description: "Build it" }]);
      await waitFor(() => lastCommandsMeta(h.posts)?.[0]?.name === "build", "non-empty list to land");
      const before = h.posts.length;
      deliverCommands(h, chatId, "not-an-array");
      assert.deepEqual(h.registry.get(chatId)!.chat.availableCommands(), [{ name: "build", description: "Build it", inputHint: undefined }].map(({ inputHint: _drop, ...c }) => c), "keep-previous on malformed payload");
      // WR-03: a fixed sleep cannot prove a negative. Instead, terminate the
      // chain observably: deliver a sentinel update and wait for ITS meta; if
      // the malformed one had produced anything, it would appear before the
      // sentinel's meta in the post stream.
      deliverCommands(h, chatId, [{ name: "sentinel", description: "S" }]);
      await waitFor(() => lastCommandsMeta(h.posts.slice(before))?.[0]?.name === "sentinel", "sentinel update to cross the meta boundary");
      const commandsMetas = h.posts.slice(before).filter((p) => p.t === "session-meta" && (p as MetaPost).availableCommands !== undefined);
      assert.equal(commandsMetas.length, 1, "only the sentinel crossed — the malformed update produced no session-meta");
    } finally { await disposeAll(h); }
  });

  it("renderer fed the real host posts (empty list) shows the G-05-4 hint and no popup on '/'", async () => {
    const h = loadHostPanel();
    try {
      const chatId = await startChatted(h);
      deliverCommands(h, chatId, []);
      await waitFor(() => lastCommandsMeta(h.posts) !== undefined && lastCommandsMeta(h.posts)!.length === 0, "empty list to reach the wire");
      const dom = renderer(false);
      for (const p of h.posts) dom.receive(p);
      const input = dom.root.find((e) => e.dataset.role === "composer-input") as FakeElement | undefined;
      assert.ok(input, "composer rendered from host posts");
      input!.value = "/b";
      input!.dispatch("input");
      assert.equal(dom.root.find((e) => e.dataset.role === "slash-popup"), undefined, "no popup from an empty wire list");
      const hint = dom.root.find((e) => e.dataset.role === "slash-empty-hint");
      assert.ok(hint, "Task-1 empty-state hint shown");
      assert.ok(hint!.textContent!.includes("no slash commands"));
      input!.dispatch("keydown", { key: "Enter" });
      assert.ok(dom.sent.some((m) => m.command === "chat/send" && m.text === "/b"), "'/' still sends literally (D-10)");
      assert.equal(chatId.length > 0, true);
    } finally { await disposeAll(h); }
  });
});
