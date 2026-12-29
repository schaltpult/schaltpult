// 8D3 (R-1) P: the session option/slash-command cache module through its
// public surface with a fake ctx. Covers option RPC serialization and
// rollback, sessionless pick retention, command-list change detection and the
// mode-versus-configOptions sources without a live chat.

import assert from "node:assert/strict";
import type { GenerationOwner } from "../src/chat/chatTypes.js";
import { configOptionViewsV2, type SessionOptionsView, type SlashCommandView } from "../src/domain/acpProjection.js";
import { set as setPatch } from "../src/protocol/normalized.js";
import { createRequestTracker } from "../src/chat/requestTracker.js";
import { createSessionOptionsState } from "../src/chat/sessionOptionsCache.js";
import { createSessionRouter } from "../src/subagents/router.js";
import { noopLog } from "../src/util/log.js";
import { deferred } from "./support/deferred.js";
import { fakePeer } from "./support/fakePeer.js";
import { legacyModesView, optionsViewConfigs } from "./support/sessionUpdates.js";

const v1Options = (currentValue = "x"): SessionOptionsView => ({
  source: "configOptions",
  options: [{
    id: "model",
    name: "Model",
    currentValue,
    values: [{ value: "x", label: "Small" }, { value: "y", label: "Large" }],
  }],
});

const v2Select = (currentValue: string) => ({
  configId: "mode",
  name: "Mode",
  type: "select",
  currentValue,
  options: [{ value: "ask", name: "Ask" }, { value: "code", name: "Code" }],
});

function makeOwner(version: 1 | 2, sessionId: string | undefined): GenerationOwner {
  const owner: GenerationOwner = {
    identity: { chatId: "fake-chat", generation: 1 },
    tracker: createRequestTracker(noopLog),
    cancellation: new AbortController(),
    retired: false,
    pendingUpdates: [],
    foregroundSeen: false,
    interactions: [],
    answered: [],
    answeredElicitations: [],
    router: createSessionRouter(() => sessionId),
  };
  if (sessionId !== undefined) owner.sessionId = sessionId;
  return owner;
}

type Records = {
  commands: SlashCommandView[][];
  metas: number;
  persisted: (SessionOptionsView | undefined)[];
  logs: string[];
  configCalls: string[];
  modeCalls: string[];
};

type Harness = {
  cache: ReturnType<typeof createSessionOptionsState>;
  records: Records;
  owner: GenerationOwner;
};

function makeHarness(options: {
  version?: 1 | 2;
  view?: SessionOptionsView;
  sessionId?: string;
  setConfigOption?: (params: { configId: string; value: string }) => Promise<{ configOptions?: unknown }> | { configOptions?: unknown };
  setMode?: (sessionId: string, modeId: string) => Promise<void>;
} = {}): Harness {
  const records: Records = { commands: [], metas: 0, persisted: [], logs: [], configCalls: [], modeCalls: [] };
  const owner = makeOwner(options.version ?? 1, options.sessionId);
  const peer = fakePeer(options.version ?? 1);
  peer.setConfigOption = async (params) => {
    records.configCalls.push(`${params.configId}=${params.value}`);
    return options.setConfigOption?.(params as { configId: string; value: string }) ?? {};
  };
  if (options.setMode !== undefined) {
    peer.setMode = async (sessionId, modeId) => {
      records.modeCalls.push(`${sessionId}:${modeId}`);
      await options.setMode!(sessionId, modeId);
    };
  }
  owner.connection = { peer, close: () => {} };
  let current: GenerationOwner | undefined = owner;
  const cache = createSessionOptionsState({
    chatId: "fake-chat",
    cwd: "/ws",
    deps: {
      log: noopLog,
      onCommands: (commands) => records.commands.push(commands),
      onSessionOptions: (view) => { records.persisted.push(view); },
      onSessionInfo: (info) => { if (info.meta) records.metas += 1; },
    },
    owns: (candidate) => candidate === current && !candidate.retired,
    protocolVersionOf: (candidate) => candidate.connection?.peer.protocolVersion,
    current: () => current,
    spawnedFingerprint: () => "fp",
  });
  if (options.view !== undefined) cache.setSessionOptions(options.view);
  return { cache, records, owner };
}

