// 49-05: the pure browser reconnect state machine, driven only by injected
// clock/timer ports (D-05, UI-SPEC §7.1, §15 reconnect-timing backstop).

import assert from "node:assert/strict";
import { manualPorts, type ManualTimer } from "./support/manualTimer.js";
import { createReconnect, type ConnectionState } from "../src/webapp/reconnect.js";

type Harness = {
  machine: ReturnType<typeof createReconnect>;
  ports: ManualTimer;
  states: ConnectionState[];
  statuses: string[];
  connects: () => number;
  connectTimes: number[];
};

function harness(): Harness {
  const ports = manualPorts();
  const states: ConnectionState[] = [];
  const statuses: string[] = [];
  let connects = 0;
  const connectTimes: number[] = [];
  const machine = createReconnect({
    connect: () => {
      connects += 1;
      connectTimes.push(ports.clock.now());
    },
    ports,
    onConnection: (state) => states.push(state),
    onStatus: (text) => statuses.push(text),
  });
  return { machine, ports, states, statuses, connects: () => connects, connectTimes };
}

describe("49-05 reconnect state machine — one close → reconnect → install episode", () => {

  it("starts connecting and opens the first connection once", () => {
    const h = harness();
    h.machine.start();
    assert.equal(h.machine.state(), "connecting");
    assert.deepEqual(h.states, ["connecting"]);
    assert.equal(h.connects(), 1);
  });

  it("becomes live on install", () => {
    const h = harness();
    h.machine.start();
    h.machine.installed();
    assert.equal(h.machine.state(), "live");
    assert.deepEqual(h.states, ["connecting", "live"]);
  });

  it("enters reconnecting in the same call as a transient close and debounces the status", () => {
    const h = harness();
    h.machine.start();
    h.machine.installed();

    h.machine.closed(1006);
    assert.equal(h.machine.state(), "reconnecting");
    assert.deepEqual(h.states, ["connecting", "live", "reconnecting"]);
    assert.deepEqual(h.statuses, [], "no status in the close task");

    h.ports.advance(249);
    assert.deepEqual(h.statuses, [], "still silent at 249 ms");
    assert.equal(h.connects(), 1);

    h.ports.advance(1);
    assert.deepEqual(h.statuses, ["Reconnecting…"], "exactly one announcement at 250 ms");
    assert.equal(h.connects(), 2, "the retry connect fires at 250 ms");
  });

  it("clears the status silently when the base installs", () => {
    const h = harness();
    h.machine.start();
    h.machine.installed();
    h.machine.closed(1006);
    h.ports.advance(250);
    h.machine.installed();
    assert.equal(h.machine.state(), "live");
    assert.equal(h.states.at(-1), "live");
    assert.deepEqual(h.statuses, ["Reconnecting…", ""]);
  });

  it("shows nothing when the base installs before the 250 ms debounce", () => {
    const h = harness();
    h.machine.start();
    h.machine.installed();
    h.machine.closed(1006);
    h.ports.advance(100);
    h.machine.installed();
    assert.equal(h.machine.state(), "live");
    assert.deepEqual(h.statuses, []);
  });
});

