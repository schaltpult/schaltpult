// Cleanup soak gate (10-03, CROSS-05 cleanup clause, D-03): fixed-count
// setup/retirement, view-reload and reconnect loops over REAL child-process
// connections (10-02 soak driver), asserting EXACT restoration to baseline of
// every runtime resource class after each iteration AND after the full set —
// leaks are measured, not eyeballed.
//
// Resource classes and their observables (evidence introspection, not spy
// call counts):
//   1. child processes      — process._getActiveHandles() filtered to live
//                             (killed=false) ChildProcess instances
//   2. harness listeners    — live transport connections (created − closed,
//                             instrumented createConnection over the real one)
//   3. request resolvers    — Σ chat.pendingInteractions() over registry
//   4. coordinator records  — panel.overview.snapshot().cards (the shared
//                             coordinator's per-chat presentation records)
//   5. watchdog/notification
//      subscriptions        — watchdogs created − disposed (instrumented
//                             createWatchdog over the real inert-ports one)
//
// Leak contract (AGENTS.md): every spawned child is covered by the driver's
// disposer; bodies dispose in `finally`; a hang is a finding — never --exit.

import assert from "node:assert/strict";
import { activateChat, startChat, waitFor } from "../support/panelHostHarness.js";
import type { HostAggregateDeps } from "../../src/application/chatService.js";
import { createTurnWatchdog } from "../../src/host/turnWatchdog.js";
import { startSoakHarness } from "./support/soakDriver.js";

const SETUP_RETIRE_ROUNDS = 5;
const VIEW_RELOAD_CYCLES = 8;
const RECONNECT_ROUNDS = 3;
const INERT_WATCHDOG_PORTS = {
  clock: { now: () => 0 },
  timer: { schedule: () => 0, cancel: () => undefined },
};

type LiveHandle = { constructor?: { name?: string }; killed?: boolean };

/** Live (unkilled) ChildProcess handles in this process (must-have backstop). */
function liveChildCount(): number {
  const handles = (process as unknown as {
    _getActiveHandles?(): unknown[];
  })._getActiveHandles?.() ?? [];
  return handles.filter(
    (h) =>
      (h as LiveHandle)?.constructor?.name === "ChildProcess" &&
      (h as LiveHandle).killed === false,
  ).length;
}

type Counters = {
  spawns: number;
  connectionsOpened: number;
  connectionsClosed: number;
  watchdogsCreated: number;
  watchdogsDisposed: number;
  /** Aggregate-deps factory indices whose createConnection throws (mid-setup). */
  connectionThrows: Set<number>;
};

function makeCounters(): Counters {
  return {
    spawns: 0,
    connectionsOpened: 0,
    connectionsClosed: 0,
    watchdogsCreated: 0,
    watchdogsDisposed: 0,
    connectionThrows: new Set(),
  };
}

/** Instruments the real 10-02 deps: counts connection/watchdog lifetime and
 * injects the controlled mid-setup throw, without replacing any real seam. */
function instrument(c: Counters) {
  return (
    chatIndex: number,
    deps: Partial<HostAggregateDeps>,
  ): Partial<HostAggregateDeps> => {
    const realSpawn = deps.spawnAgent;
    const realCreateConnection = deps.createConnection;
    assert.ok(realSpawn !== undefined && realCreateConnection !== undefined, "driver deps present");
    return {
      ...deps,
      spawnAgent: (...args: Parameters<typeof realSpawn>) => {
        c.spawns += 1;
        return realSpawn(...args);
      },
      createConnection: (...args: Parameters<typeof realCreateConnection>) => {
        if (c.connectionThrows.has(chatIndex)) {
          // Controlled mid-setup throw AFTER the child is alive — the case
          // that proves the disposer contract (AGENTS.md startReal pattern).
          throw new Error(`cleanup-soak: mid-setup boom at chatIndex ${chatIndex}`);
        }
        const conn = realCreateConnection(...args);
        c.connectionsOpened += 1;
        const realClose = conn.close.bind(conn);
        return {
          peer: conn.peer,
          close: (error?: Error) => {
            c.connectionsClosed += 1;
            return realClose(error);
          },
        };
      },
      createWatchdog: (inputs) => {
        c.watchdogsCreated += 1;
        const watchdog = createTurnWatchdog(INERT_WATCHDOG_PORTS, inputs.onHealthChange);
        return {
          ...watchdog,
          dispose: () => {
            c.watchdogsDisposed += 1;
            watchdog.dispose();
          },
        };
      },
    };
  };
}

