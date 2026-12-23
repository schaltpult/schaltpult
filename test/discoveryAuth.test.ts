// 06.2-08 (B09/A03, D-03/D-04): connection-local discovery authentication.
// Task 1 (tracer): tree auth-required picks the advertised method in a NATIVE
// Quick Pick (approved 06.2-UI-SPEC copy), agent-type auth retries
// session/list on the SAME parked connection, and no synthetic chat identity
// is ever routed through the chat auth controller.
// Task 2: terminal choice/cancellation/stale-completion matrix.

import assert from "node:assert/strict";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { createSessionDiscoveryHarness, type SessionDiscoveryHarness } from "./support/sessionDiscoveryHarness.js";
import {
  createDiscoveryAuthController,
  type DiscoveryAuthPickItem,
  type DiscoveryTerminalLaunch,
} from "../src/host/discoveryAuthController.js";
import type { DiscoveryTarget } from "../src/discovery/discoveryIdentity.js";
import type { Log } from "../src/util/log.js";
const collectLog = (sink: (line: string) => void): Log => ({ error: sink, warn: sink, info: sink, debug: sink });

const authError = () => {
  throw new RequestError(-32000, "Authentication required");
};

async function activatedHarness(
  opts?: Parameters<typeof createSessionDiscoveryHarness>[0],
): Promise<SessionDiscoveryHarness> {
  const h = createSessionDiscoveryHarness(opts);
  h.activate();
  return h;
}

function agentRowOf(h: SessionDiscoveryHarness) {
  const root = h.readRoot();
  assert.ok(root.length > 0, "catalog renders at least one agent row");
  return root[0];
}

async function expandAgent(h: SessionDiscoveryHarness) {
  const agent = agentRowOf(h);
  h.fireExpand(agent);
  await h.turn();
  return agent;
}

const labelsOf = (h: SessionDiscoveryHarness): string[] =>
  h.readChildren(agentRowOf(h)).map((r) => r.label);

/** Parked-connection harness: first list throws auth-required. */
function authParkedOpts(extra: Parameters<typeof createSessionDiscoveryHarness>[0] = {}) {
  let calls = 0;
  return {
    initializeRequest: () => ({
      protocolVersion: 1,
      agentInfo: { name: "mock", version: "1.2.3" },
      agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } },
      authMethods: [{ id: "a1", name: "Agent auth" }],
    }),
    listRequest: () => {
      if (calls++ === 0) return authError();
      return { sessions: [{ sessionId: "after-auth", cwd: "/ws", title: "After auth" }] };
    },
    ...extra,
  };
}

async function parkedAuthLeaf(h: SessionDiscoveryHarness) {
  await expandAgent(h);
  await h.drainWorkbench();
  assert.deepEqual(labelsOf(h), ["Authentication required"]);
  assert.equal(h.counts.closes, 0, "auth parks the branch connection");
}

