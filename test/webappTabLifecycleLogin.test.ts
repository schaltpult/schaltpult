// Tab lifecycle login capability contract: `GET /api/session`'s `loginMethods`
// is cached for the tab's lifetime and refreshed from any session answer, and
// `startAuthorized()` is the single authorized boot callable again after sign-in.

import assert from "node:assert/strict";
import { join } from "node:path";
import { loadWebviewModule, minimalContext } from "./support/fakeDom.js";

type TabLifecycleFeature = {
  start(): Promise<void>;
  refreshLoginMethods(response: unknown): Promise<void>;
  canPasswordLogin(): boolean;
  startAuthorized(): void;
  handleSessionStatus(ws: unknown, data: object): boolean;
};

type Calls = {
  disposed: number;
  machines: unknown[];
  opens: number;
  connections: string[];
  statusWrites: string[];
};

function setup() {
  const env = minimalContext();
  const calls: Calls = { disposed: 0, machines: [], opens: 0, connections: [], statusWrites: [] };
  const localStatus = {
    raise: () => undefined,
    clear: () => undefined,
  };
  const ctx: Record<string, unknown> = {
    http: async () => ({ ok: false, status: 401, json: async () => ({}) }),
    timers: { now: () => 0, schedule: () => undefined, cancel: () => undefined },
    bootFragment: () => "",
    clearBootFragment: () => undefined,
    sessionStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
    setConnection: (state: string) => calls.connections.push(state),
    agentManagementOpen: () => false,
    localStatus,
    localDraft: { clear: () => {}, connectionLost: () => {}, connectionRestored: () => {}, reconcile: () => ({ kind: "keep-local", text: "" }), settleEpisode: () => {} },
    bootProjectHint: null,
    lastChatKey: "k",
    lastProjectKey: "p",
    session: { selection: { kind: "absent" }, currentChatId: undefined, restoring: false },
    socket: () => undefined,
    reconnect: () => ({ dispose: () => { calls.disposed += 1; } }),
    setReconnect: (machine: unknown) => { calls.machines.push(machine); },
    chatMounted: () => false,
    show: (state: string) => calls.statusWrites.push(state),
    openSocket: () => { calls.opens += 1; },
    setDisplay: () => undefined,
    clearStoredChat: () => undefined,
    clearStoredProject: () => undefined,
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
    applySelectionState: () => undefined,
    loadLauncherAgents: async () => undefined,
    renderNoConversationSurface: () => undefined,
    showRefusal: () => undefined,
    applyConfigurationPreselect: () => undefined,
    refreshConfiguration: async () => undefined,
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
  return { env, calls, feature };
}

const responseWith = (body: unknown, status = 401): { status: number; json(): Promise<unknown> } => ({
  status,
  json: async () => body,
});

describe("webapp tab lifecycle login capability (compiled module via shared fakeDom)", () => {
  it("reads loginMethods from 200 and 401 bodies and never throws on a bad body", async () => {
    const { feature } = setup();
    assert.equal(feature.canPasswordLogin(), false, "the capability starts unavailable");

    await feature.refreshLoginMethods(responseWith({ error: "unauthorized", loginMethods: ["password"] }, 401));
    assert.equal(feature.canPasswordLogin(), true, "a 401 body carrying password enables it");

    await feature.refreshLoginMethods(responseWith({ ok: true, loginMethods: [] }, 200));
    assert.equal(feature.canPasswordLogin(), false, "a 200 body with no methods clears it");

    await feature.refreshLoginMethods(responseWith({ error: "unauthorized" }, 401));
    assert.equal(feature.canPasswordLogin(), false, "a body without loginMethods keeps the cached value");

    await feature.refreshLoginMethods(responseWith({ ok: true, loginMethods: ["password"] }, 200));
    await feature.refreshLoginMethods(responseWith({ error: "unauthorized" }, 401));
    assert.equal(feature.canPasswordLogin(), true, "a missing field never clears a cached capability");

    await feature.refreshLoginMethods(responseWith({ error: "unauthorized", loginMethods: "password" }, 401));
    assert.equal(feature.canPasswordLogin(), true, "a non-array loginMethods keeps the cached capability");

    await feature.refreshLoginMethods({ json: async () => { throw new Error("not JSON"); } });
    assert.equal(feature.canPasswordLogin(), true, "a malformed body keeps the cached capability");
  });

  it("startAuthorized replaces and starts the reconnect machine through the one openSocket path", () => {
    const { feature, calls } = setup();
    feature.startAuthorized();
    assert.equal(calls.disposed, 1, "the previous machine (when present) is disposed first");
    assert.equal(calls.machines.length, 1);
    assert.equal(calls.opens, 1, "the new machine starts and opens exactly one socket");
    assert.deepEqual(calls.connections, ["connecting"]);
    feature.startAuthorized();
    assert.equal(calls.disposed, 2, "a sign-in after an earlier boot disposes its predecessor");
    assert.equal(calls.machines.length, 2);
    assert.equal(calls.opens, 2);
  });
});
