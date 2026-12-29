// History discovery coordinator — how a branch that already carries listing
// intent (expanded, or explicitly consented) gains its listing when the gate
// that held it back opens: a consent grant lists the agent (onConsentGranted),
// and the initialize that first delivers capabilities lists an expanded branch
// only when no listing owns its current target (ensureListing). Pure
// coordinator: the discovery service is a recording stub.

import assert from "node:assert/strict";
import { createHistoryDiscoveryCoordinator } from "../src/host/historyDiscoveryCoordinator.js";
import { launchIdentityOf, type DiscoveryTarget } from "../src/discovery/discoveryIdentity.js";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";
import { noopLog } from "../src/util/log.js";


const definition = (command: string, args: string[] = []): AgentDefinition => ({ command, args });

function fixture(opts: { capable?: boolean } = {}) {
  let agentDefinition = definition("agent");
  let capable = opts.capable ?? true;
  let folders: string[] = ["/ws"];
  let refreshes = 0;
  const targets: DiscoveryTarget[] = [];
  const reconciled: string[][] = [];
  let open: string[] = [];
  const coord = createHistoryDiscoveryCoordinator({
    readSetting: () => undefined,
    workspaceFolderPaths: () => folders,
    catalog: () => [{ name: "mock", agentDefinition }],
    sessionListCapable: () => capable,
    listing: {
      expand: (target) => {
        targets.push(target);
        return Promise.resolve({ status: "ok", rows: [], nextCursor: null });
      },
      loadMore: async () => ({ status: "cancelled" as const }),
      closeBranch: () => {},
      retryAfterAuth: async () => ({ status: "cancelled" as const }),
      authenticate: async () => {},
      authMethods: () => [],
    },
    reconcile: (input) => { reconciled.push(input.sessions.map(session => session.sessionId)); },
    hasLocalEntry: () => false,
    openSessionIds: () => open,
    refreshTree: () => {
      refreshes += 1;
    },
    log: noopLog,
  });
  return {
    coord,
    targets,
    reconciled,
    setOpen(value: string[]) {
      open = value;
    },
    refreshCount: () => refreshes,
    setCapable(value: boolean) {
      capable = value;
    },
    setDefinition(value: AgentDefinition) {
      agentDefinition = value;
    },
    setFolders(value: string[]) {
      folders = value;
    },
    /** The latest listing answers a clean, empty first page and completes. */
    settle() {
      const target = targets[targets.length - 1];
      assert.ok(target, "a listing was started");
      coord.handleEvent(target, { type: "page", rows: [], nextCursor: null, restart: true });
      coord.handleEvent(target, { type: "complete", rows: [] });
    },
  };
}

describe("history discovery coordinator: onConsentGranted", () => {
  it("starts the listing the consent gate held back, once, and re-renders the tree", () => {
    const f = fixture({ capable: false });
    f.coord.expandAgent("mock");
    assert.equal(f.targets.length, 0, "not capable: the expand intent is held back");
    const before = f.refreshCount();

    f.setCapable(true);
    f.coord.onConsentGranted("mock");
    assert.equal(f.targets.length, 1);
    assert.equal(f.targets[0]!.agentName, "mock");
    assert.ok(f.refreshCount() > before, "the seeded loading state reaches the tree");
  });

  it("respects the capability gate: nothing starts while the capabilities are unknown", () => {
    const f = fixture({ capable: false });
    f.coord.onConsentGranted("mock");
    assert.deepEqual(f.targets, []);
    assert.deepEqual(f.coord.snapshotListings(), {}, "no slot is seeded for refused work");
  });

  it("after a definition change revoked the listing, the grant re-lists under the NEW launch identity", () => {
    const f = fixture();
    f.coord.expandAgent("mock");
    f.setDefinition(definition("agent", ["-v"]));
    f.setCapable(false); // the old consent no longer matches the new definition
    f.coord.onCatalogChanged();
    assert.equal(f.targets.length, 1, "no listing under stale consent");
    assert.equal(f.coord.snapshotListings().mock, undefined, "the stale slot was revoked");

    f.setCapable(true); // the grant for the new definition landed
    f.coord.onConsentGranted("mock");
    assert.equal(f.targets.length, 2);
    assert.notEqual(f.targets[1]!.launchIdentity, f.targets[0]!.launchIdentity);
    assert.equal(f.coord.snapshotListings().mock?.launchIdentity, f.targets[1]!.launchIdentity);
  });
});