describe("06.2-08 Task 1 (B09): connection-local discovery authentication", () => {
  it("treeAuthenticate presents the advertised method in a native Quick Pick with the approved title and folder detail", async () => {
    const h = await activatedHarness(authParkedOpts({
      quickPick: async () => undefined, // Escape — copy assertions only
    }));
    try {
      await parkedAuthLeaf(h);
      await h.commands.get("schaltpult.treeAuthenticate")!({ agentName: h.agentName, cwd: h.cwd });
      await h.turn();
      assert.equal(h.quickPicks.length, 1, "exactly one native picker");
      const pick = h.quickPicks[0];
      assert.equal(pick.title, "Sign in to list history — mock");
      assert.deepEqual(
        pick.items.map((i) => ({ label: i.label, description: i.description, detail: i.detail })),
        [{ label: "Agent auth", description: "agent", detail: "History folder: /ws" }],
      );
      assert.equal(h.authRequests.length, 0, "Escape authenticates nothing");
    } finally {
      await h.deactivate();
    }
  });

  it("B09: agent-type pick authenticates and retries session/list on the SAME connection — no new process, initialize or chat action", async () => {
    const h = await activatedHarness(authParkedOpts({
      quickPick: async (items) => items[0],
    }));
    try {
      await parkedAuthLeaf(h);
      await h.commands.get("schaltpult.treeAuthenticate")!({ agentName: h.agentName, cwd: h.cwd });
      await h.turn();
      assert.deepEqual(h.authRequests, ["a1"], "authenticate ran on the branch's own connection");
      await h.drainWorkbench();
      assert.equal(h.counts.spawns, 1, "no re-spawn — same process");
      assert.equal(h.counts.initialize, 1, "no second initialize — same connection");
      assert.equal(h.counts.list, 2, "the listing retried");
      assert.deepEqual(h.listConnLog, [1, 1], "both lists served by the SAME connection");
      assert.deepEqual(h.cursors, ["FIRST", "FIRST"], "retry restarts from page one");
      assert.deepEqual(h.closeLog, [1], "only the clean pagination-exhaustion close — no pre-retry teardown");
      assert.ok(labelsOf(h).includes("After auth"), "rows render after the same-connection retry");
      assert.deepEqual(h.openSessionRequests, [], "no chat/session action from discovery auth");
      assert.ok(
        !h.logs.some((l) => l.includes("discovery:")),
        "no synthetic chat-id routing remains",
      );
    } finally {
      await h.deactivate();
    }
  });

  it("F28: equal method labels pick the selected method by id, not the first label match", async () => {
    const h = await activatedHarness(authParkedOpts({
      initializeRequest: () => ({
        protocolVersion: 1,
        agentInfo: { name: "mock", version: "1.2.3" },
        agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } },
        authMethods: [
          { id: "a1", name: "Agent auth" },
          { id: "a2", name: "Agent auth" },
        ],
      }),
      quickPick: async (items) => items[1],
    }));
    try {
      await parkedAuthLeaf(h);
      await h.commands.get("schaltpult.treeAuthenticate")!({ agentName: h.agentName, cwd: h.cwd });
      await h.turn();
      assert.deepEqual(h.authRequests, ["a2"], "the second advertised method authenticated");
    } finally {
      await h.deactivate();
    }
  });

  it("A03: a stale auth leaf (former folder) never opens the picker", async () => {
    const h = await activatedHarness(authParkedOpts());
    try {
      await parkedAuthLeaf(h);
      await h.commands.get("schaltpult.treeAuthenticate")!({ agentName: h.agentName, cwd: "/old-folder" });
      await h.turn();
      assert.equal(h.quickPicks.length, 0, "stale leaf is inert");
      assert.equal(h.authRequests.length, 0);
    } finally {
      await h.deactivate();
    }
  });
});

