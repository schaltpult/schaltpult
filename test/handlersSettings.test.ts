// 8E1 (R-1): settings handler unit tests through a fake ctx.

import assert from "node:assert/strict";
import type { AuthorizedCommand } from "../src/server/authority/types.js";
import type { SettingsProjection } from "../src/server/settings.js";
import type { SettingsMutationResult } from "../src/server/settingsStore.js";
import { createRecordingLog, type RecordingLog } from "./support/recordingLog.js";
import {
  createSettingsHandlers,
  type SettingsHandlers,
  type SettingsHandlersCtx,
} from "../src/server/handlers/settings.js";

type Authorized<C extends AuthorizedCommand["command"]> = Extract<AuthorizedCommand, { command: C }>;

const PROJECTION: SettingsProjection = {
  autoApprovePermissions: { value: "ask", scope: "default", entryRevision: null, layers: {} },
  busySendMode: { value: "queue", scope: "default", entryRevision: null, layers: {} },
  inactivityWarningSeconds: { value: 300, scope: "default", entryRevision: null, layers: {} },
  promptHistory: { value: "save", scope: "default", entryRevision: null, layers: {} },
  logLevel: { value: "info", scope: "default", entryRevision: null, layers: {} },
};

function fixture(result: SettingsMutationResult = {
  ok: true,
  entryRevision: "entry-1",
  revision: "rev-1",
  created: false,
}): {
  handlers: SettingsHandlers;
  frames: unknown[];
  recorded: RecordingLog;
  publishes: string[];
} {
  const frames: unknown[] = [];
  const recorded = createRecordingLog();
  const publishes: string[] = [];
  const ctx: SettingsHandlersCtx = {
    deps: {
      settings: {
        save: async () => result,
        remove: async () => result,
      },
    },
    send: message => { frames.push(message); },
    log: recorded.log,
    runSafely: (_label, work) => { void work; },
    settingsProjectionFor: () => ({ revision: "rev-1", settings: PROJECTION }),
    publishSettingsEverywhere: changed => { publishes.push(`all:${changed.join(",")}`); },
    publishSettingsScoped: (projectId, changed) => { publishes.push(`${projectId}:${changed.join(",")}`); },
  };
  return { handlers: createSettingsHandlers(ctx), frames, recorded, publishes };
}

const SAVE: Authorized<"settings/save"> = {
  command: "settings/save",
  target: { kind: "settings", projectId: "p1" },
  payload: { scope: "project", key: "inactivityWarningSeconds", value: 600, expectedRevision: null },
};

const REMOVE: Authorized<"settings/remove"> = {
  command: "settings/remove",
  target: { kind: "settings", projectId: "p1" },
  payload: { scope: "project", key: "inactivityWarningSeconds", expectedRevision: null },
};

