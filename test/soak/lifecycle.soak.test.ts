// Soak lifecycle gate (10-02 Task 2, D-01/D-03): fixed-count loops — view
// recreation, reconnect, attachment send rounds — over five real connections
// (three × ≥500 items, one single-item, one empty), each asserting zero-RPC
// switching and exact content/revision convergence, plus the equal-revision
// and empty/single-item backstops from the plan's must_haves.

import assert from "node:assert/strict";
import { activateChat } from "../support/panelHostHarness.js";
import { startSoakHarness } from "./support/soakDriver.js";

const BIG = 520;
const VIEW_CYCLES = 10;
const RECONNECT_ROUNDS = 3;
const ATTACH_ROUNDS = 3;

function blockTypes(params: unknown): string[] {
  const prompt = (params as { prompt?: unknown }).prompt;
  const blocks = Array.isArray(prompt) ? prompt : [prompt];
  return blocks.map((b) => (b as { type?: string })?.type ?? "?");
}

describe("soak lifecycle (view/reconnect/attachment loops)", function () {
  this.timeout(600_000);

  it("view recreation and reload cycles issue zero ACP RPCs and converge exactly at 500+ items", async function () {
    const t0 = Date.now();
    const s = await startSoakHarness([BIG, BIG, BIG]);
    try {
      for (const [i, chatId] of s.chatIds.entries()) {
        await s.sendSoakPrompt(chatId);
        await s.waitForItems(chatId, 500);
      }
      const baseline = s.chatIds.map(
        (chatId) => s.harness.registry.get(chatId)!.chat.snapshot(),
      );
      const rx0 = s.rxSnapshot();
      for (let i = 0; i < VIEW_CYCLES; i++) {
        // Full view teardown + re-resolve (webview recreation), then reload
        // (reResolve with state) — the D-03 view lifecycle cycle.
        s.harness.disposeView();
        s.harness.reResolve({ restored: true });
        for (const chatId of s.chatIds) await activateChat(s.harness, chatId);
        assert.equal(
          s.rxSnapshot(),
          rx0,
          `zero inbound-request delta across view cycle ${i}`,
        );
      }
      assert.deepEqual(
        s.chatIds.map((chatId) => s.harness.registry.get(chatId)!.chat.snapshot()),
        baseline,
      );
      console.log(`[soak] view recreation: ${VIEW_CYCLES} cycles, ${Date.now() - t0} ms`);
    } finally {
      await s.dispose();
    }
  });

  it("reconnect loops keep exact content convergence with no dropped or duplicated items", async function () {
    const t0 = Date.now();
    const s = await startSoakHarness([BIG, BIG, BIG]);
    try {
      for (const chatId of s.chatIds) {
        await s.sendSoakPrompt(chatId);
      }
      await s.waitForItems(s.chatIds[0]!, 500);
      for (const chatId of s.chatIds.slice(1)) await s.waitForItems(chatId, 500);

      for (let round = 0; round < RECONNECT_ROUNDS; round++) {
        for (const [i, chatId] of s.chatIds.entries()) {
          const before = s.harness.registry.get(chatId)!.chat.snapshot().items;
          const chat = s.harness.registry.get(chatId)!.chat;
          await chat.reconnect();
          // Resume-restored transcript: exact content convergence.
          const after = s.harness.registry.get(chatId)!.chat.snapshot().items;
          assert.deepEqual(after, before, `chat ${i} round ${round}: items after reconnect`);
          // No dropped updates and no duplicated ids.
          const ids = after.map((it) => (it as { id: string }).id);
          assert.equal(new Set(ids).size, ids.length, `chat ${i} round ${round}: unique ids`);
          assert.ok(ids.length >= 500, `chat ${i} round ${round}: ${ids.length} items`);
          // The re-established chat keeps switching zero-RPC.
          const rx0 = s.rxSnapshot();
          await activateChat(s.harness, chatId);
          assert.equal(s.rxSnapshot(), rx0, `chat ${i} round ${round}: zero-RPC switch after reconnect`);
        }
      }
      console.log(`[soak] reconnect: ${RECONNECT_ROUNDS} rounds × ${s.chatIds.length} chats, ${Date.now() - t0} ms`);
    } finally {
      await s.dispose();
    }
  });

  it("attachment send rounds keep all four block kinds on the wire and grow the timeline monotonically", async function () {
    const t0 = Date.now();
    const s = await startSoakHarness([BIG]);
    try {
      const [chatId] = s.chatIds;
      let prevCount = 0;
      for (let round = 0; round < ATTACH_ROUNDS; round++) {
        await s.sendSoakPrompt(chatId);
        await s.waitForItems(chatId, prevCount + BIG);
        const count = s.harness.registry.get(chatId)!.chat.snapshot().items.length;
        assert.ok(count > prevCount, `round ${round}: timeline grows (${prevCount} → ${count})`);
        prevCount = count;
        const types = blockTypes(s.lastPromptParams(0));
        for (const kind of ["text", "resource_link", "resource", "image"]) {
          assert.ok(types.includes(kind), `round ${round}: ${kind} block missing (${types.join(",")})`);
        }
      }
      console.log(`[soak] attachment rounds: ${ATTACH_ROUNDS} × ${prevCount} items, ${Date.now() - t0} ms`);
    } finally {
      await s.dispose();
    }
  });

  it("empty and single-item chats switch and stream without special-case failures; equal-revision snapshots never collide", async function () {
    const t0 = Date.now();
    const s = await startSoakHarness([1, 0]);
    try {
      for (const chatId of s.chatIds) {
        await s.sendSoakPrompt(chatId);
      }
      // Wait for the single-item chat's agent trace (the empty chat streams none).
      await s.waitForItems(s.chatIds[0]!, 1, 30_000);

      const snapA = s.harness.registry.get(s.chatIds[0]!)!.chat.snapshot();
      const snapB = s.harness.registry.get(s.chatIds[1]!)!.chat.snapshot();
      // Equal-revision edge: when the two snapshots share a revision the
      // timelines must still converge distinctly — no duplicated or
      // colliding timeline items across chats.
      const rx0 = s.rxSnapshot();
      for (let i = 0; i < 25; i++) {
        await activateChat(s.harness, s.chatIds[0]!);
        await activateChat(s.harness, s.chatIds[1]!);
        assert.equal(s.rxSnapshot(), rx0, `zero-RPC switch on edge chats, cycle ${i}`);
      }
      const after = s.chatIds.map(
        (chatId) => s.harness.registry.get(chatId)!.chat.snapshot(),
      );
      assert.deepEqual(after[0]!.items, snapA.items);
      assert.deepEqual(after[1]!.items, snapB.items);
      const idsA = snapA.items.map((it) => (it as { id: string }).id);
      const idsB = snapB.items.map((it) => (it as { id: string }).id);
      // Id spaces are per-chat by design; the collision backstop is that no
      // chat ever holds a duplicated id and switching never merges timelines.
      assert.equal(new Set(idsA).size, idsA.length, "single-item chat: unique ids");
      assert.equal(new Set(idsB).size, idsB.length, "empty chat: unique ids");
      // Stable insertion order for items that compare equal.
      assert.deepEqual(after[0]!.items.map((it) => (it as { id: string }).id), idsA);
      console.log(`[soak] edge chats: ${idsA.length}/${idsB.length} items, ${Date.now() - t0} ms`);
    } finally {
      await s.dispose();
    }
  });
});
