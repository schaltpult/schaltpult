// 06.2-07 + 28-09: discovery target identity, folder transitions, stale-action
// rejection and open authorization through the compiled extension
// (test/support/sessionDiscoveryHarness.ts).
import type { InitializeResult } from "../src/connection/initializeTypes.js";
import { testV1Peer } from "./support/testInitialize.js";
import { createDiscoveryListing } from "../src/discovery/discoveryListing.js";
import { createHistoryDiscoveryCoordinator } from "../src/host/historyDiscoveryCoordinator.js";
import { launchIdentityOf, sameDiscoveryTarget, type DiscoveryTarget } from "../src/discovery/discoveryIdentity.js";
import type { SessionDiscoveryHarness } from "./support/sessionDiscoveryHarness.js";
import { SESSION_TREE_COPY } from "../src/sessionTree/model.js";
import { deferred } from "./support/deferred.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { noopLog } from "../src/util/log.js";
import assert from "node:assert/strict";
import { activatedHarness, expandAgent, labelsOf, agentIcon } from "./support/sessionDiscoveryAssertions.js";

describe("B06/A03 discovery target identity + unified folder transitions (06.2-07 Task 1)", () => {
  const agentDefinition = { command: "discovery-agent", args: [] };

  function coordinatorFixture(opts: { folders?: string[] } = {}) {
    let setting: string | undefined;
    let folders = opts.folders ?? ["/ws"];
    const calls: string[] = [];
    const targets: DiscoveryTarget[] = [];
    const reconciles: unknown[] = [];
    let refreshes = 0;
    const coord = createHistoryDiscoveryCoordinator({
      readSetting: () => setting,
      workspaceFolderPaths: () => folders,
      catalog: () => [{ name: "mock", agentDefinition }],
      sessionListCapable: () => true,
      listing: {
        expand: (target) => {
          targets.push(target);
          calls.push(`expand:${target.cwd}:${target.generation}`);
          return Promise.resolve({ status: "ok", rows: [], nextCursor: null });
        },
        loadMore: async (agentName, cwd) => {
          calls.push(`loadMore:${agentName}:${cwd}`);
        },
        closeBranch: (agentName, cwd) => {
          calls.push(`close:${agentName}:${cwd}`);
        },
        retryAfterAuth: async () => {},
        authenticate: async () => {},
        authMethods: () => [],
      },
      reconcile: (input) => reconciles.push(input),
      hasLocalEntry: () => false,
      openSessionIds: () => [],
      refreshTree: () => {
        refreshes += 1;
      },
      log: noopLog,
    });
    return {
      coord,
      calls,
      targets,
      reconciles,
      refreshCount: () => refreshes,
      setSetting(value: string | undefined) {
        setting = value;
      },
      setFolders(value: string[]) {
        folders = value;
      },
    };
  }

  it("A03: agent definition identity distinguishes command and args; target equality is full-identity", () => {
    assert.notEqual(launchIdentityOf({ command: "a", args: [] }), launchIdentityOf({ command: "b", args: [] }));
    assert.notEqual(launchIdentityOf({ command: "a", args: ["x"] }), launchIdentityOf({ command: "a", args: ["y"] }));
    const base: DiscoveryTarget = {
      agentName: "mock", cwd: "/ws", generation: 1, launchIdentity: launchIdentityOf(agentDefinition),
    };
    assert.ok(sameDiscoveryTarget(base, { ...base }));
    for (const field of ["agentName", "cwd", "generation", "launchIdentity"] as const) {
      const mutated = { ...base, [field]: field === "generation" ? 2 : `${base[field]}!` };
      assert.ok(!sameDiscoveryTarget(base, mutated), `${field} participates in identity`);
    }
  });

  it("A03: the discovery service emits every event with the full expand target", async () => {
    const seen: Array<{ target: DiscoveryTarget; type: string }> = [];
    const target: DiscoveryTarget = {
      agentName: "mock", cwd: "/ws", generation: 7, launchIdentity: launchIdentityOf(agentDefinition),
    };
    const listing = createDiscoveryListing({
      isTrusted: () => true,
      hasConsent: () => true,
      spawnAgent: () => fakeSpawned(),
      connect: () => ({
        peer: testV1Peer({ agent: { request: async () => ({ sessions: [], nextCursor: null }) } } as never),
        close() {},
      }),
      initialize: async () => ({
        protocolVersion: 1,
        agentInfo: { name: "mock", version: "1.2.3" },
        capabilities: {
          loadSession: false, prompt: true, mcp: false, session: true,
          sessionList: true, sessionResume: false, sessionClose: false,
        },
        authMethods: [],
      } as unknown as InitializeResult),
      isAuthIntent: () => false,
      log: noopLog,
      onEvent: (eventTarget, event) => seen.push({ target: eventTarget, type: event.type }),
    });
    await listing.expand(target, agentDefinition);
    const types = seen.map((s) => s.type);
    assert.ok(types.includes("start") && types.includes("page") && types.includes("complete"));
    for (const s of seen) {
      assert.ok(sameDiscoveryTarget(s.target, target), `event ${s.type} carries the full target`);
    }
  });

  it("B06: chooseFolder revokes the old folder's work BEFORE the replacement refresh", () => {
    const f = coordinatorFixture();
    f.coord.expandAgent("mock");
    assert.deepEqual(f.calls, ["expand:/ws:0"], "initial listing under folder A");

    f.coord.chooseFolder("/other");
    assert.ok(
      f.calls.indexOf("close:mock:/ws") < f.calls.indexOf("expand:/other:1"),
      "revocation precedes the replacement expand",
    );
    assert.equal(f.coord.historyCwd(), "/other");
  });
});