describe("8E1 settings handlers", () => {
  it("answers settings/read with the management projection", () => {
    const fx = fixture();
    fx.handlers.handle({ command: "settings/read", target: { kind: "settings", projectId: "p1" } });
    assert.deepEqual(fx.frames, [{ t: "settings/management", projectId: "p1", revision: "rev-1", settings: PROJECTION }]);
  });

  it("answers nothing when the settings surface is not wired", () => {
    const frames: unknown[] = [];
    const recorded = createRecordingLog();
    const handlers = createSettingsHandlers({
      deps: {},
      send: message => { frames.push(message); },
      log: recorded.log,
      runSafely: (_label, work) => { void work; },
      settingsProjectionFor: () => undefined,
      publishSettingsEverywhere: () => {},
      publishSettingsScoped: () => {},
    });
    handlers.handle({ command: "settings/read", target: { kind: "settings", projectId: "p1" } });
    handlers.handle(SAVE);
    handlers.handle(REMOVE);
    assert.deepEqual(frames, []);
    assert.equal(recorded.entries.length, 3);
    assert.equal(recorded.entries.every(entry => entry.level === "warn"), true);
  });

  it("answers nothing when the projection is absent although the surface is wired", () => {
    const frames: unknown[] = [];
    const handlers = createSettingsHandlers({
      deps: { settings: { save: async () => { throw new Error("unused"); }, remove: async () => { throw new Error("unused"); } } },
      send: message => { frames.push(message); },
      log: createRecordingLog().log,
      runSafely: (_label, work) => { void work; },
      settingsProjectionFor: () => undefined,
      publishSettingsEverywhere: () => {},
      publishSettingsScoped: () => {},
    });
    handlers.handle({ command: "settings/read", target: { kind: "settings", projectId: "p1" } });
    assert.deepEqual(frames, []);
  });

  it("answers settings/save and publishes the scoped change", async () => {
    const fx = fixture();
    fx.handlers.handle(SAVE);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(fx.frames, [{ t: "settings/saved", scope: "project", key: "inactivityWarningSeconds", entryRevision: "entry-1", revision: "rev-1" }]);
    assert.deepEqual(fx.publishes, ["p1:inactivityWarningSeconds"]);
  });

  it("answers a rejected settings/save", async () => {
    const fx = fixture({ ok: false, reason: "stale", entryRevision: null, revision: "rev-2", current: 300 });
    fx.handlers.handle(SAVE);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(fx.frames, [{
      t: "settings/rejected",
      operation: "save",
      scope: "project",
      key: "inactivityWarningSeconds",
      reason: "stale",
      entryRevision: null,
      revision: "rev-2",
      current: 300,
    }]);
    assert.deepEqual(fx.publishes, []);
  });

  it("answers settings/remove and publishes the scoped change", async () => {
    const fx = fixture();
    fx.handlers.handle(REMOVE);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(fx.frames, [{ t: "settings/removed", scope: "project", key: "inactivityWarningSeconds", entryRevision: "entry-1", revision: "rev-1" }]);
    assert.deepEqual(fx.publishes, ["p1:inactivityWarningSeconds"]);
  });

  it("publishes a global save to every project", async () => {
    const fx = fixture();
    fx.handlers.handle({ ...SAVE, payload: { ...SAVE.payload, scope: "global" } });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(fx.publishes, ["all:inactivityWarningSeconds"]);
  });

  it("answers a global logLevel save and publishes it everywhere", async () => {
    const fx = fixture();
    fx.handlers.handle({
      command: "settings/save",
      target: { kind: "settings", projectId: null },
      payload: { scope: "global", key: "logLevel", value: "debug", expectedRevision: null },
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(fx.frames, [{ t: "settings/saved", scope: "global", key: "logLevel", entryRevision: "entry-1", revision: "rev-1" }]);
    assert.deepEqual(fx.publishes, ["all:logLevel"]);
  });

  it("answers a global logLevel remove and publishes it everywhere", async () => {
    const fx = fixture();
    fx.handlers.handle({
      command: "settings/remove",
      target: { kind: "settings", projectId: null },
      payload: { scope: "global", key: "logLevel", expectedRevision: "entry-1" },
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(fx.frames, [{ t: "settings/removed", scope: "global", key: "logLevel", entryRevision: "entry-1", revision: "rev-1" }]);
    assert.deepEqual(fx.publishes, ["all:logLevel"]);
  });

  it("forwards a global logLevel save and remove to the settings surface", async () => {
    const requests: unknown[] = [];
    const handlers = createSettingsHandlers({
      deps: {
        settings: {
          save: async request => {
            requests.push(request);
            return { ok: true, entryRevision: "entry-1", revision: "rev-1", created: false };
          },
          remove: async request => {
            requests.push(request);
            return { ok: true, entryRevision: null, revision: "rev-2", created: false };
          },
        },
      },
      send: () => {},
      log: createRecordingLog().log,
      runSafely: (_label, work) => { void work; },
      settingsProjectionFor: () => ({ revision: "rev-1", settings: PROJECTION }),
      publishSettingsEverywhere: () => {},
      publishSettingsScoped: () => {},
    });
    handlers.handle({
      command: "settings/save",
      target: { kind: "settings", projectId: null },
      payload: { scope: "global", key: "logLevel", value: "warn", expectedRevision: null },
    });
    handlers.handle({
      command: "settings/remove",
      target: { kind: "settings", projectId: null },
      payload: { scope: "global", key: "logLevel", expectedRevision: "entry-1" },
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(requests, [
      { projectId: "", scope: "global", key: "logLevel", value: "warn", expectedRevision: null },
      { projectId: "", scope: "global", key: "logLevel", expectedRevision: "entry-1" },
    ]);
  });
});
