// Extension-wiring configuration boundary: the manifest default matches host
// normalization and the extension's composition adapter wires live changes.
import assert from "node:assert";
import { readFileSync } from "node:fs";
import {
  DEFAULT_INACTIVITY_WARNING_SECONDS,
  normalizeInactivitySetting,
  type InactivityPolicy,
  type TurnHealth,
  type TurnWatchdog,
  type WatchdogPorts,
} from "../src/host/turnWatchdog.js";
import type { Log } from "../src/util/log.js";
import { manualPorts } from "./support/manualTimer.js";
import { sinkLog } from "./support/recordingLog.js";
import {
  EXTENSION_MODULE_PATTERNS,
  hostVscodeStub,
  loadCompiledExtension,
} from "./support/vscodeStub.js";

type WiringExtension = {
  activate(context: unknown): void;
  createInactivityWatchdogWiring(opts: {
    readSetting(): unknown;
    ports(): WatchdogPorts;
    log: Log;
  }): {
    policy(): InactivityPolicy;
    create(inputs: { onHealthChange(h: TurnHealth): void }): TurnWatchdog;
    refresh(): void;
    liveCount(): number;
    dispose(): void;
  };
};

/** Loads the compiled extension, then restores the pre-test extension module
 *  cache so the stub-bound modules never outlive the test. */
function withCompiledExtension<T>(api: Record<string, unknown>, body: (ext: WiringExtension) => T): T {
  const cache = require.cache as Record<string, NodeModule | undefined>;
  const snapshot = new Map<string, NodeModule | undefined>();
  for (const key of Object.keys(cache)) {
    if (EXTENSION_MODULE_PATTERNS.some((pattern) => pattern.test(key))) snapshot.set(key, cache[key]);
  }
  const isExtensionModule = (key: string): boolean => EXTENSION_MODULE_PATTERNS.some((pattern) => pattern.test(key));
  try {
    const ext = loadCompiledExtension<WiringExtension>({ api, context: {}, activate: false });
    return body(ext);
  } finally {
    for (const key of Object.keys(cache)) {
      if (isExtensionModule(key)) delete cache[key];
    }
    for (const [key, module] of snapshot) cache[key] = module;
  }
}

describe("watchdog", () => {
  describe("configuration boundary", () => {
    it("manifest default matches host normalization and the composition adapter wires live changes", () => {
      // Manifest parity: the contributed setting declares the SAME default the
      // host normalizer falls back to, is numeric and nonnegative.
      const manifest = JSON.parse(readFileSync(require.resolve("../../package.json"), "utf8")) as {
        contributes?: { configuration?: { properties?: Record<string, { type?: string; default?: unknown; minimum?: number }> } };
      };
      const prop = manifest.contributes?.configuration?.properties?.["schaltpult.inactivityWarningSeconds"];
      assert.ok(prop, "schaltpult.inactivityWarningSeconds must be contributed");
      assert.equal(prop.type, "number");
      assert.equal(prop.minimum, 0);
      assert.equal(prop.default, DEFAULT_INACTIVITY_WARNING_SECONDS);
      assert.deepEqual(
        normalizeInactivitySetting(prop.default).policy,
        { state: "enabled", thresholdSeconds: DEFAULT_INACTIVITY_WARNING_SECONDS },
      );

      // Config-adapter parity: the extension's composition wiring turns the
      // setting into policies and pushes live changes into every watchdog.
      withCompiledExtension(hostVscodeStub(), (ext) => {
        let raw: unknown = undefined;
        const diagnostics: string[] = [];
        const ports = manualPorts();
        const wiring = ext.createInactivityWatchdogWiring({
          readSetting: () => raw,
          ports: () => ports,
          log: sinkLog(l => diagnostics.push(l)),
        });
        assert.deepEqual(wiring.policy(), { state: "enabled", thresholdSeconds: 300 });

        const health: TurnHealth[] = [];
        const wd = wiring.create({ onHealthChange: (h) => health.push(h) });
        wd.turnState({ generation: 1, turnToken: 1 }, { phase: "running", pending: 0 });

        raw = 0; // explicit disabled — clears the pending timer immediately
        wiring.refresh();
        ports.advance(10 * 60_000);
        ports.fire();
        assert.deepEqual(health, []);

        raw = 5; // smaller live threshold — fresh budget counts from re-enable
        wiring.refresh();
        ports.advance(5_000);
        assert.equal(health.length, 1);
        assert.equal(health[0].state, "possibly-stalled");
        if (health[0].state === "possibly-stalled") assert.equal(health[0].thresholdSeconds, 5);

        raw = "bogus"; // malformed — documented default with a diagnostic
        wiring.refresh();
        assert.ok(diagnostics.some((d) => d.includes("schaltpult.inactivityWarningSeconds")));
        assert.equal(health[health.length - 1].state, "healthy");

        wiring.dispose(); // disposal removes timers; forced runs are inert
        ports.fire();
        assert.equal(wd.health().state, "healthy");

        // WR-01: a chat's watchdog leaves the live registry when it is
        // disposed — dead watchdogs are never reconfigured afterwards.
        const wdA = wiring.create({ onHealthChange: () => {} });
        const wdA2 = wiring.create({ onHealthChange: () => {} });
        assert.equal(wiring.liveCount(), 2); // wdA + wdA2 (wd left with the dispose above)
        wdA.dispose();
        assert.equal(wiring.liveCount(), 1);
        raw = 0; // refresh must not reconfigure the dead watchdog
        wiring.refresh();
        assert.equal(wiring.liveCount(), 1);
      });
    });
  });
});