describe("06.2-08 Task 2: terminal choice, cancellation and stale completion matrix", () => {
  function terminalOpts(extra: Parameters<typeof createSessionDiscoveryHarness>[0] = {}) {
    let calls = 0;
    return {
      initializeRequest: () => ({
        protocolVersion: 1,
        agentInfo: { name: "mock", version: "1.2.3" },
        agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } },
        authMethods: [{
          id: "t1", name: "Browser sign-in", type: "terminal",
          args: ["login", "--fixed arg"], env: { OAUTH: "method-secret" },
        }],
      }),
      listRequest: () => {
        if (calls++ === 0) return authError();
        return { sessions: [{ sessionId: "after-auth", cwd: "/ws", title: "After auth" }] };
      },
      ...extra,
    };
  }

  it("terminal pick relaunches the agent with literal argv; exit 0 retires the old branch and restarts the target once — no chat focus", async () => {
    const h = await activatedHarness(terminalOpts({
      quickPick: async (items) => items[0],
    }));
    try {
      await parkedAuthLeaf(h);
      await h.commands.get("schaltpult.treeAuthenticate")!({ agentName: h.agentName, cwd: h.cwd });
      await h.turn();
      assert.equal(h.terminalLaunches.length, 1, "one interactive relaunch");
      const launch = h.terminalLaunches[0];
      assert.equal(launch.name, "discovery-agent (sign in)");
      assert.equal(launch.cwd, "/ws");
      assert.equal(launch.command, "discovery-agent");
      assert.deepEqual(launch.args, ["login", "--fixed arg"], "literal element-wise argv");
      assert.equal(launch.env.OAUTH, "method-secret");
      assert.deepEqual(h.terminalShows, ["discovery-agent (sign in)"], "the sign-in terminal is revealed and focused");
      assert.equal(h.counts.spawns, 1, "no discovery re-spawn while waiting");

      h.closeTerminal(0);
      await h.drainWorkbench();
      assert.deepEqual(h.killLog, [1, 2], "captured branch retired, then the restart's own clean exhaustion");
      assert.deepEqual(h.closeLog, [1, 2], "captured connection retired, then the restart's exhaustion close");
      assert.equal(h.counts.spawns, 2, "exactly ONE intentional restart");
      assert.equal(h.counts.initialize, 2);
      assert.ok(labelsOf(h).includes("After auth"), "restart re-lists the current target");
      assert.deepEqual(h.openSessionRequests, [], "terminal completion never focuses a chat");
    } finally {
      await h.deactivate();
    }
  });

  it("terminal exit != 0 retains the actionable listing auth state — no restart, no collapse", async () => {
    const h = await activatedHarness(terminalOpts({
      quickPick: async (items) => items[0],
    }));
    try {
      await parkedAuthLeaf(h);
      await h.commands.get("schaltpult.treeAuthenticate")!({ agentName: h.agentName, cwd: h.cwd });
      await h.turn();
      h.closeTerminal(1);
      await h.drainWorkbench();
      assert.equal(h.counts.spawns, 1, "failed sign-in restarts nothing");
      assert.deepEqual(h.killLog, [], "the parked branch survives a failed sign-in");
      assert.deepEqual(labelsOf(h), ["Authentication required"], "auth leaf stays actionable");
      // The leaf IS still actionable: a retry opens the picker again.
      await h.commands.get("schaltpult.treeAuthenticate")!({ agentName: h.agentName, cwd: h.cwd });
      await h.turn();
      assert.equal(h.quickPicks.length, 2, "retry after failure opens a fresh picker");
    } finally {
      await h.deactivate();
    }
  });

  it("Escape cancels only that flow: the auth leaf stays, repeated clicks never stack pickers", async () => {
    const h = await activatedHarness(authParkedOpts({
      quickPick: async () => undefined,
    }));
    try {
      await parkedAuthLeaf(h);
      await h.commands.get("schaltpult.treeAuthenticate")!({ agentName: h.agentName, cwd: h.cwd });
      await h.turn();
      assert.equal(h.quickPicks.length, 1);
      assert.deepEqual(labelsOf(h), ["Authentication required"], "escape leaves the listing state");
      await h.commands.get("schaltpult.treeAuthenticate")!({ agentName: h.agentName, cwd: h.cwd });
      await h.turn();
      assert.equal(h.quickPicks.length, 2, "a fresh click after cancel opens a new picker");
    } finally {
      await h.deactivate();
    }
  });

  it("repeated clicks while the picker is open JOIN the live flow — one picker, no stacked flows", async () => {
    const h = await activatedHarness(authParkedOpts({
      quickPick: async () => undefined,
    }));
    try {
      await parkedAuthLeaf(h);
      await h.commands.get("schaltpult.treeAuthenticate")!({ agentName: h.agentName, cwd: h.cwd });
      await h.commands.get("schaltpult.treeAuthenticate")!({ agentName: h.agentName, cwd: h.cwd });
      await h.commands.get("schaltpult.treeAuthenticate")!({ agentName: h.agentName, cwd: h.cwd });
      await h.turn();
      assert.equal(h.quickPicks.length, 1, "live flow absorbs repeated clicks");
    } finally {
      await h.deactivate();
    }
  });

  it("folder change mid-pick rejects the stale pick: no authenticate, no restart", async () => {
    const h = await activatedHarness(authParkedOpts({
      quickPick: async () => {
        h.setSetting("/elsewhere");
        h.fireConfiguration("schaltpult.defaultWorkingDirectory");
        return { label: "Agent auth" };
      },
    }));
    try {
      await parkedAuthLeaf(h);
      await h.commands.get("schaltpult.treeAuthenticate")!({ agentName: h.agentName, cwd: h.cwd });
      await h.drainWorkbench();
      assert.equal(h.authRequests.length, 0, "stale pick never authenticates");
      // The transition itself re-listed the new folder (one spawn/list) —
      // answering the stale pick must add NOTHING on top of it.
      assert.equal(h.counts.spawns, 2);
      assert.equal(h.counts.list, 2);
      assert.deepEqual(h.listCwds.slice(1), ["/elsewhere"], "the only new work is the transition's");
    } finally {
      await h.deactivate();
    }
  });

  it("agent definition change mid-pick rejects the stale pick (agent definition identity)", async () => {
    const h = await activatedHarness(authParkedOpts({
      quickPick: async () => {
        h.setAgentDefinitionCommand("other-agent");
        h.fireConfiguration("schaltpult.agents");
        return { label: "Agent auth" };
      },
    }));
    try {
      await parkedAuthLeaf(h);
      await h.commands.get("schaltpult.treeAuthenticate")!({ agentName: h.agentName, cwd: h.cwd });
      await h.drainWorkbench();
      assert.equal(h.authRequests.length, 0, "a new agent definition invalidates the captured consent/identity");
    } finally {
      await h.deactivate();
    }
  });

  it("retired terminal completion is inert after a folder change", async () => {
    const h = await activatedHarness(terminalOpts({
      quickPick: async (items) => items[0],
    }));
    try {
      await parkedAuthLeaf(h);
      await h.commands.get("schaltpult.treeAuthenticate")!({ agentName: h.agentName, cwd: h.cwd });
      await h.turn();
      h.setSetting("/elsewhere");
      h.fireConfiguration("schaltpult.defaultWorkingDirectory");
      await h.drainWorkbench();
      h.closeTerminal(0);
      await h.drainWorkbench();
      // The transition re-listed /elsewhere (spawn 2); the stale exit-0 must
      // not add a THIRD spawn on top of it.
      assert.equal(h.counts.spawns, 2, "stale exit-0 restarts nothing");
      assert.deepEqual(
        h.killLog,
        [1, 2],
        "the transition retired the captured branch; only its own replacement's clean exhaustion follows",
      );
    } finally {
      await h.deactivate();
    }
  });

  it("declining the launch review runs nothing and keeps the leaf", async () => {
    const h = await activatedHarness(terminalOpts({ quickPick: async (items) => items[0], declineTerminal: true }));
    try {
      await parkedAuthLeaf(h);
      await h.commands.get("schaltpult.treeAuthenticate")!({ agentName: h.agentName, cwd: h.cwd });
      await h.turn();
      assert.equal(h.terminalLaunches.length, 0);
      assert.deepEqual(labelsOf(h), ["Authentication required"]);
    } finally {
      await h.deactivate();
    }
  });

  it("terminal creation failure retires the flow with feedback and never leaks env values into logs", async () => {
    const h = await activatedHarness(terminalOpts({
      quickPick: async (items) => items[0],
      terminalCreateError: "no pty",
    }));
    try {
      await parkedAuthLeaf(h);
      await h.commands.get("schaltpult.treeAuthenticate")!({ agentName: h.agentName, cwd: h.cwd });
      await h.turn();
      assert.ok(
        h.logs.some((l) => l.includes("could not start sign-in")),
        "setup failure surfaces actionable feedback",
      );
      assert.ok(
        h.windowMessages.includes("Could not start sign-in. Retry sign-in or cancel."),
        "the user is told through the existing message path",
      );
      assert.ok(
        !h.logs.some((l) => l.includes("method-secret")),
        "env values are never logged (T-2-13)",
      );
      assert.deepEqual(labelsOf(h), ["Authentication required"], "no eternal waiting state");
      // The flow is retired — a retry is possible.
      await h.commands.get("schaltpult.treeAuthenticate")!({ agentName: h.agentName, cwd: h.cwd });
      await h.turn();
      assert.equal(h.quickPicks.length, 2);
    } finally {
      await h.deactivate();
    }
  });
});

