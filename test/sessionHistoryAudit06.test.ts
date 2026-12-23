// Nyquist re-validation audit (post 06-05 gap closure): adversarial composed
// checks for HIST-01/HIST-02/HIST-04 session-listing behavior against the REAL
// compiled extension via test/support/sessionDiscoveryHarness.ts. Each test
// combines requirement clauses end-to-end (not covered as a combination by
// sessionDiscoveryRefresh.e2e.test.ts).

import assert from "node:assert/strict";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import {
  createSessionDiscoveryHarness,
  type SessionDiscoveryHarness,
} from "./support/sessionDiscoveryHarness.js";

async function activatedHarness(
  opts?: Parameters<typeof createSessionDiscoveryHarness>[0],
): Promise<SessionDiscoveryHarness> {
  const h = createSessionDiscoveryHarness(opts);
  h.activate();
  return h;
}

function agentRowOf(h: SessionDiscoveryHarness) {
  const root = h.readRoot();
  const agent = root[0];
  assert.equal(agent.type, "agent");
  return agent;
}

async function expandAgent(h: SessionDiscoveryHarness) {
  const agent = agentRowOf(h);
  h.fireExpand(agent);
  await h.turn();
  return agent;
}

const labelsOf = (h: SessionDiscoveryHarness): string[] =>
  h.readChildren(agentRowOf(h)).map((r) => r.label);
const agentIcon = (h: SessionDiscoveryHarness): string =>
  h.provider.getTreeItem(agentRowOf(h)).iconPath?.id ?? agentRowOf(h).icon;

const historySessionIds = (h: SessionDiscoveryHarness): string[] =>
  ((h.store.get("schaltpult.history") as { entries: { sessionId: string }[] }).entries ?? [])
    .map((e) => e.sessionId);