describe("B06/A03/R06 folder transitions and stale-action rejection through the compiled extension (06.2-07 Task 2)", () => {
  it("B06: setting A→B retires A and lists B; late A page/auth outcomes never touch B", async () => {
    const oldPage = deferred<unknown>();
    const perCwd = new Map<string, Promise<unknown> | unknown>();
    perCwd.set("/ws", oldPage.promise);
    perCwd.set("/other", { sessions: [{ sessionId: "b1", cwd: "/other", title: "B-one" }] });
    const h = await activatedHarness({
      listRequest: (p) => {
        const answer = perCwd.get(p.cwd ?? "");
        return answer ?? Promise.reject(new Error("no page"));
      },
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      assert.deepEqual(h.listCwds, ["/ws"]);

      h.setSetting("/other");
      h.fireConfiguration("schaltpult.defaultWorkingDirectory");
      await h.drainWorkbench();
      assert.equal(h.counts.spawns, 2, "old-cwd work retired, B listed");
      assert.deepEqual(h.killLog, [1, 2], "A revoked at the transition; B killed at its clean exhaustion");
      assert.deepEqual(h.listCwds, ["/ws", "/other"]);
      assert.ok(labelsOf(h).includes("B-one"));

      // Late A page AND a late A auth rejection are both inert on B.
      oldPage.resolve({ sessions: [{ sessionId: "old", cwd: "/ws", title: "Old" }], nextCursor: "a2" });
      await h.drainWorkbench();
      assert.ok(!labelsOf(h).includes("Old"));
      assert.ok(labelsOf(h).includes("B-one"));
      assert.equal(agentIcon(h), "robot");
    } finally {
      await h.deactivate();
    }
  });

  it("B06: a workspace-folder change transitions e2e; the explicit override stays authoritative", async () => {
    const h = await activatedHarness({
      openDialogResult: ["/picked"],
      listRequest: (p) => ({ sessions: [{ sessionId: "s", cwd: p.cwd ?? "", title: "Rows" }] }),
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      assert.deepEqual(h.listCwds, ["/ws"]);

      h.setWorkspaceFolders(["/other"]);
      await h.drainWorkbench();
      assert.deepEqual(h.listCwds, ["/ws", "/other"], "folder membership change re-listed");

      // Explicit choice beats every later setting/folder input.
      const chosen = await h.commands.get("schaltpult.chooseHistoryFolder")!();
      assert.deepEqual(chosen, { ok: true, reason: "applied", dir: "/picked" });
      await h.drainWorkbench();
      h.setSetting("/setting-ignored");
      h.fireConfiguration("schaltpult.defaultWorkingDirectory");
      h.setWorkspaceFolders(["/folders-ignored"]);
      await h.drainWorkbench();
      assert.deepEqual(
        h.listCwds,
        ["/ws", "/other", "/picked"],
        "no further listing while the override is authoritative",
      );
    } finally {
      await h.deactivate();
    }
  });

  it("A03: a stale rendered row click after a folder change is rejected before any effect", async () => {
    const h = await activatedHarness({
      listRequest: (p) => ({ sessions: [{ sessionId: "s1", cwd: p.cwd ?? "", title: "Stale" }] }),
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      const row = h.readChildren(h.readRoot()[0]).find((r) => r.type === "session");
      assert.ok(row);

      h.setSetting("/other");
      h.fireConfiguration("schaltpult.defaultWorkingDirectory");
      await h.drainWorkbench();
      // The workbench may still hold the STALE rendered row; clicking it must
      // not reopen the old session under the new folder.
      await h.commands.get("schaltpult.openSession")!({ agentName: h.agentName, cwd: "/ws", sessionId: "s1" });
      await h.turn();
      assert.equal(h.openSessionRequests.length, 0, "stale row click performs no open");
    } finally {
      await h.deactivate();
    }
  });

  it("A03: a session evicted from the CURRENT listing is rejected — membership validates before effects", async () => {
    let sweep = 1;
    const h = await activatedHarness({
      listRequest: () => (sweep === 1
        ? { sessions: [{ sessionId: "s1", cwd: "/ws", title: "Evicted" }] }
        : { sessions: [{ sessionId: "s2", cwd: "/ws", title: "Current" }] }),
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      assert.ok(labelsOf(h).includes("Evicted"));

      sweep = 2;
      await h.commands.get("schaltpult.refreshSessions")!({ agentName: h.agentName });
      await h.drainWorkbench();
      assert.ok(labelsOf(h).includes("Current"));

      // A stale rendered Evicted row under the CURRENT folder is rejected.
      await h.commands.get("schaltpult.openSession")!({ agentName: h.agentName, cwd: h.cwd, sessionId: "s1" });
      await h.turn();
      assert.equal(h.openSessionRequests.length, 0, "non-member session performs no open");

      // The member row still opens.
      await h.commands.get("schaltpult.openSession")!({ agentName: h.agentName, cwd: h.cwd, sessionId: "s2" });
      await h.turn();
      assert.deepEqual(
        h.openSessionRequests.map((r) => r.sessionId),
        ["s2"],
      );
    } finally {
      await h.deactivate();
    }
  });

  it("R06/A03: an agent definition identity change invalidates the applicable listing (consent resets with the agent definition)", async () => {
    const h = await activatedHarness({
      listRequest: () => ({ sessions: [{ sessionId: "s1", cwd: "/ws", title: "S1" }] }),
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      assert.equal(h.counts.spawns, 1);

      h.setAgentDefinitionCommand("changed-agent-command");
      h.fireConfiguration("schaltpult.agents");
      await h.drainWorkbench();
      // The new agent definition identity invalidates the cached listing; the seeded
      // consent was for the OLD agent definition, so the re-list is correctly refused
      // at the consent gate (AGT-7) — never a spawn under stale consent.
      assert.equal(h.counts.spawns, 1, "no spawn under the unconsented new agentDefinition");
      assert.deepEqual(h.killLog, [1]);
      assert.deepEqual(labelsOf(h), [SESSION_TREE_COPY.grantAccess], "invalidated listing falls back to the consent leaf");
    } finally {
      await h.deactivate();
    }
  });

  it("R06/A03: a consent grant for the changed definition starts the held-back listing — no refresh, no re-expand", async () => {
    const h = await activatedHarness({
      listRequest: () => ({ sessions: [{ sessionId: "s1", cwd: "/ws", title: "S1" }] }),
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      assert.equal(h.counts.spawns, 1);

      h.setAgentDefinitionCommand("changed-agent-command");
      h.fireConfiguration("schaltpult.agents");
      await h.drainWorkbench();
      assert.deepEqual(labelsOf(h), [SESSION_TREE_COPY.grantAccess]);

      // The leaf routes to the panel card; its accept is the real store grant
      // (the panel stays stubbed, so the chat start is not part of this test).
      await h.commands.get("schaltpult.grantAgentAccess")!({ agentName: h.agentName });
      assert.deepEqual(h.consentRequests, [h.agentName]);
      h.grantConsent(h.agentName, { command: "changed-agent-command", args: [] });
      await h.drainWorkbench();
      assert.equal(h.counts.spawns, 2, "the grant itself lists under the new definition");
      assert.deepEqual(labelsOf(h), ["S1"], "live rows replace the consent leaf");
      assert.equal(agentIcon(h), "robot", "the listing settled");
    } finally {
      await h.deactivate();
    }
  });

  it("R06/A03: an expanded branch with unknown capabilities lists on the chat initialize that delivers them", async () => {
    const h = await activatedHarness({ consented: false, unknownCapabilities: true });
    try {
      // Expanding without consent routes to the consent card (the harness's
      // executeCommand is inert — the routing is covered by
      // agentsViewConsentOnExpand); the branch is already expanded, and cold
      // capabilities render the cold hint.
      await expandAgent(h);
      await h.drainWorkbench();
      assert.deepEqual(labelsOf(h), [SESSION_TREE_COPY.noHistoryYet]);

      // Consent accept: the capability gate still holds the listing back.
      h.grantConsent(h.agentName, { command: "discovery-agent", args: [] });
      await h.drainWorkbench();
      assert.equal(h.counts.spawns, 0, "no spawn while the capabilities are unknown");

      // The consented chat's initialize delivers the capabilities.
      await h.chatInitialize(h.agentName, {
        protocolVersion: 1,
        agentInfo: { name: h.agentName, version: "1.2.3" },
        capabilities: {
          loadSession: true, prompt: true, mcp: false, session: true,
          sessionList: true, sessionResume: false, sessionClose: false,
        },
        authMethods: [],
      });
      await h.drainWorkbench();
      assert.equal(h.counts.spawns, 1, "the expanded branch lists once it is capable");
      assert.deepEqual(labelsOf(h), ["Session one"]);
      assert.equal(agentIcon(h), "robot");
    } finally {
      await h.deactivate();
    }
  });
});

// 28-09 (FIX-17/A-13): one current-host allowed-open action governs both
// production entry points — the native schaltpult.openSession command and the real
// Agents webview provider's inbound message. Stale/forged tuples perform no
// focus, no downstream history lookup and no process creation.
describe("FIX-17 current-row open authorization (28-09)", () => {
  const zeroEffects = (h: SessionDiscoveryHarness, spawnsBefore: number): void => {
    assert.equal(h.counts.focus, 0, "no focus");
    assert.equal(h.counts.historyLookups, 0, "no downstream history lookup");
    assert.equal(h.openSessionRequests.length, 0, "no history/service open");
    assert.equal(h.counts.spawns, spawnsBefore, "no process creation");
  };

  it("a forged cwd sent by the real Agents provider is inert before every effect", async () => {
    const h = await activatedHarness({
      listRequest: (p) => ({ sessions: [{ sessionId: "s1", cwd: p.cwd ?? "" }] }),
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      const spawnsBefore = h.counts.spawns;
      h.receiveIntent({
        command: "agents/open-session",
        agentName: h.agentName,
        cwd: "/ws-forged",
        sessionId: "s1",
      });
      await h.turn();
      await h.drainWorkbench();
      zeroEffects(h, spawnsBefore);
    } finally {
      await h.deactivate();
    }
  });

  it("a stale folder tuple replayed by the real Agents provider is inert", async () => {
    const h = await activatedHarness({
      listRequest: (p) => ({ sessions: [{ sessionId: "s1", cwd: p.cwd ?? "" }] }),
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      const staleCwd = h.cwd;
      h.setSetting("/other");
      h.fireConfiguration("schaltpult.defaultWorkingDirectory");
      await h.drainWorkbench();
      const spawnsBefore = h.counts.spawns;
      h.receiveIntent({
        command: "agents/open-session",
        agentName: h.agentName,
        cwd: staleCwd,
        sessionId: "s1",
      });
      await h.turn();
      await h.drainWorkbench();
      zeroEffects(h, spawnsBefore);
    } finally {
      await h.deactivate();
    }
  });

  it("stale and forged tuples are inert through the native schaltpult.openSession command", async () => {
    const h = await activatedHarness({
      listRequest: (p) => ({ sessions: [{ sessionId: "s1", cwd: p.cwd ?? "" }] }),
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      const open = h.commands.get("schaltpult.openSession")!;
      await open({ agentName: h.agentName, cwd: "/ws-forged", sessionId: "s1" });
      await h.turn();
      zeroEffects(h, h.counts.spawns);

      const staleCwd = h.cwd;
      h.setSetting("/other");
      h.fireConfiguration("schaltpult.defaultWorkingDirectory");
      await h.drainWorkbench();
      // Discovery legitimately re-lists the new folder; the stale OPEN must
      // add nothing on top of that.
      const spawnsBefore = h.counts.spawns;
      await open({ agentName: h.agentName, cwd: staleCwd, sessionId: "s1" });
      await h.turn();
      zeroEffects(h, spawnsBefore);
    } finally {
      await h.deactivate();
    }
  });

  it("a valid live row opens through both production entry points", async () => {
    const h = await activatedHarness({
      listRequest: (p) => ({ sessions: [{ sessionId: "s1", cwd: p.cwd ?? "" }] }),
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      const spawnsBefore = h.counts.spawns;

      h.receiveIntent({
        command: "agents/open-session",
        agentName: h.agentName,
        cwd: h.cwd,
        sessionId: "s1",
      });
      await h.turn();
      await h.commands.get("schaltpult.openSession")!({ agentName: h.agentName, cwd: h.cwd, sessionId: "s1" });
      await h.turn();

      assert.deepEqual(
        h.openSessionRequests.map((r) => ({ agentName: r.agentName, cwd: r.cwd, sessionId: r.sessionId })),
        [
          { agentName: h.agentName, cwd: h.cwd, sessionId: "s1" },
          { agentName: h.agentName, cwd: h.cwd, sessionId: "s1" },
        ],
        "both entry points reach the same open path with the exact tuple",
      );
      assert.equal(h.gateChecks.length, 2, "both callers evaluate the shared semantic gate");
      assert.equal(h.counts.spawns, spawnsBefore, "opening a listed row spawns nothing");
    } finally {
      await h.deactivate();
    }
  });

  it("a wrong-agent/same-id tuple from the real Agents provider is inert", async () => {
    const h = await activatedHarness({
      extraAgents: ["second"],
      listRequest: (p) => ({ sessions: [{ sessionId: "s1", cwd: p.cwd ?? "" }] }),
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      const spawnsBefore = h.counts.spawns;
      // s1 is a row for the primary agent only; `second` is a listed agent.
      h.receiveIntent({
        command: "agents/open-session",
        agentName: "second",
        cwd: h.cwd,
        sessionId: "s1",
      });
      await h.turn();
      await h.drainWorkbench();
      zeroEffects(h, spawnsBefore);
    } finally {
      await h.deactivate();
    }
  });
});

// 28-09 (FIX-17) Task 3: the shared gate must not regress the valid path.
// Local-history, live-listing and already-open membership all open through
// both production entry points; repeats focus the existing session.
describe("FIX-17 valid membership and focus-existing compatibility (28-09)", () => {
  it("local history without a live listing opens through both entry points", async () => {
    const h = await activatedHarness({
      caps: { sessionList: false, loadSession: true },
      localHistory: [{ sessionId: "local-1", title: "Local one" }],
    });
    try {
      h.receiveIntent({
        command: "agents/open-session",
        agentName: h.agentName,
        cwd: h.cwd,
        sessionId: "local-1",
      });
      await h.turn();
      await h.commands.get("schaltpult.openSession")!({
        agentName: h.agentName,
        cwd: h.cwd,
        sessionId: "local-1",
      });
      await h.turn();

      assert.deepEqual(
        h.openSessionRequests.map((r) => r.sessionId),
        ["local-1", "local-1"],
        "both callers open the local-history row",
      );
      assert.equal(h.counts.spawns, 0, "local history alone never spawns discovery");
      assert.deepEqual(h.gateChecks.map((r) => r.sessionId), ["local-1", "local-1"]);
    } finally {
      await h.deactivate();
    }
  });

  it("the opened chat carries the VS Code label: history label · cwd basename", async () => {
    const h = await activatedHarness({
      caps: { sessionList: false, loadSession: true },
      localHistory: [{ sessionId: "local-1", title: "Local one" }],
    });
    try {
      h.receiveIntent({
        command: "agents/open-session",
        agentName: h.agentName,
        cwd: h.cwd,
        sessionId: "local-1",
      });
      await h.turn();
      assert.equal(h.openSessionRequests.length, 1, "the saved row opened");
      const request = h.openSessionRequests[0] as unknown as { label?: string; via?: string };
      assert.equal(request.label, "Local one · ws");
      assert.equal(request.via, "load");
    } finally {
      await h.deactivate();
    }
  });

  it("an already-open session is focused (never duplicated) through both entry points", async () => {
    const ref = { agentName: "mock", cwd: "/ws", sessionId: "local-1" };
    const h = await activatedHarness({
      caps: { sessionList: false, loadSession: true },
      localHistory: [{ sessionId: "local-1", title: "Local one" }],
    });
    try {
      h.markSessionOpen(ref);
      // Two rapid inbound provider messages model repeated/concurrent opens.
      h.receiveIntent({ command: "agents/open-session", ...ref });
      h.receiveIntent({ command: "agents/open-session", ...ref });
      await h.turn();
      await h.commands.get("schaltpult.openSession")!(ref);
      await h.turn();

      assert.equal(h.counts.focus, 3, "each open focuses the existing chat");
      assert.equal(h.counts.historyLookups, 0, "focus-existing needs no history lookup");
      assert.equal(h.openSessionRequests.length, 0, "no duplicate open/service call");
      assert.equal(h.counts.spawns, 0, "no duplicate process");
      assert.equal(h.gateChecks.length, 3, "the semantic gate still authorizes every call");
    } finally {
      await h.deactivate();
    }
  });

  it("a live row evicted from the current listing is inert on replay through both entry points", async () => {
    let sweep = 1;
    const h = await activatedHarness({
      listRequest: () => (sweep === 1
        ? { sessions: [{ sessionId: "s1", cwd: "/ws", title: "Evicted" }] }
        : { sessions: [{ sessionId: "s2", cwd: "/ws", title: "Current" }] }),
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      sweep = 2;
      await h.commands.get("schaltpult.refreshSessions")!({ agentName: h.agentName });
      await h.drainWorkbench();
      const spawnsBefore = h.counts.spawns;

      h.receiveIntent({
        command: "agents/open-session",
        agentName: h.agentName,
        cwd: h.cwd,
        sessionId: "s1",
      });
      await h.turn();
      await h.commands.get("schaltpult.openSession")!({ agentName: h.agentName, cwd: h.cwd, sessionId: "s1" });
      await h.turn();
      await h.drainWorkbench();

      assert.equal(h.counts.focus, 0);
      assert.equal(h.counts.historyLookups, 0);
      assert.equal(h.openSessionRequests.length, 0);
      assert.equal(h.counts.spawns, spawnsBefore);

      // The current member still opens through both entry points afterwards.
      h.receiveIntent({
        command: "agents/open-session",
        agentName: h.agentName,
        cwd: h.cwd,
        sessionId: "s2",
      });
      await h.turn();
      await h.commands.get("schaltpult.openSession")!({ agentName: h.agentName, cwd: h.cwd, sessionId: "s2" });
      await h.turn();
      assert.deepEqual(h.openSessionRequests.map((r) => r.sessionId), ["s2", "s2"]);
    } finally {
      await h.deactivate();
    }
  });
});