describe("history discovery coordinator: ensureListing", () => {
  it("starts a listing only when none owns the current target", () => {
    const f = fixture({ capable: false });
    f.coord.expandAgent("mock");
    f.coord.ensureListing("mock");
    assert.equal(f.targets.length, 0, "the capability gate still refuses");

    f.setCapable(true);
    f.coord.ensureListing("mock");
    assert.equal(f.targets.length, 1, "no owner yet → the listing starts");
    f.settle();
    assert.equal(f.coord.snapshotListings().mock?.state.status, "empty");

    f.coord.ensureListing("mock");
    assert.equal(f.targets.length, 1, "a settled listing owns the target → no re-list");
  });

  it("leaves an in-flight listing alone (single branch, no second expand)", () => {
    const f = fixture({ capable: false });
    f.setCapable(true);
    f.coord.ensureListing("mock");
    f.coord.ensureListing("mock");
    assert.equal(f.targets.length, 1);
  });

  it("never re-runs an errored listing — Retry stays the explicit path", () => {
    const f = fixture();
    f.coord.expandAgent("mock");
    f.coord.handleEvent(f.targets[0]!, { type: "error", error: new Error("boom"), authRequired: false });
    f.coord.ensureListing("mock");
    assert.equal(f.targets.length, 1);
    assert.equal(f.coord.snapshotListings().mock?.state.status, "error");
  });

  it("replaces a slot that no longer owns the current target (stale agent definition)", () => {
    const f = fixture();
    f.coord.expandAgent("mock");
    f.settle();
    f.setDefinition(definition("agent", ["--other"]));
    f.coord.ensureListing("mock");
    assert.equal(f.targets.length, 2, "the stale slot is replaced under the new identity");
    assert.equal(f.targets[1]!.launchIdentity, launchIdentityOf(definition("agent", ["--other"])));
  });

  it("starts nothing without a resolvable history folder", () => {
    const f = fixture();
    f.setFolders(["/multi-1", "/multi-2"]);
    f.coord.ensureListing("mock");
    assert.deepEqual(f.targets, []);
  });
});

describe("history discovery coordinator: catalog removal", () => {
  it("closes the removed agent's listing and clears its slot and in-flight marking; re-adding starts clean", () => {
    const closed: Array<{ agentName: string; cwd: string }> = [];
    const targets: DiscoveryTarget[] = [];
    let catalog = [{ name: "a", agentDefinition: definition("x") }];
    const coord = createHistoryDiscoveryCoordinator({
      readSetting: () => undefined,
      workspaceFolderPaths: () => ["/ws"],
      catalog: () => catalog,
      sessionListCapable: () => true,
      listing: {
        expand: (target) => {
          targets.push(target);
          return Promise.resolve({ status: "ok", rows: [], nextCursor: null });
        },
        loadMore: async () => ({ status: "cancelled" as const }),
        closeBranch: (agentName, cwd) => { closed.push({ agentName, cwd }); },
        retryAfterAuth: async () => ({ status: "cancelled" as const }),
        authenticate: async () => {},
        authMethods: () => [],
      },
      reconcile: () => {},
      hasLocalEntry: () => false,
      openSessionIds: () => [],
      refreshTree: () => {},
      log: noopLog,
    });
    coord.expandAgent("a");
    assert.ok(coord.snapshotListings().a, "the listing slot exists");
    coord.handleEvent(targets[0]!, { type: "start" });
    assert.equal(coord.refreshingSnapshot().a, true, "in-flight work is marked");

    catalog = [];
    coord.onCatalogChanged();
    assert.deepEqual(closed, [{ agentName: "a", cwd: "/ws" }], "the listing process/branch is closed");
    assert.equal(coord.snapshotListings().a, undefined, "the slot is gone");
    assert.equal(coord.refreshingSnapshot().a, undefined, "the in-flight marker is gone");

    catalog = [{ name: "a", agentDefinition: definition("x") }];
    coord.onCatalogChanged();
    assert.equal(targets.length, 2, "re-adding starts a fresh listing");
    assert.equal(coord.snapshotListings().a?.launchIdentity, targets[1]!.launchIdentity);
  });
});