describe("phase 06 re-validation audit: session listing (HIST-01/02/04)", () => {
  it("HIST-01: a two-page sweep is one short-lived connection — exact cursors, both pages' rows, closed and killed exactly once", async () => {
    const h = await activatedHarness({
      listRequest: (p) =>
        p.cursor === undefined
          ? { sessions: [{ sessionId: "p1s", cwd: "/ws", title: "Page one" }], nextCursor: "cursor-2" }
          : { sessions: [{ sessionId: "p2s", cwd: "/ws", title: "Page two" }] },
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      assert.equal(lastLoadMore(labelsOf(h)), "Load more…", "page 1 parks with a live cursor");

      await h.commands.get("schaltpult.loadMoreSessions")!({ agentName: h.agentName, cwd: h.cwd });
      await h.drainWorkbench();

      assert.deepEqual(h.cursors, ["FIRST", "cursor-2"], "opaque cursor relayed verbatim, once");
      assert.equal(h.counts.spawns, 1, "pagination reuses the discovery connection");
      assert.equal(h.counts.initialize, 1);
      assert.equal(h.counts.list, 2);
      assert.equal(h.counts.closes, 1, "short-lived connection closed after exhaustion");
      assert.equal(h.counts.kills, 1);
      assert.equal(agentIcon(h), "robot", "spinner settled at idle");
      assert.equal(h.pendingRefreshes(), 0);
      assert.deepEqual(
        labelsOf(h),
        ["Page one", "Page two"],
        "rows from both pages visible in agent page order, no cursor leaf left",
      );
    } finally {
      await h.deactivate();
    }
  });

  it("HIST-04: a clean sweep prunes ONLY the listed (agent, cwd) scope — entries under another cwd always survive", async () => {
    const h = await activatedHarness({
      localHistory: [
        { sessionId: "ws-live", cwd: "/ws" },
        { sessionId: "ws-stale", cwd: "/ws" },
        { sessionId: "other-folder", cwd: "/elsewhere" },
      ],
      listRequest: () => ({ sessions: [{ sessionId: "ws-live", cwd: "/ws", title: "Live" }] }),
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
    } finally {
      await h.deactivate();
    }
    // Persisted store writes are debounced; deactivate() flushes (HIST-03).
      assert.deepEqual(
        historySessionIds(h),
        ["ws-live", "other-folder"],
        "stale /ws entry pruned; the /elsewhere entry is out of scope and retained",
      );
  });

  it("HIST-02: auth-required striking on a LOAD-MORE page settles the spinner, renders the tree-scoped auth state, and parks the connection for schaltpult.treeAuthenticate", async () => {
    let calls = 0;
    const h = await activatedHarness({
      initializeRequest: () => ({
        protocolVersion: 1,
        agentInfo: { name: "mock", version: "1.2.3" },
        agentCapabilities: {
          loadSession: true,
          sessionCapabilities: { list: {} },
        },
        authMethods: [{ id: "agent-login", name: "Agent login" }],
      }),
      listRequest: () => {
        calls += 1;
        if (calls === 1) {
          return { sessions: [{ sessionId: "s1", cwd: "/ws", title: "S1" }], nextCursor: "c2" };
        }
        if (calls === 2) throw new RequestError(-32000, "Authentication required");
        return { sessions: [{ sessionId: "after-auth", cwd: "/ws", title: "After auth" }] };
      },
      // 06.2-08 (B09): the advertised method is picked in the native picker.
      quickPick: async (items) => items[0],
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      assert.equal(agentIcon(h), "robot", "idle between pages");
      assert.ok(labelsOf(h).includes("S1"));

      await h.commands.get("schaltpult.loadMoreSessions")!({ agentName: h.agentName, cwd: h.cwd });
      await h.drainWorkbench();

      assert.equal(agentIcon(h), "robot", "auth error must never leave a busy UI");
      assert.deepEqual(labelsOf(h), ["Authentication required"], "auth state replaces the page");
      assert.equal(h.counts.closes, 0, "connection parked for the tree-scoped authenticate action");

      const authenticate = h.commands.get("schaltpult.treeAuthenticate");
      assert.ok(authenticate, "tree-scoped authenticate command registered");
      await authenticate({ agentName: h.agentName, cwd: h.cwd });
      await h.turn();
      assert.deepEqual(h.authRequests, ["agent-login"], "authenticate went to the parked connection");
      await h.drainWorkbench();
      assert.equal(h.counts.initialize, 1, "the re-list rode the SAME parked connection (06.2-08)");
      assert.deepEqual(h.listConnLog, [1, 1, 1], "every list served by the SAME connection");
      assert.ok(labelsOf(h).includes("After auth"), "auth success re-lists and renders rows");
    } finally {
      await h.deactivate();
    }
  });
});

function lastLoadMore(labels: string[]): string | undefined {
  return labels.find((l) => l === "Load more…" || l === "Loading more…");
}

// --- 06.2-13 (B13): session history audit — unknown/stale row inputs on
// the REAL registered handlers via the shared harness ----------------------

describe("B13 session history audit: unknown and stale row inputs", () => {
  it("Forget with no row is invalid with an explanation and never touches the store", async () => {
    const h = await activatedHarness({
      localHistory: [{ sessionId: "s1", title: "S1" }],
    });
    try {
      const forget = h.commands.get("schaltpult.forgetSession")!;
      await forget(undefined);
      assert.ok(h.windowMessages.some((m) => /local history row/i.test(m)),
        "invalid invocation explains the current-row requirement");
      assert.deepEqual(historySessionIds(h), ["s1"], "store untouched");
    } finally {
      await h.deactivate();
    }
  });

  it("Load more on a stale (previous-folder) ref is stale, on a folderless/absent listing unavailable — never a spawn", async () => {
    const h = await activatedHarness({
      listRequest: () => ({ sessions: [{ sessionId: "s1", cwd: "/ws", title: "S1" }], nextCursor: "c2" }),
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      const more = h.commands.get("schaltpult.loadMoreSessions")!;

      // Stale: the rendered leaf's cwd is no longer the current folder.
      h.setSetting("/other/project");
      h.fireConfiguration("defaultWorkingDirectory");
      await h.drainWorkbench();
      await more({ agentName: h.agentName, cwd: "/ws" });
      assert.ok(h.windowMessages.some((m) => /previous history folder|no longer/i.test(m)));

      const before = { ...h.counts };

      // Unavailable: valid shape, but that agent holds no live listing slot.
      await more({ agentName: "unknown-agent", cwd: "/other/project" });
      assert.ok(h.windowMessages.some((m) => /No live session listing/i.test(m)));

      // Invalid: malformed input.
      await more(undefined);
      assert.ok(h.windowMessages.some((m) => /Load more….*Agents view/i.test(m)));

      assert.equal(h.counts.spawns, before.spawns, "no discovery spawn from rejected inputs");
      assert.equal(h.counts.list, before.list, "no session/list from rejected inputs");
    } finally {
      await h.deactivate();
    }
  });

  it("F25: forget-session resolves the correlated row, not the first row with the same session id", async () => {
    const h = await activatedHarness({
      extraAgents: ["aardvark"],
      caps: { sessionList: false },
      localHistory: [
        { agentName: "aardvark", sessionId: "dup", title: "Aardvark dup" },
        { agentName: "mock", sessionId: "dup", title: "Mock dup" },
      ],
    });
    try {
      h.receiveIntent({ command: "agents/forget-session", sessionId: "dup", agentName: "mock", cwd: h.cwd });
      await h.turn();
      const forget = h.executedCommands.find((c) => c.command === "schaltpult.forgetSession");
      assert.ok(forget, "the forget command is routed");
      assert.deepEqual(forget.args[0], {
        contextValue: "acpSession.local",
        agentName: "mock",
        cwd: h.cwd,
        sessionId: "dup",
      });
    } finally {
      await h.deactivate();
    }
  });
});

// --- 06.2-13 (U07): visible folder toolbar + full source detail ------------

describe("U07 session tree: visible folder scope and full-path detail", () => {
  const pkgJson = JSON.parse(readFileSyncPkg(__dirname)) as {
    contributes: { menus: Record<string, { command: string; when?: string; group?: string }[]> };
  };

  function readFileSyncPkg(fromDir: string): string {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require("node:fs") as { readFileSync(p: string, enc: string): string };
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const pathMod = require("node:path") as { join(...p: string[]): string; resolve(...p: string[]): string };
    return fs.readFileSync(pathMod.join(pathMod.resolve(fromDir, "..", ".."), "package.json"), "utf8");
  }

  it("manifest: Choose History Folder sits on the schaltpult-sessions view title (toolbar), not only row menus", () => {
    const title = pkgJson.contributes.menus["view/title"];
    const choose = title.find((m) => m.command === "schaltpult.chooseHistoryFolder");
    assert.ok(choose, "chooseHistoryFolder on the tree title toolbar");
    assert.match(choose!.when ?? "", /view == schaltpult-sessions/);
  });

  it("chooser: picking a same-basename folder transitions scope; description stays basename, tooltip keeps the full path", async () => {
    const h = await activatedHarness({
      cwd: "/ws/project",
      listRequest: (p) => ({ sessions: [{ sessionId: "s1", cwd: p.cwd ?? "/ws/project", title: "S1" }] }),
      openDialogResult: ["/other/project"],
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      const agent = agentRowOf(h) as { description?: string; tooltip?: string };
      assert.equal(agent.description, "project", "compact basename before the choice");
      assert.ok((agent.tooltip ?? "").includes("/ws/project"), "tooltip carries the full folder path");

      const pick = h.commands.get("schaltpult.chooseHistoryFolder")! as () => Promise<{ ok: boolean; dir?: string }>;
      assert.deepEqual(await pick(), { ok: true, reason: "applied", dir: "/other/project" });
      await h.drainWorkbench();

      assert.ok(h.listCwds.includes("/other/project"), "listing re-ran under the chosen folder");
      const after = agentRowOf(h) as { description?: string; tooltip?: string };
      assert.equal(after.description, "project", "same basename stays compact");
      assert.ok((after.tooltip ?? "").includes("History folder: /other/project"),
        "full chosen path distinguishable in the tooltip");
    } finally {
      await h.deactivate();
    }
  });

  it("chooser: dismissing the picker cancels and preserves the current scope", async () => {
    const h = await activatedHarness({
      cwd: "/ws/stable",
      openDialogResult: undefined,
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      const pick = h.commands.get("schaltpult.chooseHistoryFolder")! as () => Promise<{ ok: boolean; reason?: string }>;
      assert.deepEqual(await pick(), { ok: false, reason: "cancelled" });
      await h.drainWorkbench();
      assert.ok(h.listCwds.every((c) => c === "/ws/stable"), "no re-list under a different folder");
      const agent = agentRowOf(h) as { description?: string };
      assert.equal(agent.description, "stable");
    } finally {
      await h.deactivate();
    }
  });

  it("multi-root: no implicit folder — the visible chooser hint is offered; the old rows are never re-labeled", async () => {
    const h = await activatedHarness({
      localHistory: [{ sessionId: "old", cwd: "/gone/project", title: "Old" }],
    });
    try {
      h.setWorkspaceFolders(["/multi/alpha", "/multi/beta"]);
      await h.drainWorkbench();
      const agent = agentRowOf(h);
      const hint = h.readChildren(agent).find((r) => /Choose a history folder/.test(r.label));
      assert.ok(hint, "folderless agent offers the visible chooser hint");
      assert.equal((hint as { command?: string }).command, "schaltpult.chooseHistoryFolder");
      const asAgent = agent as { description?: string; tooltip?: string };
      assert.equal(asAgent.description, undefined, "no stale basename shown without a folder");
      assert.ok((asAgent.tooltip ?? "").includes("none selected"));
    } finally {
      await h.deactivate();
    }
  });

  it("reopen-unavailable rows explain the limitation in their tooltip (local and live sources)", async () => {
    const h = await activatedHarness({
      caps: { sessionList: true, loadSession: false, sessionResume: false },
      // The real greeting refreshes the cache — advertise no reopen support.
      initializeRequest: () => ({
        protocolVersion: 1,
        agentInfo: { name: "mock", version: "1.2.3" },
        agentCapabilities: { sessionCapabilities: { list: {} } },
      }),
      listRequest: () => ({ sessions: [{ sessionId: "s1", cwd: "/ws", title: "S1" }] }),
    });
    try {
      await expandAgent(h);
      await h.drainWorkbench();
      const rows = h.readChildren(agentRowOf(h)) as Array<{ label: string; description?: string; tooltip?: string }>;
      const s1 = rows.find((r) => r.label === "S1")!;
      assert.match(s1.description ?? "", /Cannot reopen/);
      assert.match(s1.tooltip ?? "", /not supported by this agent/, "tooltip explains the reopen limitation");
    } finally {
      await h.deactivate();
    }
  });
});