describe("session options cache (8D3)", () => {
  it("serializes option RPCs in order and replaces the view with the authoritative list", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const h = makeHarness({
      view: v1Options(),
      sessionId: "s1",
      setConfigOption: async (params) => {
        await gate;
        return {
          configOptions: [{
            id: "model", name: "Model", type: "select", currentValue: params.value,
            options: [{ value: "x", name: "Small" }, { value: "y", name: "Large" }],
          }],
        };
      },
    });
    const first = h.cache.setOption("model", "y");
    const second = h.cache.setOption("model", "x");
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(h.records.configCalls, ["model=y"], "the second pick waits for the first");
    release();
    assert.deepEqual(await first, { ok: true });
    assert.deepEqual(await second, { ok: true });
    assert.deepEqual(h.records.configCalls, ["model=y", "model=x"]);
    const view = h.cache.sessionOptions();
    assert.ok(view?.source === "configOptions");
    assert.equal(view.options[0]?.currentValue, "x", "the last authoritative response wins");
    assert.equal(h.records.metas, 2, "each successful pick commits exactly one meta");
    assert.equal(h.records.persisted.length, 2, "each successful pick refreshes the cache");
  });

  it("keeps the last authoritative view when the RPC fails", async () => {
    const h = makeHarness({
      view: v1Options("x"),
      sessionId: "s1",
      setConfigOption: async () => { throw new Error("agent refused"); },
    });
    assert.deepEqual(await h.cache.setOption("model", "y"), { ok: false, reason: "agent refused" });
    assert.deepEqual(h.cache.sessionOptions(), v1Options("x"), "no optimistic value survives a failure");
    assert.equal(h.records.metas, 1, "the failure still asks the renderer to re-read the host view");
  });

  it("retains sessionless picks until the authoritative capture replaces the view", async () => {
    const h = makeHarness();
    assert.deepEqual(await h.cache.setOption("model", "y"), { ok: true });
    assert.equal(h.cache.pendingOptionPicks().get("model"), "y", "the pick is recorded before the session");
    assert.equal(h.cache.sessionOptions(), undefined, "nothing captured yet");

    h.cache.captureSessionLists(h.owner, {
      configOptions: [{
        id: "model", name: "Model", type: "select", currentValue: "x",
        options: [{ value: "x", name: "Small" }, { value: "y", name: "Large" }],
      }],
    });
    const view = h.cache.sessionOptions();
    assert.ok(view?.source === "configOptions");
    assert.equal(h.cache.pendingOptionPicks().get("model"), "y", "capture alone does not drop the pick");
    h.cache.pendingOptionPicks().clear();
    assert.equal(h.cache.pendingOptionPicks().size, 0, "the setup path clears captured picks explicitly");
  });

  describe("while a new session gets its picks", () => {
    const setup = { configOptions: [{
      id: "model", name: "Model", type: "select", currentValue: "x",
      options: [{ value: "x", name: "Small" }, { value: "y", name: "Large" }],
    }] };
    const value = (h: Harness) => optionsViewConfigs(h.cache.sessionOptions())?.options[0]?.currentValue;

    it("a refusal keeps what the agent reported meanwhile", async () => {
      const gate = deferred<void>();
      const h = makeHarness({ setConfigOption: async () => { await gate.promise; throw new Error("no"); } });
      await h.cache.setOption("model", "x");
      h.owner.sessionId = "s1";
      const adopted = h.cache.adoptNewSession(h.owner, setup, {
        takesInitialOptions: false, signal: new AbortController().signal, abandonIfSuperseded: () => {}, drainPending: () => {},
      });
      h.cache.applyOptionsOp({ kind: "options", configOptions: optionsViewConfigs(v1Options("y"))!.options });
      gate.resolve();
      await adopted;
      assert.equal(value(h), "y");
    });

    it("a change the user made is still sent when the first message is given up", async () => {
      const gate = deferred<void>();
      const h = makeHarness({ setConfigOption: async () => { await gate.promise; return {}; } });
      await h.cache.setOption("model", "y");
      h.owner.sessionId = "s1";
      const adopted = h.cache.adoptNewSession(h.owner, setup, {
        takesInitialOptions: false, signal: new AbortController().signal,
        abandonIfSuperseded: () => { throw new Error("given up"); }, drainPending: () => {},
      });
      const newer = h.cache.setOption("model", "x");
      gate.resolve();
      await assert.rejects(adopted!, /given up/);
      assert.deepEqual(await newer, { ok: true });
      assert.deepEqual(h.records.configCalls, ["model=y", "model=x"]);
      assert.equal(value(h), "x");
    });

    it("does not cache optimistic picks for an agent without sessionOptions until the RPC confirms them", async () => {
      const gate = deferred<void>();
      const h = makeHarness({ setConfigOption: async () => { await gate.promise; return {}; } });
      await h.cache.setOption("model", "y");
      h.owner.sessionId = "s1";
      const adopted = h.cache.adoptNewSession(h.owner, setup, {
        takesInitialOptions: false, signal: new AbortController().signal, abandonIfSuperseded: () => {}, drainPending: () => {},
      });
      assert.deepEqual(h.records.persisted, [], "the unconfirmed pick is not in the per-agent cache");
      gate.resolve();
      await adopted;
      assert.equal(value(h), "y");
      assert.equal(h.records.persisted.length, 1, "the settled RPC commits the authoritative view");
    });

    it("still caches the captured options for an agent without sessionOptions when no pick is pending", () => {
      const h = makeHarness();
      const adopted = h.cache.adoptNewSession(h.owner, setup, {
        takesInitialOptions: false, signal: new AbortController().signal, abandonIfSuperseded: () => {}, drainPending: () => {},
      });
      assert.equal(adopted, undefined, "no pick means no await hop");
      assert.equal(h.records.persisted.length, 1);
      assert.equal(value(h), "x");
    });
  });

  it("folds a sessionless pick into an existing view locally", async () => {
    const h = makeHarness({ view: v1Options("x") });
    assert.deepEqual(await h.cache.setOption("model", "y"), { ok: true });
    const view = h.cache.sessionOptions();
    assert.ok(view?.source === "configOptions");
    assert.equal(view.options[0]?.currentValue, "y", "the pending pick shows immediately");
    assert.equal(h.cache.pendingOptionPicks().get("model"), "y");
  });

  it("pushes commands only when the advertised list changes", () => {
    const h = makeHarness({ version: 2 });
    h.cache.applyCommandsOp({ kind: "commands", commands: [{ name: "build", description: "Build" }] });
    h.cache.applyCommandsOp({ kind: "commands", commands: [{ name: "build", description: "Build" }] });
    assert.equal(h.records.commands.length, 1, "an identical list does not re-push");
    h.cache.applyCommandsOp({ kind: "commands", commands: [{ name: "test", description: "Test" }] });
    assert.equal(h.records.commands.length, 2, "a changed list pushes once");
    assert.deepEqual(h.cache.availableCommands()?.map((command) => command.name), ["test"]);
    h.cache.applyCommandsOp({ kind: "commands", commands: [] });
    assert.deepEqual(h.cache.availableCommands(), [], "an empty router list is a full-list replacement");
    assert.deepEqual(h.records.commands.at(-1), [], "the empty list still reaches the cache seam");
  });

  it("capture only: neither protocol emits meta or a cache write", () => {
    const v1 = makeHarness({ version: 1 });
    v1.cache.captureSessionLists(v1.owner, { modes: { currentModeId: "m1", availableModes: [{ id: "m1", name: "Plan" }] } });
    const v2 = makeHarness({ version: 2 });
    v2.cache.captureSessionLists(v2.owner, { configOptions: [v2Select("ask")] });
    for (const h of [v1, v2]) {
      assert.equal(h.records.metas, 0, "capture never pushes meta — the caller commits");
      assert.deepEqual(h.records.persisted, [], "capture never writes the cache");
    }
    v1.cache.commitOptions();
    assert.equal(v1.records.metas, 1, "one commit, one meta");
    assert.deepEqual(v1.records.persisted, [v1.cache.sessionOptions()]);
  });

  it("captures v1 never-both options and v2 tagged commands", () => {
    const h = makeHarness({ version: 2 });
    h.cache.captureSessionLists(h.owner, {
      configOptions: [v2Select("ask")],
      availableCommands: [{ type: "command", name: "test", description: "Run the tests" }],
    });
    const view = h.cache.sessionOptions();
    assert.ok(view?.source === "configOptions");
    assert.equal(view.options[0]?.id, "mode");
    assert.deepEqual(h.cache.availableCommands()?.map((command) => command.name), ["test"]);

    const v1 = makeHarness({ version: 1 });
    v1.cache.captureSessionLists(v1.owner, { modes: { currentModeId: "m1", availableModes: [{ id: "m1", name: "Plan" }] } });
    assert.deepEqual(v1.cache.sessionOptions(), {
      source: "modes",
      currentId: "m1",
      available: [{ id: "m1", name: "Plan" }],
    });
  });

  it("projects the v2 group name as label and falls back to the groupId", () => {
    const h = makeHarness({ version: 2 });
    h.cache.captureSessionLists(h.owner, {
      configOptions: [{
        configId: "model",
        name: "Model",
        type: "select",
        currentValue: "a",
        options: [
          { groupId: "named", name: "Named models", options: [{ value: "a", name: "A" }] },
          { groupId: "key-only", options: [{ value: "b", name: "B" }] },
        ],
      }],
    });
    const view = h.cache.sessionOptions();
    assert.ok(view?.source === "configOptions");
    assert.deepEqual(view.options[0]?.values, [
      { value: "a", label: "A", group: "Named models" },
      { value: "b", label: "B", group: "key-only" },
    ]);
  });

  it("a successful RPC commits: cache write plus exactly one meta (v1 and v2)", async () => {
    const v1 = makeHarness({
      view: v1Options(),
      sessionId: "s1",
      setConfigOption: async () => ({ configOptions: [{ id: "model", name: "Model", type: "select", currentValue: "y",
        options: [{ value: "x", name: "Small" }, { value: "y", name: "Large" }, { value: "z", name: "Huge" }] }] }),
    });
    const before1 = v1.records.metas;
    assert.deepEqual(await v1.cache.setOption("model", "y"), { ok: true });
    assert.equal(v1.records.metas - before1, 1, "setOption adds no second meta on success");
    assert.equal(v1.records.persisted.length, 1);
    assert.deepEqual(v1.records.persisted[0], v1.cache.sessionOptions(), "the cache holds the replacement list");
    assert.equal(optionsViewConfigs(v1.records.persisted[0])?.options[0]?.values.length, 3);

    const v2 = makeHarness({
      version: 2,
      view: { source: "configOptions", options: [{ id: "mode", name: "Mode", currentValue: "ask", values: [{ value: "ask", label: "Ask" }, { value: "code", label: "Code" }] }] },
      sessionId: "s1",
      setConfigOption: async () => ({ configOptions: [v2Select("code")] }),
    });
    const before2 = v2.records.metas;
    assert.deepEqual(await v2.cache.setOption("mode", "code"), { ok: true });
    assert.equal(v2.records.metas - before2, 1);
    assert.deepEqual(v2.records.persisted, [v2.cache.sessionOptions()]);
    assert.equal(optionsViewConfigs(v2.records.persisted[0])?.options[0]?.currentValue, "code");

    const legacy = makeHarness({ view: legacyModesView(), sessionId: "s1", setMode: async () => {} });
    assert.deepEqual(await legacy.cache.runOptionRpc(legacy.owner, "mode", "m2", new AbortController().signal), { ok: true });
    assert.equal(legacy.records.metas, 1, "a legacy set_mode success commits too");
    assert.equal(legacy.records.persisted[0]?.source, "modes");
  });

  it("a failed RPC emits nothing by itself", async () => {
    const h = makeHarness({ view: v1Options("x"), sessionId: "s1", setConfigOption: async () => { throw new Error("agent refused"); } });
    assert.deepEqual(await h.cache.runOptionRpc(h.owner, "model", "y", new AbortController().signal), { ok: false, reason: "agent refused" });
    assert.equal(h.records.metas, 0, "the caller restores the view before notifying");
    assert.deepEqual(h.records.persisted, []);
  });

  it("a sessionless pick emits meta but never writes the cache", async () => {
    const h = makeHarness({ view: v1Options("x") });
    assert.deepEqual(await h.cache.setOption("model", "y"), { ok: true });
    assert.equal(h.records.metas, 1, "the optimistic pick re-projects");
    assert.deepEqual(h.records.persisted, [], "an unconfirmed pick must not become the prefill");
    assert.deepEqual(h.cache.commitOptions({ persist: false }), undefined);
    assert.equal(h.records.metas, 2);
    assert.deepEqual(h.records.persisted, [], "persist: false is meta only");
  });

  it("authoritative update ops commit the new view", () => {
    const v1 = makeHarness({ version: 1, view: v1Options("x") });
    const configOptions = [{ ...optionsViewConfigs(v1Options("y"))!.options[0]!, values: [{ value: "x", label: "Small" }, { value: "y", label: "Large" }, { value: "z", label: "Huge" }] }];
    v1.cache.applyOptionsOp({ kind: "options", configOptions } as never);
    assert.equal(v1.records.metas, 1);
    assert.deepEqual(v1.records.persisted, [v1.cache.sessionOptions()]);
    v1.cache.applyOptionsOp({ kind: "options", currentModeId: "m2" });
    assert.equal(v1.records.metas, 1, "an ignored legacy mode patch changes nothing");

    const modes = makeHarness({ version: 1, view: legacyModesView() });
    modes.cache.applyOptionsOp({ kind: "options", currentModeId: "m2" });
    assert.deepEqual(modes.records.persisted, [{ ...legacyModesView(), currentId: "m2" }], "a legacy mode update is persisted too");
    assert.equal(modes.records.metas, 1);

    const v2 = makeHarness({ version: 2, view: v1Options() });
    v2.cache.applyOptionsOp({ kind: "options", configOptions: configOptionViewsV2([v2Select("code")]) });
    assert.equal(v2.records.metas, 1);
    assert.deepEqual(v2.records.persisted, [v2.cache.sessionOptions()]);
    assert.equal(optionsViewConfigs(v2.records.persisted[0])?.options[0]?.currentValue, "code");
  });

  it("applies legacy mode picks through set_mode and rejects other ids", async () => {
    const h = makeHarness({
      view: legacyModesView(),
      sessionId: "s1",
      setMode: async () => {},
    });
    assert.deepEqual(await h.cache.setOption("mode", "m2"), { ok: true });
    assert.deepEqual(h.records.modeCalls, ["s1:m2"]);
    assert.deepEqual(h.records.configCalls, [], "a legacy mode pick never uses set_config_option");
    const view = h.cache.sessionOptions();
    assert.ok(view?.source === "modes");
    assert.equal(view.currentId, "m2", "the success confirms the picked mode");

    assert.deepEqual(
      await h.cache.setOption("model", "y"),
      { ok: false, reason: "legacy modes expose a single mode picker" },
    );
  });

  it("projects configOptions updates and keeps legacy mode patches from forking the view", () => {
    const h = makeHarness({ version: 2 });
    h.cache.setSessionOptions(v1Options());
    h.cache.applyOptionsOp({ kind: "options", configOptions: configOptionViewsV2([v2Select("code")]) });
    const view = h.cache.sessionOptions();
    assert.ok(view?.source === "configOptions");
    assert.equal(view.options[0]?.currentValue, "code");

    const before = h.cache.sessionOptions();
    h.cache.applyOptionsOp({ kind: "options", currentModeId: "legacy" });
    assert.deepEqual(h.cache.sessionOptions(), before, "configOptions stay authoritative over mode patches");
  });
});