describe("history discovery coordinator: deleted and open sessions", () => {
  const row = (sessionId: string) => ({ sessionId, cwd: "/ws", title: undefined, lastActiveAt: undefined });
  const shown = (f: ReturnType<typeof fixture>) => f.coord.snapshotListings().mock?.state.rows.map(entry => entry.sessionId);

  it("keeps a deleted session away when an older listing still delivers it", () => {
    const f = fixture();
    f.coord.expandAgent("mock");
    const target = f.targets[0]!;
    f.coord.handleEvent(target, { type: "start" });
    f.coord.handleEvent(target, { type: "page", rows: [row("a"), row("gone")], nextCursor: "2", restart: true });
    f.coord.dropSession("mock", "gone");
    assert.deepEqual(shown(f), ["a"]);
    f.coord.handleEvent(target, { type: "page", rows: [row("gone"), row("b")], nextCursor: null, restart: false });
    assert.deepEqual(shown(f), ["a", "b"]);

    // The next listing keeps the known rows until its own answer, which counts.
    f.coord.handleEvent(target, { type: "start" });
    assert.deepEqual(shown(f), ["a", "b"]);
    f.coord.handleEvent(target, { type: "page", rows: [row("gone")], nextCursor: null, restart: true });
    assert.deepEqual(shown(f), ["gone"]);
  });

  it("keeps the local entry of an open chat that a finished listing does not name", () => {
    const f = fixture();
    f.coord.expandAgent("mock");
    f.setOpen(["just-started"]);
    f.coord.handleEvent(f.targets[0]!, { type: "page", rows: [row("a")], nextCursor: null, restart: true });
    f.coord.handleEvent(f.targets[0]!, { type: "complete", rows: [] });
    assert.deepEqual(f.reconciled, [["a", "just-started"]]);
  });

  it("lists again after only an env value changed, and never holds the value", () => {
    const f = fixture();
    f.setDefinition({ ...definition("agent"), env: { API_KEY: "secret-one" } });
    f.coord.expandAgent("mock");
    f.setDefinition({ ...definition("agent"), env: { API_KEY: "secret-two" } });
    f.setCapable(false); // consent for the new definition is still missing
    f.coord.onCatalogChanged();
    assert.equal(f.coord.snapshotListings().mock, undefined, "the other account's sessions are gone");
    assert.doesNotMatch(f.targets[0]!.launchIdentity, /secret/);
  });
});

describe("history discovery coordinator: prototype-named agents", () => {
  it("snapshotListings keeps a __proto__-named agent as an own entry", () => {
    const targets: DiscoveryTarget[] = [];
    const coord = createHistoryDiscoveryCoordinator({
      readSetting: () => "/ws",
      workspaceFolderPaths: () => ["/ws"],
      catalog: () => [{ name: "__proto__", agentDefinition: definition("agent") }],
      sessionListCapable: () => true,
      listing: {
        expand: (target) => {
          targets.push(target);
          return Promise.resolve({ status: "ok", rows: [], nextCursor: null });
        },
        loadMore: async () => ({ status: "cancelled" as const }),
        closeBranch: () => {},
        retryAfterAuth: async () => ({ status: "cancelled" as const }),
        authenticate: async () => {},
        authMethods: () => [],
      },
      reconcile: () => {},
      hasLocalEntry: () => false,
      openSessionIds: () => [],
      refreshTree: () => {},
      log: noopLog,
    });
    coord.expandAgent("__proto__");
    assert.equal(targets.length, 1);
    const snapshot = coord.snapshotListings();
    assert.equal(Object.hasOwn(snapshot, "__proto__"), true, "own key, not a prototype mutation");
    assert.equal(Object.getPrototypeOf(snapshot), Object.prototype);
    assert.equal(snapshot["__proto__"]?.cwd, "/ws");
    assert.deepEqual(Object.keys(snapshot), ["__proto__"]);
  });
});

