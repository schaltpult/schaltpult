// B4: a failing catalog or configuration detail load after a successful
// project restore must not clear the restored project and chat.

import assert from "node:assert/strict";
import { join } from "node:path";
import { loadWebviewModule, minimalContext } from "./support/fakeDom.js";

type TabLifecycleFeature = {
  handleSessionStatus(ws: unknown, data: object): boolean;
};

type SetupOptions = {
  loadLauncherAgents: () => Promise<void>;
  refreshConfiguration?: () => Promise<void>;
  agentManagementOpen?: boolean;
  open?: () => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;
};

function setup(options: SetupOptions) {
  const env = minimalContext();
  const session = {
    selection: { kind: "absent" } as { kind: "absent" } | { kind: "present"; projectId: string; canonicalDir: string },
    currentChatId: undefined as string | undefined,
    restoring: false,
  };
  const calls = {
    applied: [] as string[],
    clearedProject: 0,
    clearedChat: 0,
    refusals: [] as string[],
    displays: [] as string[],
    catalogLoads: 0,
    configurationRefreshes: 0,
  };
  const stored = new Map<string, string>([
    ["last-project", JSON.stringify({ projectId: "p1", canonicalDir: "/work/p1" })],
    ["last-chat", JSON.stringify({ projectId: "p1", canonicalDir: "/work/p1", chatId: "chat-1" })],
  ]);
  const ports = {
    sessionStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => { stored.set(key, value); },
      removeItem: (key: string) => { stored.delete(key); },
    },
    http: async (url: string) => {
      assert.equal(url, "/api/projects/open");
      if (options.open !== undefined) return options.open();
      return { ok: true, status: 200, json: async () => ({ projectId: "p1", canonicalDir: "/work/p1" }) };
    },
  };
  const ctx: Record<string, unknown> = {
    ...ports,
    timers: { now: () => 0, schedule: () => undefined, cancel: () => undefined },
    bootFragment: () => "",
    clearBootFragment: () => undefined,
    setConnection: () => undefined,
    agentManagementOpen: () => options.agentManagementOpen === true,
    localStatus: { raise: () => undefined, clear: () => undefined },
    localDraft: {
      clear: () => undefined,
      connectionLost: () => undefined,
      connectionRestored: () => undefined,
      reconcile: () => ({ kind: "accept-server" }),
      settleEpisode: () => undefined,
    },
    bootProjectHint: null,
    lastChatKey: "last-chat",
    lastProjectKey: "last-project",
    session,
    socket: () => undefined,
    reconnect: () => undefined,
    setReconnect: () => undefined,
    chatMounted: () => false,
    show: () => undefined,
    openSocket: () => undefined,
    setDisplay: (state: string) => { calls.displays.push(state); },
    clearStoredChat: () => { calls.clearedChat += 1; },
    clearStoredProject: () => { calls.clearedProject += 1; },
    postToHost: () => undefined,
    applyConnectionGating: () => undefined,
    refreshQueueGating: () => undefined,
    refreshFailedGating: () => undefined,
    resetTransientUi: () => undefined,
    clearProbeFailures: () => undefined,
    noteReceiptsConnectionState: () => undefined,
    filesConnectionRestored: () => undefined,
    showResumeEnded: () => undefined,
    refreshDuplicateButtonState: () => undefined,
    onCloneTicket: () => undefined,
    onCloneResult: () => undefined,
    onCloneExpired: () => undefined,
    renderPendingStrip: () => undefined,
    scheduleAckMeasure: () => undefined,
    applySelectionState: (projectId: string, canonicalDir: string) => {
      calls.applied.push(`${projectId}:${canonicalDir}`);
      session.selection = { kind: "present", projectId, canonicalDir };
    },
    loadLauncherAgents: async () => {
      calls.catalogLoads += 1;
      await options.loadLauncherAgents();
    },
    renderNoConversationSurface: () => undefined,
    showRefusal: (reason: string) => { calls.refusals.push(reason); },
    applyConfigurationPreselect: () => undefined,
    refreshConfiguration: async () => {
      calls.configurationRefreshes += 1;
      await options.refreshConfiguration?.();
    },
    settingsOpen: () => false,
    requestSettingsRead: () => undefined,
    noteDraft: () => undefined,
    applyRestoredDraft: () => undefined,
  };
  const module = loadWebviewModule(
    env.context,
    join(__dirname, "..", "src", "client", "tabLifecycle.js"),
  ) as { createTabLifecycleFeature(input: Record<string, unknown>): TabLifecycleFeature };
  const feature = module.createTabLifecycleFeature(ctx);
  return { env, feature, session, calls };
}

async function drain(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await new Promise(resolve => setImmediate(resolve));
}

describe("webapp tab lifecycle restore detail loads (B4)", () => {
  it("keeps the restored project and chat when the catalog load rejects", async () => {
    const fx = setup({ loadLauncherAgents: async () => { throw new Error("catalog network down"); } });
    assert.equal(fx.feature.handleSessionStatus(undefined, { type: "session/status", status: "authorized" }), true);
    await drain();
    assert.deepEqual(fx.calls.applied, ["p1:/work/p1"], "the restored project is adopted");
    assert.equal(fx.calls.catalogLoads, 1);
    assert.equal(fx.calls.clearedProject, 0, "a catalog failure must not clear the stored project");
    assert.equal(fx.calls.clearedChat, 0, "a catalog failure must not clear the stored chat");
    assert.deepEqual(fx.calls.refusals, [], "a catalog failure must not show a restore refusal");
    assert.deepEqual(fx.session.selection, { kind: "present", projectId: "p1", canonicalDir: "/work/p1" });
    assert.equal(fx.session.restoring, false);
  });

  it("keeps the restored project and chat when the configuration refresh rejects", async () => {
    const fx = setup({
      loadLauncherAgents: async () => undefined,
      refreshConfiguration: async () => { throw new Error("configuration request failed"); },
      agentManagementOpen: true,
    });
    assert.equal(fx.feature.handleSessionStatus(undefined, { type: "session/status", status: "authorized" }), true);
    await drain();
    assert.equal(fx.calls.configurationRefreshes, 1, "the open management drawer is refreshed");
    assert.equal(fx.calls.clearedProject, 0, "a configuration failure must not clear the stored project");
    assert.equal(fx.calls.clearedChat, 0, "a configuration failure must not clear the stored chat");
    assert.deepEqual(fx.calls.refusals, [], "a configuration failure must not show a restore refusal");
    assert.deepEqual(fx.session.selection, { kind: "present", projectId: "p1", canonicalDir: "/work/p1" });
    assert.equal(fx.session.restoring, false);
  });

  it("forgets the project and chat only when the server does not know the project", async () => {
    const failed = (status: number, error: string) => async () => ({ ok: false, status, json: async () => ({ error }) });
    const cases: [string, NonNullable<SetupOptions["open"]>, number][] = [
      ["network", async () => { throw new Error("offline"); }, 0],
      ["server error", failed(500, "open-failed"), 0],
      ["missing directory", failed(409, "project-missing"), 0],
      ["unknown project", failed(404, "unknown-project"), 1],
    ];
    for (const [name, open, cleared] of cases) {
      const fx = setup({ loadLauncherAgents: async () => undefined, open });
      fx.feature.handleSessionStatus(undefined, { type: "session/status", status: "authorized" });
      await drain();
      assert.deepEqual([fx.calls.clearedProject, fx.calls.clearedChat], [cleared, cleared], name);
      assert.equal(fx.calls.refusals.length, 1, `${name}: the user is told`);
      assert.equal(fx.session.restoring, false, name);
    }
  });
});