describe("27-06 (FIX-13): discovery parking follows the broad auth-intent classifier", () => {
  it("an auth-shaped message outside -32000 parks the branch and shows the actionable auth leaf", async () => {
    const h = await activatedHarness(authParkedOpts({
      listRequest: () => {
        throw new RequestError(-32001, "Please log in to continue");
      },
    }));
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      assert.deepEqual(labelsOf(h), ["Authentication required"]);
      assert.equal(h.counts.closes, 0, "auth parks the branch connection");
      // The parked branch is still authenticable through the tree command.
      await h.commands.get("schaltpult.treeAuthenticate")!({ agentName: h.agentName, cwd: h.cwd });
      await h.turn();
      assert.equal(h.quickPicks.length, 1, "the broad classifier produced a real auth leaf");
    } finally {
      await h.deactivate();
    }
  });

  it("a cancellation-shaped failure is never auth: the branch tears down with the generic error leaf", async () => {
    const h = await activatedHarness(authParkedOpts({
      listRequest: () => {
        throw new RequestError(-32800, "Authentication cancelled by the user");
      },
    }));
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      assert.deepEqual(labelsOf(h), ["Couldn't load history"]);
      assert.ok(h.counts.closes > 0, "non-auth failures tear the connection down");
    } finally {
      await h.deactivate();
    }
  });
});