type Soak = Awaited<ReturnType<typeof startSoakHarness>>;

function baselineSnapshot(s: Soak, c: Counters) {
  return {
    children: liveChildCount(),
    connections: c.connectionsOpened - c.connectionsClosed,
    resolvers: s.harness.registry
      .all()
      .reduce((n, e) => n + e.chat.pendingInteractions().length, 0),
    cards: s.harness.panel.overview.snapshot().cards.length,
    watchdogs: c.watchdogsCreated - c.watchdogsDisposed,
  };
}

/** Bounded poll until the snapshot equals the baseline (restoration is
 * eventually-exact, not synchronous); throws with both snapshots on timeout. */
async function assertRestored(
  s: Soak,
  c: Counters,
  baseline: ReturnType<typeof baselineSnapshot>,
  label: string,
  ms = 10_000,
): Promise<void> {
  const deadline = Date.now() + ms;
  for (;;) {
    const snap = baselineSnapshot(s, c);
    const stable =
      snap.children === baseline.children &&
      snap.connections === baseline.connections &&
      snap.resolvers === baseline.resolvers &&
      snap.cards === baseline.cards &&
      snap.watchdogs === baseline.watchdogs;
    if (stable) return;
    if (Date.now() > deadline) {
      assert.fail(`${label}: not restored to baseline — ${JSON.stringify(snap)} vs ${JSON.stringify(baseline)}`);
    }
    await new Promise((r) => setTimeout(r, 25));
  }
}

