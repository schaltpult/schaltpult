// 44-03 (SET-02/SET-04, D-07): the shared inactivity wiring and the
// standalone server's per-project live application. Deterministic: injected
// clock + manual timer, never sleeps. Watchdog semantics stay observe-only.
import assert from "node:assert/strict";
import { createInactivityWatchdogWiring } from "../src/host/inactivityWiring.js";
import { createStandalonePorts } from "../src/server/standalonePorts.js";
import { resolveEffectiveSettings } from "../src/server/settings.js";
import { createTurnWatchdog, type TurnHealth } from "../src/host/turnWatchdog.js";
import { manualPorts } from "./support/manualTimer.js";
import { noopLog, type Log } from "../src/util/log.js";
const collectLog = (sink: (line: string) => void): Log => ({ error: sink, warn: sink, info: sink, debug: sink });

function startRunning(wd: { turnState(identity: { generation: number; turnToken: number }, turn: { phase: string; pending: number }): void }): void {
  wd.turnState({ generation: 1, turnToken: 1 }, { phase: "running", pending: 0 });
}

describe("inactivity wiring live refresh (SET-04, D-07)", () => {
  it("re-derives a changed threshold against preserved elapsed progress", () => {
    const ports = manualPorts();
    let raw: unknown = 300;
    const wiring = createInactivityWatchdogWiring({ readSetting: () => raw, ports: () => ports, log: noopLog });
    const health: TurnHealth[] = [];
    const wd = wiring.create({ onHealthChange: entry => health.push(entry) });
    startRunning(wd);

    ports.advance(200_000);
    assert.equal(health.length, 0, "200 s of a 300 s budget is healthy");

    // A larger threshold must not reset the elapsed 200 s (no fresh budget),
    // and must not produce a false immediate stall or clear.
    raw = 400;
    wiring.refresh();
    assert.equal(health.length, 0, "a threshold change publishes no false health flip");

    ports.advance(200_000); // 200 preserved + 200 new = the 400 s threshold
    assert.equal(health.length, 1);
    assert.deepEqual(health[0], { state: "possibly-stalled", thresholdSeconds: 400, secondsSinceProgress: 400 });
    wiring.dispose();
  });

  it("0 disables the watchdog and a later value resumes with a fresh budget", () => {
    const ports = manualPorts();
    let raw: unknown = 300;
    const wiring = createInactivityWatchdogWiring({ readSetting: () => raw, ports: () => ports, log: noopLog });
    const health: TurnHealth[] = [];
    const wd = wiring.create({ onHealthChange: entry => health.push(entry) });
    startRunning(wd);

    ports.advance(100_000);
    raw = 0;
    wiring.refresh();
    assert.equal(health.length, 0, "disabling never surfaces a stall");
    ports.advance(10 * 60_000);
    ports.fire();
    assert.equal(health.length, 0, "a disabled watchdog observes nothing");

    raw = 300;
    wiring.refresh();
    ports.advance(299_000);
    assert.equal(health.length, 0, "re-enable counts a fresh budget");
    ports.advance(1_000);
    assert.equal(health.length, 1);
    if (health[0].state === "possibly-stalled") assert.equal(health[0].thresholdSeconds, 300);
    wiring.dispose();
  });

  it("re-enabling after a disabled turn counts inactivity from the moment of re-enabling", () => {
    const ports = manualPorts();
    const health: TurnHealth[] = [];
    const wd = createTurnWatchdog(ports, entry => health.push(entry));
    startRunning(wd);
    wd.configure({ state: "disabled" });
    // A turn-state frame while disabled must not bank time against the next enable.
    wd.turnState({ generation: 1, turnToken: 1 }, { phase: "running", pending: 0 });
    ports.advance(400_000);
    wd.configure({ state: "enabled", thresholdSeconds: 300 });
    assert.equal(health.length, 0, "re-enabling never reports a retroactive stall");
    ports.advance(299_000);
    assert.equal(health.length, 0, "the fresh budget starts at re-enable");
    ports.advance(1_000);
    assert.equal(health.length, 1);
    if (health[0].state === "possibly-stalled") assert.equal(health[0].thresholdSeconds, 300);
    wd.dispose();
  });

  it("an invalid stored value falls back to 300 s with a diagnostic", () => {
    const ports = manualPorts();
    const logs: string[] = [];
    const wiring = createInactivityWatchdogWiring({ readSetting: () => "soon", ports: () => ports, log: collectLog(line => logs.push(line)) });
    const health: TurnHealth[] = [];
    const wd = wiring.create({ onHealthChange: entry => health.push(entry) });
    startRunning(wd);
    assert.match(logs.join("\n"), /schaltpult\.inactivityWarningSeconds/);

    ports.advance(299_000);
    assert.equal(health.length, 0, "the fallback budget is the documented 300 s");
    ports.advance(1_000);
    assert.equal(health.length, 1);
    if (health[0].state === "possibly-stalled") assert.equal(health[0].thresholdSeconds, 300);
    wiring.dispose();
  });
});

