// Soak switch gate (10-02, D-01..D-03): five real ChatAggregate connections
// against the shared mock agent in REAL child processes (spawn → transport →
// initialize → JSON-RPC stdio), each driven to ≥500 timeline items with
// attachment-bearing prompts, then fixed switch cycles asserting the
// zero-ACP-RPC hard budget (exact inbound-request snapshots, Pattern 2) and
// exact content/revision convergence across all five connections.

import assert from "node:assert/strict";
import { activateChat } from "../support/panelHostHarness.js";
import { startSoakHarness } from "./support/soakDriver.js";

export const ITEMS = 520;
export const CONNECTIONS = 5;
export const SWITCH_CYCLES = 25;
/** 16-02 (IMG-10): near-cap images per chat — 30 × 2_097_000 = 62_910_000
 * bytes, inside the 64 MiB chat budget with ~200 bulk small images (~30 KB)
 * on top; a larger count would make the zero-chat-budget-reject guard below
 * structurally impossible. */
export const HEAVY_COUNT = 30;

function blockTypes(params: unknown): string[] {
  const prompt = (params as { prompt?: unknown }).prompt;
  const blocks = Array.isArray(prompt) ? prompt : [prompt];
  return blocks.map((b) => (b as { type?: string })?.type ?? "?");
}

describe("soak switch (zero-RPC + convergence)", function () {
  this.timeout(600_000);

  it("five real connections at 500+ items: switching issues zero ACP RPCs and converges exactly", async function () {
    const t0 = Date.now();
    const s = await startSoakHarness(Array.from({ length: CONNECTIONS }, () => ITEMS));
    try {
      // Pitfall 6: assert the advertised capability record BEFORE driving any
      // attachment-bearing trace — strict-true §2.4 semantics per mapAgentCapabilities.
      s.chatIds.forEach((chatId, i) => {
        assert.deepEqual(
          s.harness.registry.get(chatId)!.chat.promptCapabilities(),
          { image: true, audio: false, embeddedContext: true },
          `chat ${i} promptCapabilities`,
        );
      });

      for (const [i, chatId] of s.chatIds.entries()) {
        await s.sendSoakPrompt(chatId);
        await s.waitForItems(chatId, 500);
        // Attachment-bearing prompt: all four block kinds on the wire.
        const types = blockTypes(s.lastPromptParams(i));
        for (const kind of ["text", "resource_link", "resource", "image"]) {
          assert.ok(types.includes(kind), `chat ${i}: ${kind} block missing (${types.join(",")})`);
        }
      }

      // Freeze the converged baseline: full content + revision state per chat.
      const baseline = s.chatIds.map(
        (chatId) => s.harness.registry.get(chatId)!.chat.snapshot(),
      );
      baseline.forEach((b, i) =>
        assert.ok(b.items.length >= 500, `chat ${i} items: ${b.items.length}`));
      const rx0 = s.rxSnapshot();

      for (let i = 0; i < SWITCH_CYCLES; i++) {
        for (const chatId of s.chatIds) await activateChat(s.harness, chatId);
        assert.equal(
          s.rxSnapshot(),
          rx0,
          `zero inbound-request delta across switch cycle ${i} (hard budget: 0 ACP RPC)`,
        );
      }

      // Exact convergence after every cycle: content and revision unchanged.
      assert.deepEqual(
        s.chatIds.map((chatId) => s.harness.registry.get(chatId)!.chat.snapshot()),
        baseline,
      );

      const wall = Date.now() - t0;
      console.log(
        `[soak] switch: ${CONNECTIONS} connections × ${baseline.map((b) => b.items.length).join("/")} items, ${SWITCH_CYCLES} cycles, ${wall} ms`,
      );
    } finally {
      await s.dispose();
    }
  });

  // 16-02 (IMG-10) image-heavy sibling: same shape, with ~200 small images
  // (PNG + animated GIF via the untouched %5 soakContentBlock cycle) AND 30
  // near-cap (~2 MiB) accepted images per chat. Zero-RPC switching and exact
  // convergence must hold under the inline base64 re-serialization cost, and
  // the executed shape must produce ZERO chat-budget rejects.
  it("image-heavy five real connections: zero ACP RPCs, exact convergence, zero chat-budget rejects", async function () {
    const t0 = Date.now();
    const s = await startSoakHarness(Array.from({ length: CONNECTIONS }, () => ITEMS), {
      imageHeavy: true,
      heavyCount: HEAVY_COUNT,
    });
    try {
      s.chatIds.forEach((chatId, i) => {
        assert.deepEqual(
          s.harness.registry.get(chatId)!.chat.promptCapabilities(),
          { image: true, audio: false, embeddedContext: true },
          `chat ${i} promptCapabilities`,
        );
      });

      for (const [i, chatId] of s.chatIds.entries()) {
        await s.sendSoakPrompt(chatId);
        // Heavy injection adds HEAVY_COUNT items on top of the soak trace.
        await s.waitForItems(chatId, 500 + HEAVY_COUNT);
        // The %5 cycle is NOT narrowed: all four block kinds still on the wire.
        const types = blockTypes(s.lastPromptParams(i));
        for (const kind of ["text", "resource_link", "resource", "image"]) {
          assert.ok(types.includes(kind), `chat ${i}: ${kind} block missing (${types.join(",")})`);
        }
      }

      const baseline = s.chatIds.map(
        (chatId) => s.harness.registry.get(chatId)!.chat.snapshot(),
      );

      // Executed-shape guard: each chat really holds the image-heavy corpus —
      // ≥ HEAVY_COUNT near-cap accepts and ≥ 200 small-image accepts.
      baseline.forEach((b, i) => {
        const images = b.items.filter((it) => it.type === "image");
        const heavy = images.filter((it) => it.size > 1_000_000);
        assert.ok(heavy.length >= HEAVY_COUNT, `chat ${i}: only ${heavy.length} near-cap images`);
        assert.ok(images.length - heavy.length >= 200, `chat ${i}: only ${images.length - heavy.length} small images`);
      });

      // Pitfall 1 warning-sign guard: the 64 MiB chat budget must absorb the
      // whole executed shape — any chat-budget reject here is a hard FAIL.
      const budgetRejects = baseline.flatMap((b) =>
        b.items.filter((it) => it.type === "placeholder" && it.reason === "chat-budget"),
      );
      assert.equal(
        budgetRejects.length,
        0,
        `chat-budget rejects in the executed shape: ${budgetRejects.length}`,
      );

      const rx0 = s.rxSnapshot();
      for (let i = 0; i < SWITCH_CYCLES; i++) {
        for (const chatId of s.chatIds) await activateChat(s.harness, chatId);
        assert.equal(
          s.rxSnapshot(),
          rx0,
          `zero inbound-request delta across switch cycle ${i} (hard budget: 0 ACP RPC)`,
        );
      }

      assert.deepEqual(
        s.chatIds.map((chatId) => s.harness.registry.get(chatId)!.chat.snapshot()),
        baseline,
      );

      const wall = Date.now() - t0;
      console.log(
        `[soak] image-heavy switch: ${CONNECTIONS} connections × ${baseline.map((b) => b.items.length).join("/")} items (30 near-cap + ~208 small images each), ${SWITCH_CYCLES} cycles, ${wall} ms`,
      );
    } finally {
      await s.dispose();
    }
  });
});