describe("06.2-08 Task 2: controller unit matrix (argv/env precedence, scoped cancellation)", () => {
  const target = (cwd: string): DiscoveryTarget => ({
    agentName: "mock", cwd, generation: 3, launchIdentity: "cmd:discovery-agent:[]",
  });

  const settle = async (): Promise<void> => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  };

  function unitFixture(opts: {
    owned?: boolean;
    shellEnv?: NodeJS.ProcessEnv;
    pickAnswer?: (
      items: Array<DiscoveryAuthPickItem>,
    ) => Promise<DiscoveryAuthPickItem | undefined>;
  } = {}) {
    const launches: DiscoveryTerminalLaunch[] = [];
    const picks: Array<{ title: string; items: unknown[] }> = [];
    const logs: string[] = [];
    let owned = opts.owned ?? true;
    const authCalls: Array<{ cwd: string; methodId: string }> = [];
    const restarts: string[] = [];
    const terminals: Array<{ exitStatus: { code: number } | undefined; disposed: boolean; dispose(): void }> = [];
    const closeListeners: Array<(t: { exitStatus: { code: number } | undefined }) => void> = [];
    const controller = createDiscoveryAuthController(
      {
        log: collectLog((line) => logs.push(line)),
        showQuickPick: async (items, options) => {
          picks.push({ title: options.title, items: [...items] });
          return opts.pickAnswer !== undefined ? opts.pickAnswer(items) : undefined;
        },
        createTerminal: (launch) => {
          launches.push(launch);
          const t = {
            exitStatus: undefined as { code: number } | undefined,
            disposed: false,
            dispose() {
              this.disposed = true;
            },
          };
          terminals.push(t);
          return t;
        },
        onDidCloseTerminal: (cb) => {
          closeListeners.push(cb as (t: { exitStatus: { code: number } | undefined }) => void);
        },
        captureShellEnv: () => opts.shellEnv ?? {},
      },
      {
        agentLabel: () => "Mock Agent",
        advertisedMethods: () => [{
          id: "t1", name: "Browser sign-in", type: "terminal",
          args: ["login"], env: { C: "method", E: "method" },
        }],
        ownsTarget: () => owned,
        agentDefinitionFor: () => ({
          command: "discovery-agent",
          displayName: "Discovery",
          args: ["--recipe"],
          env: { B: "recipe", C: "recipe", D: "recipe" },
        }),
        authenticateAndRetry: async (t, methodId) => {
          authCalls.push({ cwd: t.cwd, methodId });
        },
        restartTarget: (t) => restarts.push(t.cwd),
      },
    );
    return {
      controller, picks, logs, launches, authCalls, restarts, terminals,
      setOwned: (v: boolean) => {
        owned = v;
      },
      fireClose: (exitCode: number) => {
        const t = terminals[terminals.length - 1];
        if (t === undefined) return;
        t.exitStatus = { code: exitCode };
        for (const fn of [...closeListeners]) fn(t);
      },
    };
  }

  it("terminal argv/env precedence: shell base < agent definition < method, appended element-wise, values never logged", async () => {
    const f = unitFixture({
      shellEnv: { A: "shell", B: "shell", C: "shell" },
      pickAnswer: async (items) => items[0],
    });
    f.controller.begin(target("/ws"));
    await settle();
    assert.equal(f.launches.length, 1);
    const launch = f.launches[0];
    assert.deepEqual(launch.args, ["--recipe", "login"], "agent definition args then method args, element-wise");
    assert.deepEqual(launch.env, { A: "shell", B: "recipe", C: "method", D: "recipe", E: "method" });
    assert.equal(launch.name, "Discovery (sign in)");
    assert.ok(!f.logs.some((l) => /shell|recipe|method/.test(l)), "env values never logged");
  });

  it("cancel scopes to ONE target: a sibling target's flow survives", async () => {
    const f = unitFixture({ pickAnswer: () => new Promise(() => {}) });
    const t1 = target("/ws");
    const t2 = target("/other");
    f.controller.begin(t1);
    f.controller.begin(t2);
    await settle();
    assert.equal(f.picks.length, 2, "both flows opened their own picker");
    f.controller.cancel(t1);
    assert.equal(f.controller.describe(t1), undefined, "cancelled flow is gone");
    assert.equal(f.controller.describe(t2)?.state, "waiting-pick", "sibling flow untouched");
    f.controller.retire(t2);
    assert.equal(f.controller.describe(t2), undefined);
  });

  it("retire() disposes the waiting terminal and makes the late close inert", async () => {
    const f = unitFixture({ pickAnswer: async (items) => items[0] });
    const t = target("/ws");
    f.controller.begin(t);
    await settle();
    assert.equal(f.terminals.length, 1);
    f.controller.retire(t);
    assert.equal(f.terminals[0].disposed, true, "retire disposes the acquired terminal");
    f.fireClose(0);
    assert.deepEqual(f.restarts, [], "late close after retire restarts nothing");
  });
});
