// Watchdog panel health projection: the compiled host panel over the real
// registry, driven by a manual watchdog clock. Deterministic, never sleeps.
import assert from "node:assert";
import { DEFAULT_INACTIVITY_WARNING_SECONDS } from "../src/host/turnWatchdog.js";
import { loadHostPanel, startChat, activateChat, flushTwice } from "./support/panelHostHarness.js";
import { manualPorts } from "./support/manualTimer.js";

describe("watchdog", () => {
  describe("panel health projection", () => {
    it("A's warning never leaks to B, selects nothing, and expiry alone has zero host effects", async () => {
      const ports = manualPorts();
      const h = loadHostPanel(
        () => ({ prompt: () => new Promise(() => {}) }), // hanging turn on demand
        undefined,
        { watchdogPorts: ports },
      );
      const a = await startChat(h);
      const b = await startChat(h);
      await activateChat(h, a);
      await h.receive({ command: "chat/send", chatId: a, text: "work" });
      await flushTwice();
      const rpcBefore = h.rpcCount();
      const cancelsBefore = h.toolsFor(a).mock.received.cancel.length;

      await activateChat(h, b); // B selected while A goes silent
      const healthPostsBefore = h.posts.filter((p) => p.t === "turn-health").length;
      const postsBefore = h.posts.length;
      ports.advance(DEFAULT_INACTIVITY_WARNING_SECONDS * 1000);
      ports.advance(60_000);
      // No leak while B is selected: A's stall pushes NOTHING (no health post,
      // no selection/navigation post of any kind).
      assert.equal(h.posts.length, postsBefore);
      assert.equal(h.posts.filter((p) => p.t === "turn-health").length, healthPostsBefore);
      assert.ok(h.posts.filter((p) => p.t === "turn-health").every((p) => p.health === null));
      assert.equal(h.rpcCount(), rpcBefore); // no cancel/kill/restart/replay RPCs
      assert.equal(h.toolsFor(a).mock.received.cancel.length, cancelsBefore);

      // Switching to A restores A's OWN warning (replay tail).
      await activateChat(h, a);
      const forA = h.posts.filter((p) => p.t === "turn-health" && p.chatId === a);
      assert.ok(forA.length >= 1);
      assert.ok(forA[forA.length - 1].health !== null);
      // Switching back to B dismisses it — B has no warning of its own.
      await activateChat(h, b);
      const forB = h.posts.filter((p) => p.t === "turn-health" && p.chatId === b);
      assert.ok(forB.length >= 1);
      assert.equal(forB[forB.length - 1].health, null);
    });

    it("the warning's Cancel uses the existing idempotent cancel; Restart routes through the confirmed lease", async () => {
      const ports = manualPorts();
      const h = loadHostPanel(
        () => ({ prompt: () => new Promise(() => {}) }),
        undefined,
        { watchdogPorts: ports },
      );
      const a = await startChat(h);
      await h.receive({ command: "chat/send", chatId: a, text: "work" });
      await flushTwice();
      ports.advance(DEFAULT_INACTIVITY_WARNING_SECONDS * 1000);
      await activateChat(h, a);
      assert.ok(h.posts.some((p) => p.t === "turn-health" && p.chatId === a && p.health !== null));

      // Cancel through the existing chat/cancel-turn operation (exactly once).
      const captured = h.registry.get(a)!.chat.turnIdentity();
      assert.equal(captured.status, "active");
      const target = captured.status === "active" ? { generation: captured.generation, turnToken: captured.turnToken } : {};
      await h.receive({ command: "chat/cancel-turn", chatId: a, ...target });
      await h.receive({ command: "chat/cancel-turn", chatId: a, ...target }); // idempotent re-click
      assert.equal(h.toolsFor(a).mock.received.cancel.length, 1);

      // Restart arms the host-owned confirmation lease — never an immediate kill.
      const initsBefore = h.toolsFor(a).mock.received.initialize.length;
      await h.receive({ command: "recovery/restart-request", chatId: a });
      assert.ok(h.posts.some((p) => p.t === "restart" && p.chatId === a && p.confirmRestart === true));
      assert.equal(h.toolsFor(a).mock.received.initialize.length, initsBefore);
      await h.receive({ command: "recovery/restart-confirm", chatId: a });
      await flushTwice();
      await flushTwice();
      assert.equal(h.toolsFor(a).mock.received.initialize.length, initsBefore + 1);
      // The retired generation's health died with it.
      assert.ok(h.posts.filter((p) => p.t === "turn-health" && p.chatId === a && p.health !== null).length >= 1);
      const last = [...h.posts].reverse().find((p) => p.t === "turn-health" && p.chatId === a);
      assert.equal(last?.health, null);
    });

    it("the warning's settings link opens the host inactivity setting for the owning chat only", async () => {
      const opens: string[] = [];
      const h = loadHostPanel(
        () => ({ prompt: () => new Promise(() => {}) }),
        undefined,
        { openInactivitySettings: () => opens.push("opened") },
      );
      const a = await startChat(h);
      await activateChat(h, a);

      await h.receive({ command: "chat/open-inactivity-settings", chatId: a });
      assert.deepEqual(opens, ["opened"]);

      // A forged/foreign owner is refused before the host port runs.
      await h.receive({ command: "chat/open-inactivity-settings", chatId: "not-the-owning-chat" });
      assert.deepEqual(opens, ["opened"]);
    });

    it("a hidden/recreated Chat replays its current health on ready", async () => {
      const ports = manualPorts();
      const h = loadHostPanel(
        () => ({ prompt: () => new Promise(() => {}) }),
        undefined,
        { watchdogPorts: ports },
      );
      const a = await startChat(h);
      await h.receive({ command: "chat/send", chatId: a, text: "work" });
      await flushTwice();
      ports.advance(DEFAULT_INACTIVITY_WARNING_SECONDS * 1000);
      const before = h.posts.filter((p) => p.t === "turn-health" && p.chatId === a).length;
      h.reResolve(); // recreated webview announces ready → full replay tail
      const after = h.posts.filter((p) => p.t === "turn-health" && p.chatId === a).length;
      assert.ok(after > before);
    });
  });

});
