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
import type { Log } from "../src/util/log.js";
import { createWorkQueue } from "./support/workQueue.js";

type Authorized<C extends AuthorizedCommand["command"]> = Extract<AuthorizedCommand, { command: C }>;

const PROJECTION: SettingsProjection = {
  autoApprovePermissions: { value: "ask", scope: "default", entryRevision: null, layers: {} },
  busySendMode: { value: "queue", scope: "default", entryRevision: null, layers: {} },
  inactivityWarningSeconds: { value: 300, scope: "default", entryRevision: null, layers: {} },
  promptHistory: { value: "save", scope: "default", entryRevision: null, layers: {} },
  keepUnsent: { value: "save", scope: "default", entryRevision: null, layers: {} },
  logLevel: { value: "info", scope: "default", entryRevision: null, layers: {} },
};

type Fixture = {
  handlers: SettingsHandlers;
  frames: unknown[];
  recorded: RecordingLog;
  publishes: string[];
  flush(): Promise<void>;
};

type FixtureOptions = {
  result?: SettingsMutationResult;
  /** Leave the settings surface unwired (deps has no settings). */
  unwired?: boolean;
  /** When false, settingsProjectionFor answers undefined. */
  projected?: boolean;
  deps?: SettingsHandlersCtx["deps"];
  log?: Log;
};

function fixture(options: FixtureOptions = {}): Fixture {
  const result = options.result ?? {
    ok: true,
    entryRevision: "entry-1",
    revision: "rev-1",
    created: false,
  };
  const frames: unknown[] = [];
  const recorded = createRecordingLog();
  const publishes: string[] = [];
  const queue = createWorkQueue();
  const deps: SettingsHandlersCtx["deps"] = options.unwired
    ? {}
    : options.deps ?? {
      settings: {
        save: async () => result,
        remove: async () => result,
      },
    };
  const ctx: SettingsHandlersCtx = {
    deps,
    send: message => { frames.push(message); },
    log: options.log ?? recorded.log,
    runSafely: queue.runSafely,
    settingsProjectionFor: () => (options.projected === false ? undefined : { revision: "rev-1", settings: PROJECTION }),
    publishSettingsEverywhere: changed => { publishes.push(`all:${changed.join(",")}`); },
    publishSettingsScoped: (projectId, changed) => { publishes.push(`${projectId}:${changed.join(",")}`); },
  };
  return { handlers: createSettingsHandlers(ctx), frames, recorded, publishes, flush: queue.flush };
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
    const fx = fixture({ unwired: true });
    fx.handlers.handle({ command: "settings/read", target: { kind: "settings", projectId: "p1" } });
    fx.handlers.handle(SAVE);
    fx.handlers.handle(REMOVE);
    assert.deepEqual(fx.frames, []);
    assert.equal(fx.recorded.entries.length, 3);
    assert.equal(fx.recorded.entries.every(entry => entry.level === "warn"), true);
  });

  it("answers nothing when the projection is absent although the surface is wired", () => {
    const fx = fixture({ projected: false });
    fx.handlers.handle({ command: "settings/read", target: { kind: "settings", projectId: "p1" } });
    assert.deepEqual(fx.frames, []);
  });

  it("answers settings/save and publishes the scoped change", async () => {
    const fx = fixture();
    fx.handlers.handle(SAVE);
    await fx.flush();
    assert.deepEqual(fx.frames, [{ t: "settings/saved", scope: "project", key: "inactivityWarningSeconds", entryRevision: "entry-1", revision: "rev-1" }]);
    assert.deepEqual(fx.publishes, ["p1:inactivityWarningSeconds"]);
  });

  it("answers a rejected settings/save", async () => {
    const fx = fixture({ result: { ok: false, reason: "stale", entryRevision: null, revision: "rev-2", current: 300 } });
    fx.handlers.handle(SAVE);
    await fx.flush();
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
    await fx.flush();
    assert.deepEqual(fx.frames, [{ t: "settings/removed", scope: "project", key: "inactivityWarningSeconds", entryRevision: "entry-1", revision: "rev-1" }]);
    assert.deepEqual(fx.publishes, ["p1:inactivityWarningSeconds"]);
  });

  it("answers a global logLevel save and publishes it everywhere", async () => {
    const fx = fixture();
    fx.handlers.handle({
      command: "settings/save",
      target: { kind: "settings", projectId: null },
      payload: { scope: "global", key: "logLevel", value: "debug", expectedRevision: null },
    });
    await fx.flush();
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
    await fx.flush();
    assert.deepEqual(fx.frames, [{ t: "settings/removed", scope: "global", key: "logLevel", entryRevision: "entry-1", revision: "rev-1" }]);
    assert.deepEqual(fx.publishes, ["all:logLevel"]);
  });

  it("forwards a global logLevel save and remove to the settings surface", async () => {
    const requests: unknown[] = [];
    const fx = fixture({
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
    });
    fx.handlers.handle({
      command: "settings/save",
      target: { kind: "settings", projectId: null },
      payload: { scope: "global", key: "logLevel", value: "warn", expectedRevision: null },
    });
    fx.handlers.handle({
      command: "settings/remove",
      target: { kind: "settings", projectId: null },
      payload: { scope: "global", key: "logLevel", expectedRevision: "entry-1" },
    });
    await fx.flush();
    assert.deepEqual(requests, [
      { projectId: "", scope: "global", key: "logLevel", value: "warn", expectedRevision: null },
      { projectId: "", scope: "global", key: "logLevel", expectedRevision: "entry-1" },
    ]);
  });
});
