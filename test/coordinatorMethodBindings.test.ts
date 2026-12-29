// The history coordinator and the turn watchdog expose their returned
// methods as plain functions: a destructured method must work without `this`.

import assert from "node:assert/strict";
import { createHistoryDiscoveryCoordinator } from "../src/host/historyDiscoveryCoordinator.js";
import { createTurnWatchdog } from "../src/host/turnWatchdog.js";
import { manualPorts } from "./support/manualTimer.js";
import { noopLog } from "../src/util/log.js";

describe("history coordinator method bindings", () => {
  it("destructured actions keep working without the returned object as `this`", async () => {
    let loadMore = 0;
    let retryAfterAuth = 0;
    const coord = createHistoryDiscoveryCoordinator({
      readSetting: () => "/ws",
      workspaceFolderPaths: () => ["/ws"],
      catalog: () => [{ name: "mock", agentDefinition: { command: "agent" } }],
      sessionListCapable: () => true,
      listing: {
        expand: () => Promise.resolve({ status: "ok", rows: [], nextCursor: null }),
        loadMore: async () => {
          loadMore += 1;
          return { status: "cancelled" as const };
        },
        closeBranch: () => {},
        retryAfterAuth: async () => {
          retryAfterAuth += 1;
          return { status: "cancelled" as const };
        },
        authenticate: async () => {},
        authMethods: () => [{ type: "agent", id: "m", name: "Method" }],
      },
      reconcile: () => {},
      hasLocalEntry: () => false,
      openSessionIds: () => [],
      refreshTree: () => {},
      log: noopLog,
    });
    coord.expandAgent("mock");

    const { loadMoreAction, authenticateAction, authMethodsFor } = coord;
    loadMoreAction("mock", "/ws");
    await authenticateAction("mock", "/ws");
    assert.equal(loadMore, 1);
    assert.equal(retryAfterAuth, 1);
    assert.deepEqual(authMethodsFor("mock", "/ws"), [{ type: "agent", id: "m", name: "Method" }]);
    assert.equal(authMethodsFor("mock", "/elsewhere").length, 0, "the current-target gate still applies");
  });
});

describe("turn watchdog method bindings", () => {
  it("destructured settle and retire work without `this`", () => {
    const ports = manualPorts();
    const health: string[] = [];
    const watchdog = createTurnWatchdog(ports, (entry) => health.push(entry.state));
    const { turnState, settle, retire, health: currentHealth, configure } = watchdog;
    const identity = { generation: 1, turnToken: 1 };
    configure({ state: "enabled", thresholdSeconds: 1 });
    turnState(identity, { phase: "running", pending: 0 });
    ports.advance(500);
    assert.deepEqual(currentHealth(), { state: "healthy" });

    settle();
    ports.advance(1000);
    assert.deepEqual(currentHealth(), { state: "healthy" }, "a settled turn never stalls");
    assert.deepEqual(health, []);

    turnState(identity, { phase: "running", pending: 0 });
    ports.advance(1000);
    assert.deepEqual(currentHealth().state, "possibly-stalled");
    retire();
    assert.deepEqual(currentHealth(), { state: "healthy" }, "retire settles through the local function");
  });
});