describe("49-05 reconnect state machine — backoff, terminal states, disposal", () => {
  it("retries at cumulative 250/750/1750/3750/7750/11750 ms with one announcement", () => {
    const h = harness();
    h.machine.start();
    h.machine.installed();
    h.machine.closed(1006);

    const waits = [250, 500, 1000, 2000, 4000, 4000];
    for (const wait of waits) {
      h.ports.advance(wait);
      h.machine.closed(1006);
    }

    assert.deepEqual(h.connectTimes, [0, 250, 750, 1750, 3750, 7750, 11750]);
    assert.deepEqual(h.statuses, ["Reconnecting…"], "retries never rewrite the status");
  });

  it("resets the attempt index on install so the next episode starts at 250 ms", () => {
    const h = harness();
    h.machine.start();
    h.machine.installed();
    h.machine.closed(1006);
    h.ports.advance(250);
    h.machine.closed(1006);
    h.machine.installed();

    h.machine.closed(1006);
    assert.deepEqual([...h.ports.scheduled].sort((a, b) => a - b), [250, 250]);
  });

  it("stops at offline for an authorization close with no retry and no status", () => {
    const h = harness();
    h.machine.start();
    h.machine.installed();
    h.machine.closed(1008);
    assert.equal(h.machine.state(), "offline");
    assert.equal(h.states.at(-1), "offline");
    assert.deepEqual(h.ports.scheduled, []);
    assert.deepEqual(h.statuses, []);
    assert.equal(h.connects(), 1);
  });

  it("stops at offline when a close arrives before any base was installed", () => {
    const h = harness();
    h.machine.start();
    h.machine.closed(1006);
    assert.equal(h.machine.state(), "offline");
    assert.deepEqual(h.ports.scheduled, []);
    assert.equal(h.connects(), 1);
  });

  it("stays superseded and ignores every later close", () => {
    const h = harness();
    h.machine.start();
    h.machine.installed();
    h.machine.superseded();
    assert.equal(h.machine.state(), "superseded");
    h.machine.closed(1006);
    assert.equal(h.machine.state(), "superseded");
    assert.deepEqual(h.ports.scheduled, []);
    assert.deepEqual(h.statuses, []);
    assert.equal(h.connects(), 1);
  });

  it("stays stale and ignores every later close", () => {
    const h = harness();
    h.machine.start();
    h.machine.installed();
    h.machine.stale();
    assert.equal(h.machine.state(), "stale");
    h.machine.closed(1006);
    assert.equal(h.machine.state(), "stale");
    assert.deepEqual(h.ports.scheduled, []);
    assert.equal(h.connects(), 1);
  });

  it("cancels every pending timer on dispose", () => {
    const h = harness();
    h.machine.start();
    h.machine.installed();
    h.machine.closed(1006);
    h.machine.dispose();
    assert.deepEqual(h.ports.scheduled, []);
    h.ports.advance(10_000);
    assert.equal(h.connects(), 1, "a disposed machine never reconnects");
    assert.deepEqual(h.statuses, []);
  });
});

describe("49-05 reconnect state machine — probe coordination (WR-15)", () => {
  it("holds the armed retry while a probe runs and resumes it after an inconclusive answer", () => {
    const h = harness();
    h.machine.start();
    h.machine.installed();
    h.machine.closed(1006);
    // The close armed the 250 ms retry; the probe now holds it so no socket
    // N+1 can race the answer.
    h.machine.holdRetries();
    h.ports.advance(10_000);
    assert.equal(h.connects(), 1, "no retry runs while the probe holds it");
    h.machine.releaseRetries();
    h.ports.advance(249);
    assert.equal(h.connects(), 1, "the released retry keeps its 250 ms step");
    h.ports.advance(1);
    assert.equal(h.connects(), 2, "the held retry runs once the probe settles");
  });

  it("a held and released retry never skips a backoff step", () => {
    const h = harness();
    h.machine.start();
    h.machine.installed();
    let connects = 1;
    // WR-16: every probed close must still walk 250 → 500 → 1000 → 2000 → 4000.
    for (const delay of [250, 500, 1000, 2000, 4000, 4000]) {
      h.machine.closed(1006);
      h.machine.holdRetries();
      h.machine.releaseRetries();
      h.ports.advance(delay - 1);
      assert.equal(h.connects(), connects, `no retry ${delay - 1} ms into the ${delay} ms step`);
      h.ports.advance(1);
      connects += 1;
      assert.equal(h.connects(), connects, `the retry fires ${delay} ms after the release`);
    }
  });

  it("a newer socket close supersedes the held probe", () => {
    const h = harness();
    h.machine.start();
    h.machine.installed();
    h.machine.closed(1006);
    h.machine.holdRetries();
    h.machine.closed(1006);
    h.ports.advance(500);
    assert.equal(h.connects(), 2, "the newer close re-armed the backoff");
  });
});