describe("standalone per-project inactivity wiring (SET-04)", () => {
  function source(global: { value?: number }, projects: Record<string, { value?: number }>) {
    return {
      effective(projectId: string) {
        const globalLayer = global.value === undefined ? {} : { inactivityWarningSeconds: global.value };
        const project = projects[projectId];
        const projectLayer = project?.value === undefined ? {} : { inactivityWarningSeconds: project.value };
        return resolveEffectiveSettings({ global: globalLayer, project: projectLayer });
      },
    };
  }

  it("a project override keeps its threshold when the global value changes", () => {
    const global = { value: 300 as number | undefined };
    const projects: Record<string, { value?: number }> = { p1: { value: 60 } };
    const ports = manualPorts();
    const standalone = createStandalonePorts({
      log: noopLog,
      clientVersion: "0.0.0-test",
      settings: source(global, projects),
      watchdogPorts: () => ports,
    });
    const deps = standalone.createHostDeps("agent", "p1");
    assert.ok(deps.createWatchdog, "the standalone aggregate must receive a live watchdog");
    const health: TurnHealth[] = [];
    const wd = deps.createWatchdog({ onHealthChange: entry => health.push(entry) });
    startRunning(wd);

    standalone.refreshInactivity("p1");
    ports.advance(60_000);
    assert.equal(health.length, 1);
    if (health[0].state === "possibly-stalled") assert.equal(health[0].thresholdSeconds, 60);

    // The global change is shielded by p1's own override: the refresh keeps 60.
    global.value = 900;
    standalone.refreshInactivity("p1");
    ports.advance(1_000_000);
    assert.equal(health.length, 1, "a shielded project never flips on a global change");
    const last = health[health.length - 1];
    if (last.state === "possibly-stalled") assert.equal(last.thresholdSeconds, 60);
  });

  it("an unwired project refresh is a no-op and a global change reaches it", () => {
    const global = { value: 300 as number | undefined };
    const ports = manualPorts();
    const standalone = createStandalonePorts({
      log: noopLog,
      clientVersion: "0.0.0-test",
      settings: source(global, {}),
      watchdogPorts: () => ports,
    });
    standalone.refreshInactivity("never-opened"); // no wiring: must not throw
    const deps = standalone.createHostDeps("agent", "p2");
    const health: TurnHealth[] = [];
    const wd = deps.createWatchdog!({ onHealthChange: entry => health.push(entry) });
    startRunning(wd);

    global.value = 900;
    standalone.refreshInactivity("p2");
    ports.advance(899_000);
    assert.equal(health.length, 0);
    ports.advance(1_000);
    assert.equal(health.length, 1);
    if (health[0].state === "possibly-stalled") assert.equal(health[0].thresholdSeconds, 900);
  });

  it("removing a project override re-derives the inherited global threshold", () => {
    const global = { value: 300 as number | undefined };
    const projects: Record<string, { value?: number }> = { p1: { value: 60 } };
    const ports = manualPorts();
    const standalone = createStandalonePorts({
      log: noopLog,
      clientVersion: "0.0.0-test",
      settings: source(global, projects),
      watchdogPorts: () => ports,
    });
    const health: TurnHealth[] = [];
    const wd = standalone.createHostDeps("agent", "p1").createWatchdog!({ onHealthChange: entry => health.push(entry) });
    startRunning(wd);
    ports.advance(30_000);
    assert.equal(health.length, 0);

    // The removal deletes the project entry; the next refresh inherits global.
    projects.p1 = {};
    standalone.refreshInactivity("p1");
    ports.advance(269_000); // 30 preserved + 269 = 299 s of the 300 s budget
    assert.equal(health.length, 0);
    ports.advance(1_000);
    assert.equal(health.length, 1);
    if (health[0].state === "possibly-stalled") assert.equal(health[0].thresholdSeconds, 300);
  });
});

describe("standalone durable approval setting (SET-02/SET-03)", () => {
  function source(global: Record<string, unknown>, project: Record<string, unknown>) {
    return { effective: () => resolveEffectiveSettings({ global, project }) };
  }

  function approvalSetting(global: Record<string, unknown>, project: Record<string, unknown>) {
    const standalone = createStandalonePorts({
      log: noopLog,
      clientVersion: "0.0.0-test",
      settings: source(global, project),
    });
    return standalone.createHostDeps("agent", "p1").autoApproveSetting?.();
  }

  it("carries the defining layer of a durable allowAll", () => {
    assert.deepEqual(approvalSetting({ autoApprovePermissions: "allowAll" }, {}), { mode: "allowAll", layer: "global" });
    assert.deepEqual(
      approvalSetting({ autoApprovePermissions: "allowAll" }, { autoApprovePermissions: "allowAll" }),
      { mode: "allowAll", layer: "project" },
    );
    assert.deepEqual(approvalSetting({}, {}), { mode: "ask" });
    assert.deepEqual(approvalSetting({ autoApprovePermissions: "ask" }, { autoApprovePermissions: "allowAll" }), { mode: "allowAll", layer: "project" });
  });
});