describe("history discovery coordinator: folder transitions (B06/A03)", () => {
  type Entry = { name: string; agentDefinition: AgentDefinition };
  function folderFixture(initial: { setting?: string; catalog?: Entry[] }) {
    let setting = initial.setting;
    let catalog = initial.catalog ?? [{ name: "mock", agentDefinition: definition("agent") }];
    const targets: DiscoveryTarget[] = [];
    const closed: Array<{ agentName: string; cwd: string }> = [];
    let refreshes = 0;
    const coord = createHistoryDiscoveryCoordinator({
      readSetting: () => setting,
      workspaceFolderPaths: () => [],
      catalog: () => catalog,
      sessionListCapable: () => true,
      listing: {
        expand: (target) => {
          targets.push(target);
          return Promise.resolve({ status: "ok", rows: [], nextCursor: null });
        },
        loadMore: async () => ({ status: "cancelled" as const }),
        closeBranch: (agentName, cwd) => { closed.push({ agentName, cwd }); },
        retryAfterAuth: async () => ({ status: "cancelled" as const }),
        authenticate: async () => {},
        authMethods: () => [],
      },
      reconcile: () => {},
      hasLocalEntry: () => false,
      openSessionIds: () => [],
      refreshTree: () => { refreshes += 1; },
      log: noopLog,
    });
    return {
      coord,
      targets,
      closed,
      refreshCount: () => refreshes,
      setSetting(next: string | undefined) { setting = next; },
      setCatalog(next: Entry[]) { catalog = next; },
    };
  }

  it("spawns nothing at creation and the very first setting change transitions from the creation folder", () => {
    const f = folderFixture({ setting: "/A" });
    assert.equal(f.targets.length, 0, "creation spawns nothing");
    assert.equal(f.refreshCount(), 0, "creation does not publish");
    assert.equal(f.coord.historyCwd(), "/A");

    f.setSetting("/B");
    assert.equal(f.coord.historyCwd(), "/B", "a read sees the current folder");
    f.coord.onSettingChanged();
    assert.deepEqual(f.closed, [{ agentName: "mock", cwd: "/A" }], "old folder branch closed");
    assert.equal(f.targets.length, 1);
    assert.equal(f.targets[0]!.cwd, "/B");
    assert.equal(f.targets[0]!.generation, 1, "generation bumped");
  });

  it("a settings edit changing agents and folder together closes the old branch and re-lists at the new generation", () => {
    const f = folderFixture({ setting: "/A", catalog: [{ name: "a", agentDefinition: definition("agent") }] });
    f.coord.expandAgent("a");
    assert.equal(f.targets.length, 1);
    assert.equal(f.targets[0]!.cwd, "/A");
    assert.equal(f.targets[0]!.generation, 0);
    assert.deepEqual(f.targets.map((t) => [t.cwd, t.generation]), [["/A", 0]]);

    // One settings edit: agents and folder change before either callback runs;
    // the extension runs onCatalogChanged() before onSettingChanged().
    f.setSetting("/B");
    f.setCatalog([
      { name: "a", agentDefinition: definition("agent") },
      { name: "b", agentDefinition: definition("agent") },
    ]);
    f.coord.onCatalogChanged();
    f.coord.onSettingChanged();

    assert.ok(f.closed.some((call) => call.cwd === "/A"), "old folder branch closed");
    const last = f.targets[f.targets.length - 1]!;
    assert.equal(last.cwd, "/B");
    assert.equal(last.generation, 1, "generation bumped for the moved folder");
    assert.deepEqual(
      f.targets.filter((t) => t.generation === 1).map((t) => t.agentName).sort(),
      ["a", "b"],
      "both catalog agents listed in the new folder at the new generation",
    );
  });
});
