// Pure watchdog clock/configuration tests: fake monotonic clock + manual
// timer, never sleeps.
import assert from "node:assert";
import {
  createTurnWatchdog,
  DEFAULT_INACTIVITY_WARNING_SECONDS,
  normalizeInactivitySetting,
  type TurnHealth,
} from "../src/host/turnWatchdog.js";
import { manualPorts } from "./support/manualTimer.js";

describe("watchdog", () => {
  describe("pure clock transitions", () => {
    it("fires exactly one health change at the exact threshold and re-firing the timer is inert", () => {
      const ports = manualPorts(0);
      const health: TurnHealth[] = [];
      const wd = createTurnWatchdog(ports, (h) => health.push(h));
      wd.turnState({ generation: 1, turnToken: 1 }, { phase: "running", pending: 0 });
      ports.advance(299_000);
      assert.deepEqual(health, []);
      ports.advance(1_000); // exact threshold
      assert.equal(health.length, 1);
      assert.equal(health[0].state, "possibly-stalled");
      if (health[0].state === "possibly-stalled") {
        assert.equal(health[0].thresholdSeconds, DEFAULT_INACTIVITY_WARNING_SECONDS);
      }
      ports.advance(60_000); // nothing left scheduled — still exactly one change
      assert.equal(health.filter((h) => h.state === "possibly-stalled").length, 1);
    });

    it("WR-02: a threshold change for a still-stalled turn reaches subscribers", () => {
      const ports = manualPorts(0);
      const health: TurnHealth[] = [];
      const wd = createTurnWatchdog(ports, (h) => health.push(h));
      wd.configure({ state: "enabled", thresholdSeconds: 10 });
      wd.turnState({ generation: 1, turnToken: 1 }, { phase: "running", pending: 0 });
      ports.advance(12_000); // stalled at 10s
      assert.equal(health.length, 1);

      // Still stalled, but the detail (thresholdSeconds) changed — subscribers
      // must see the new payload, not a silently refreshed internal detail.
      wd.configure({ state: "enabled", thresholdSeconds: 5 });
      assert.equal(health.length, 2);
      assert.deepEqual(health[1], { state: "possibly-stalled", thresholdSeconds: 5, secondsSinceProgress: 12 });

      // Identical detail — still suppressed.
      wd.configure({ state: "enabled", thresholdSeconds: 5 });
      assert.equal(health.length, 2);
    });

    it("meaningful progress just before expiry resets the eligible budget", () => {
      const ports = manualPorts(0);
      const health: TurnHealth[] = [];
      const wd = createTurnWatchdog(ports, (h) => health.push(h));
      wd.turnState({ generation: 1, turnToken: 1 }, { phase: "running", pending: 0 });
      ports.advance(299_000);
      wd.progress({ generation: 1, turnToken: 1 }, { kind: "message", key: "m1", value: "\"x\"" });
      ports.advance(299_000);
      assert.deepEqual(health, []);
      ports.advance(1_000);
      assert.equal(health.length, 1);
    });

    it("forced old timer callbacks are inert after settle, retire and disposal", () => {
      const ports = manualPorts(0);
      const health: TurnHealth[] = [];
      const wd = createTurnWatchdog(ports, (h) => health.push(h));
      wd.turnState({ generation: 1, turnToken: 1 }, { phase: "running", pending: 0 });
      const before = ports.scheduled.length;
      assert.ok(before > 0);
      wd.settle();
      ports.fire(); // forced stale callback
      assert.deepEqual(health, []);

      wd.turnState({ generation: 1, turnToken: 2 }, { phase: "running", pending: 0 });
      wd.retire();
      ports.fire();
      assert.deepEqual(health, []);

      wd.turnState({ generation: 2, turnToken: 3 }, { phase: "running", pending: 0 });
      wd.dispose();
      ports.fire();
      ports.advance(DEFAULT_INACTIVITY_WARNING_SECONDS * 1000);
      assert.deepEqual(health, []);
    });

    it("excluded waits stop the clock, clear the warning and resume the remaining budget", () => {
      const ports = manualPorts(0);
      const health: TurnHealth[] = [];
      const wd = createTurnWatchdog(ports, (h) => health.push(h));
      wd.turnState({ generation: 1, turnToken: 1 }, { phase: "running", pending: 0 });
      ports.advance(200_000);
      wd.turnState({ generation: 1, turnToken: 1 }, { phase: "waiting", pending: 1 }); // user input
      assert.deepEqual(health, []);
      ports.advance(10 * 60_000); // excluded time never accrues
      ports.fire();
      assert.deepEqual(health, []);
      wd.turnState({ generation: 1, turnToken: 1 }, { phase: "running", pending: 0 }); // resume
      ports.advance(99_000);
      assert.deepEqual(health, []);
      ports.advance(1_000); // only the remaining 100s of eligible budget
      assert.equal(health.length, 1);
      assert.equal(health[0].state, "possibly-stalled");
      // An excluded wait clears a visible warning.
      wd.turnState({ generation: 1, turnToken: 1 }, { phase: "waiting", pending: 1 });
      assert.equal(health[health.length - 1].state, "healthy");
    });

    it("cancelRequested with no pending input stays eligible; with pending input it is excluded", () => {
      const ports = manualPorts(0);
      const health: TurnHealth[] = [];
      const wd = createTurnWatchdog(ports, (h) => health.push(h));
      wd.turnState({ generation: 1, turnToken: 1 }, { phase: "cancelRequested", pending: 0 });
      ports.advance(DEFAULT_INACTIVITY_WARNING_SECONDS * 1000);
      assert.equal(health.length, 1);
      wd.progress({ generation: 1, turnToken: 1 }, { kind: "message", key: "m", value: "1" });
      wd.turnState({ generation: 1, turnToken: 1 }, { phase: "cancelRequested", pending: 2 });
      ports.advance(10 * 60_000);
      ports.fire();
      assert.equal(health.filter((h) => h.state === "possibly-stalled").length, 1); // unchanged
    });

    it("a foreign generation cannot replace the armed generation's descendant wait", () => {
      const ports = manualPorts(0);
      const health: TurnHealth[] = [];
      const wd = createTurnWatchdog(ports, (h) => health.push(h));
      const id = { generation: 1, turnToken: 1 };
      wd.turnState(id, { phase: "running", pending: 0 });
      ports.advance(200_000);
      wd.descendantWait(id, true); // armed generation paused for a descendant
      ports.advance(600_000);
      assert.deepEqual(health.filter((h) => h.state === "possibly-stalled"), []);

      const foreign = { generation: 2 };
      wd.descendantWait(foreign, false); // must not unpause generation 1
      ports.advance(300_000);
      assert.deepEqual(health.filter((h) => h.state === "possibly-stalled"), [], "a foreign false is inert");

      wd.descendantWait(foreign, true); // must not overwrite the armed fact either
      ports.advance(300_000);
      assert.deepEqual(health.filter((h) => h.state === "possibly-stalled"), [], "a foreign true is inert");

      // The armed generation resumes with its remaining 100s budget.
      wd.descendantWait(id, false);
      ports.advance(99_000);
      assert.deepEqual(health.filter((h) => h.state === "possibly-stalled"), []);
      ports.advance(1_000);
      assert.equal(health.filter((h) => h.state === "possibly-stalled").length, 1);
    });

    it("the descendant wait survives settle but dies with retire and dispose", () => {
      const id = { generation: 1, turnToken: 1 };
      const ports = manualPorts(0);
      const health: TurnHealth[] = [];
      const wd = createTurnWatchdog(ports, (h) => health.push(h));
      wd.descendantWait(id, true);
      wd.turnState(id, { phase: "running", pending: 0 });
      wd.settle();
      // Re-armed in the SAME generation: still waiting.
      wd.turnState({ generation: 1, turnToken: 2 }, { phase: "running", pending: 0 });
      ports.advance(10 * 60_000);
      assert.deepEqual(health, [], "settlement keeps the waiting fact");
      wd.descendantWait({ generation: 1 }, false);
      ports.advance(DEFAULT_INACTIVITY_WARNING_SECONDS * 1000);
      assert.equal(health.filter((h) => h.state === "possibly-stalled").length, 1);

      // retire() clears it: a re-armed turn in the same generation accrues.
      const retirePorts = manualPorts(0);
      const retireHealth: TurnHealth[] = [];
      const retired = createTurnWatchdog(retirePorts, (h) => retireHealth.push(h));
      retired.descendantWait(id, true);
      retired.retire();
      retired.turnState({ generation: 1, turnToken: 2 }, { phase: "running", pending: 0 });
      retirePorts.advance(DEFAULT_INACTIVITY_WARNING_SECONDS * 1000);
      assert.equal(retireHealth.filter((h) => h.state === "possibly-stalled").length, 1);

      // dispose() clears it too.
      const disposePorts = manualPorts(0);
      const disposeHealth: TurnHealth[] = [];
      const disposed = createTurnWatchdog(disposePorts, (h) => disposeHealth.push(h));
      disposed.descendantWait(id, true);
      disposed.dispose();
      disposePorts.advance(10 * 60_000);
      assert.deepEqual(disposeHealth, []);
    });

    it("duplicate no-op status/usage is not progress; changed values are", () => {
      const ports = manualPorts(0);
      const health: TurnHealth[] = [];
      const wd = createTurnWatchdog(ports, (h) => health.push(h));
      wd.turnState({ generation: 1, turnToken: 1 }, { phase: "running", pending: 0 });
      ports.advance(299_000);
      wd.progress({ generation: 1, turnToken: 1 }, { kind: "usage", key: "usage", value: "{\"used\":1}" });
      ports.advance(150_000);
      wd.progress({ generation: 1, turnToken: 1 }, { kind: "usage", key: "usage", value: "{\"used\":1}" }); // duplicate
      ports.advance(1_000); // 151s since real progress — no reset happened, but under threshold
      assert.deepEqual(health, []);
      ports.advance(149_000); // 300s since the reset → stalled
      assert.equal(health.filter((h) => h.state === "possibly-stalled").length, 1);
      // A changed value IS progress and clears the warning:
      wd.progress({ generation: 1, turnToken: 1 }, { kind: "usage", key: "usage", value: "{\"used\":2}" });
      assert.equal(health[health.length - 1].state, "healthy");
      // A duplicate TOOL status must NOT reset:
      wd.progress({ generation: 1, turnToken: 1 }, { kind: "tool", key: "t1", value: "running|" });
      ports.advance(299_000);
      wd.progress({ generation: 1, turnToken: 1 }, { kind: "tool", key: "t1", value: "running|" });
      ports.advance(1_000);
      assert.equal(health.filter((h) => h.state === "possibly-stalled").length, 2);
    });

    it("threshold changes recompute against eligible elapsed; disable clears immediately", () => {
      const ports = manualPorts(0);
      const health: TurnHealth[] = [];
      const wd = createTurnWatchdog(ports, (h) => health.push(h));
      wd.turnState({ generation: 1, turnToken: 1 }, { phase: "running", pending: 0 });
      ports.advance(100_000);
      wd.configure({ state: "enabled", thresholdSeconds: 90 }); // elapsed already exceeds
      assert.equal(health.length, 1);
      assert.equal(health[0].state, "possibly-stalled");
      if (health[0].state === "possibly-stalled") assert.equal(health[0].thresholdSeconds, 90);
      wd.configure({ state: "enabled", thresholdSeconds: 600 });
      assert.equal(health[health.length - 1].state, "healthy");
      ports.advance(499_000); // 599s elapsed — still under the 600s threshold
      assert.equal(health.filter((h) => h.state === "possibly-stalled").length, 1);
      ports.advance(1_000);
      assert.equal(health.filter((h) => h.state === "possibly-stalled").length, 2);
      wd.configure({ state: "disabled" });
      assert.equal(health[health.length - 1].state, "healthy");
      ports.fire();
      assert.equal(health.filter((h) => h.state === "possibly-stalled").length, 2); // no timer left to fire
    });

    it("two owners are fully independent (separate instances, separate clocks)", () => {
      const a = manualPorts(0);
      const b = manualPorts(0);
      const ha: TurnHealth[] = [];
      const hb: TurnHealth[] = [];
      const wa = createTurnWatchdog(a, (h) => ha.push(h));
      const wb = createTurnWatchdog(b, (h) => hb.push(h));
      wa.turnState({ generation: 1, turnToken: 1 }, { phase: "running", pending: 0 });
      wb.turnState({ generation: 7, turnToken: 1 }, { phase: "running", pending: 0 });
      b.advance(299_000);
      wb.progress({ generation: 7, turnToken: 1 }, { kind: "message", key: "m", value: "1" });
      a.advance(DEFAULT_INACTIVITY_WARNING_SECONDS * 1000);
      assert.equal(ha.length, 1);
      assert.deepEqual(hb, []);
      b.advance(299_000); // b was reset by its own progress; a's stall changed nothing
      assert.equal(hb.filter((h) => h.state === "possibly-stalled").length, 0);
    });
  });


  describe("announcement progress (32-03, C-2)", () => {
    const identity = { generation: 1, turnToken: 1 };
    const announcement = (value: string, key = "c1") =>
      ({ kind: "announcement" as const, key, value });
    const stalled = (health: TurnHealth[]) => health.filter((h) => h.state === "possibly-stalled").length;

    it("an identical signature repeated after settle and re-arm in the same generation does not reset", () => {
      const ports = manualPorts(0);
      const health: TurnHealth[] = [];
      const wd = createTurnWatchdog(ports, (h) => health.push(h));
      wd.turnState(identity, { phase: "running", pending: 0 });
      ports.advance(50_000);
      wd.progress(identity, announcement("sig-1"));

      wd.settle();
      wd.turnState(identity, { phase: "running", pending: 0 }); // re-arm
      ports.advance(299_000); // fresh budget since the re-arm
      wd.progress(identity, announcement("sig-1")); // memory outlives the turn
      ports.advance(1_000); // 300s since the re-arm
      assert.equal(stalled(health), 1);
    });

    it("retire() clears the announcement memory, so the same signature resets a new turn", () => {
      const ports = manualPorts(0);
      const health: TurnHealth[] = [];
      const wd = createTurnWatchdog(ports, (h) => health.push(h));
      wd.turnState(identity, { phase: "running", pending: 0 });
      ports.advance(10_000);
      wd.progress(identity, announcement("sig-1"));

      wd.retire();
      const next = { generation: 2, turnToken: 2 };
      wd.turnState(next, { phase: "running", pending: 0 });
      ports.advance(250_000);
      wd.progress(next, announcement("sig-1")); // same key+value, fresh generation
      ports.advance(299_000);
      assert.equal(stalled(health), 0, "the same signature resets after retirement");
      ports.advance(1_000);
      assert.equal(stalled(health), 1);
    });

    it("dispose() clears the memory and makes later announcements inert", () => {
      const ports = manualPorts(0);
      const health: TurnHealth[] = [];
      const wd = createTurnWatchdog(ports, (h) => health.push(h));
      wd.turnState(identity, { phase: "running", pending: 0 });
      ports.advance(250_000);
      wd.progress(identity, announcement("sig-1"));

      wd.dispose();
      const published = health.length;
      wd.progress(identity, announcement("sig-2")); // changed signature, inert
      ports.advance(DEFAULT_INACTIVITY_WARNING_SECONDS * 2000);
      assert.equal(health.length, published);
      assert.equal(wd.health().state, "healthy");
      assert.deepEqual(ports.scheduled, []);
    });
  });


  describe("configuration boundary", () => {
    it("defaults to 300s, maps 0 to explicit disabled, rejects nonfinite/negative with a diagnostic", () => {
      const def = normalizeInactivitySetting(undefined);
      assert.deepEqual(def.policy, { state: "enabled", thresholdSeconds: 300 });
      assert.equal(def.source, "default");

      const zero = normalizeInactivitySetting(0);
      assert.deepEqual(zero.policy, { state: "disabled" });
      assert.equal(zero.source, "disabled-by-setting");

      for (const bad of [-1, -0.5, Number.NaN, Number.POSITIVE_INFINITY, "300"]) {
        const res = normalizeInactivitySetting(bad);
        assert.deepEqual(res.policy, { state: "enabled", thresholdSeconds: 300 });
        assert.equal(res.source, "fallback");
        assert.ok(res.diagnostic && res.diagnostic.includes("schaltpult.inactivityWarningSeconds"));
      }


      const custom = normalizeInactivitySetting(120);
      assert.deepEqual(custom.policy, { state: "enabled", thresholdSeconds: 120 });
      assert.equal(custom.source, "configured");
      assert.equal(custom.diagnostic, undefined);
    });
  });
});