async function waitReady(s: Soak, chatId: string, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms;
  for (;;) {
    const entry = s.harness.registry.get(chatId);
    if (entry === undefined) throw new Error(`waitReady: ${chatId} left the registry`);
    if (entry.chat.state().lifecycle.phase === "ready") return;
    if (Date.now() > deadline) {
      throw new Error(`waitReady: ${chatId} stuck in ${entry.chat.state().lifecycle.phase}`);
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe("cleanup soak (exact-set restoration loops)", function () {
  this.timeout(600_000);

  it("chat setup/retirement loops restore every resource class to baseline exactly", async function () {
    const t0 = Date.now();
    const c = makeCounters();
    const s = await startSoakHarness([6, 6], { instrument: instrument(c) });
    try {
      const baseline = baselineSnapshot(s, c);
      assert.ok(baseline.children >= 2, `baseline spawns children (${baseline.children})`);
      assert.equal(baseline.cards, 2);
      for (let round = 0; round < SETUP_RETIRE_ROUNDS; round++) {
        // Setup: one fresh real-child chat through the real welcome/click flow.
        const chatId = await startChat(s.harness);
        await waitReady(s, chatId);
        // Retirement: the shared §10.4 close guard path's underlying registry close.
        await s.harness.registry.close(chatId);
        await assertRestored(s, c, baseline, `setup/retire round ${round}`);
      }
      // After the full set: registry still holds exactly the baseline chats.
      assert.equal(s.harness.registry.all().length, 2);
      console.log(
        `[soak] cleanup setup/retire: ${SETUP_RETIRE_ROUNDS} rounds, ${Date.now() - t0} ms, baseline=${JSON.stringify(baseline)}`,
      );
    } finally {
      await s.dispose();
    }
  });

  it("view reload cycles leave all five classes untouched at baseline", async function () {
    const t0 = Date.now();
    const c = makeCounters();
    const s = await startSoakHarness([6, 6, 6], { instrument: instrument(c) });
    try {
      const baseline = baselineSnapshot(s, c);
      assert.equal(baseline.cards, 3);
      for (let i = 0; i < VIEW_RELOAD_CYCLES; i++) {
        s.harness.disposeView();
        s.harness.reResolve({ restored: true });
        for (const chatId of s.chatIds) await activateChat(s.harness, chatId);
        await assertRestored(s, c, baseline, `view reload cycle ${i}`);
      }
      console.log(`[soak] cleanup view reload: ${VIEW_RELOAD_CYCLES} cycles, ${Date.now() - t0} ms`);
    } finally {
      await s.dispose();
    }
  });

  it("reconnect loops re-spawn and re-close exactly — no accumulation in any class", async function () {
    const t0 = Date.now();
    const c = makeCounters();
    const s = await startSoakHarness([6, 6], { instrument: instrument(c) });
    try {
      const baseline = baselineSnapshot(s, c);
      for (let round = 0; round < RECONNECT_ROUNDS; round++) {
        for (const chatId of s.chatIds) {
          await s.harness.registry.get(chatId)!.chat.reconnect();
          await assertRestored(s, c, baseline, `reconnect round ${round} ${chatId}`);
        }
      }
      console.log(`[soak] cleanup reconnect: ${RECONNECT_ROUNDS} rounds × ${s.chatIds.length}, ${Date.now() - t0} ms`);
    } finally {
      await s.dispose();
    }
  });

  it("close-all empties the registry and shutdown honors the shared 3 s / 5 s policy", async function () {
    const t0 = Date.now();
    const c = makeCounters();
    const s = await startSoakHarness([6, 6, 6], { instrument: instrument(c) });
    try {
      const baseline = baselineSnapshot(s, c);
      assert.equal(baseline.cards, 3);
      for (const chatId of s.chatIds) await s.harness.registry.close(chatId);
      // Close-all restores the EMPTY set exactly: zero children, zero live
      // connections, zero resolvers, zero coordinator records, zero
      // watchdogs — nothing survives in any class.
      const empty = { children: 0, connections: 0, resolvers: 0, cards: 0, watchdogs: 0 };
      await assertRestored(s, c, empty, "close-all");
      assert.equal(s.harness.registry.all().length, 0, "registry empty after close-all");
      assert.equal(s.harness.panel.overview.snapshot().cards.length, 0, "coordinator records empty");

      // Shared lifecycle policy (src/connection/lifecycle.ts closed phase, src/host/
      // ownedRetirement.ts "shutdown" ordering, extension.ts 3 s budget +
      // CON-8 5 s kill escalation): shutdownAll(3000) resolves within the
      // budget, and every tree kill completes within the 5 s escalation.
      // Re-verified by measurement — nothing here modifies the policy.
      const c2 = makeCounters();
      const s2 = await startSoakHarness([6], { instrument: instrument(c2) });
      try {
        const shutdownStart = Date.now();
        await s2.harness.registry.shutdownAll(3000);
        const shutdownMs = Date.now() - shutdownStart;
        assert.ok(shutdownMs <= 3500, `shutdownAll respected the 3 s budget (${shutdownMs} ms)`);
        assert.equal(s2.harness.registry.all().length, 0);
        const deadline = Date.now() + 5000;
        while (liveChildCount() > 0 && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 25));
        }
        assert.equal(liveChildCount(), 0, "5 s escalation window cleared every tree kill");
        console.log(`[soak] cleanup shutdown: budget ${shutdownMs} ms, total ${Date.now() - t0} ms`);
      } finally {
        await s2.dispose();
      }
    } finally {
      await s.dispose();
    }
  });

  it("a mid-setup throw inside a loop iteration leaves zero live ChildProcess handles", async function () {
    const c = makeCounters();
    c.connectionThrows.add(2); // the NEXT registration (after the two baseline chats)
    const s = await startSoakHarness([6, 6], { instrument: instrument(c) });
    try {
      const baseline = baselineSnapshot(s, c);
      await startChat(s.harness);
      await waitFor(() => s.harness.log.some((line) =>
        line.includes("chatService: chat start failed: Error: cleanup-soak: mid-setup boom at chatIndex 2"),
      ) ? true : undefined, 10_000);
      assert.equal(c.spawns, 3, "failed iteration spawned a child");
      // Disposer discipline: retire every chat the failed iteration created.
      for (const entry of s.harness.registry.all()) {
        if (!s.chatIds.includes(entry.chatId)) await s.harness.registry.close(entry.chatId);
      }
      await assertRestored(s, c, baseline, "mid-setup-throw iteration");
      // The must-have backstop: zero ChildProcess handles with killed=false
      // beyond the baseline set (the failed spawn is gone, the two baseline
      // children remain exactly).
      await s.dispose();
      const deadline = Date.now() + 5000;
      while (liveChildCount() > 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.equal(liveChildCount(), 0, "no killed=false ChildProcess handle survives the failed iteration + dispose");
    } finally {
      await s.dispose();
    }
  });

  it("a setup-level throw rejects the harness and its disposer kills every child (zero live handles)", async function () {
    const c = makeCounters();
    c.connectionThrows.add(0); // the FIRST chat — startSoakHarness setup fails
    await assert.rejects(
      () => startSoakHarness([6, 6], { instrument: instrument(c) }),
      /stuck in|boom|chat/,
    );
    const deadline = Date.now() + 5000;
    while (liveChildCount() > 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(liveChildCount(), 0, "driver disposer left no live ChildProcess handle");
  });
});
