// Extracted from ./handlersSettings.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 8E1 (R-1): settings handler unit tests through a fake ctx.

import assert from "node:assert/strict";
import type { AuthorizedCommand } from "../src/server/authority/types.js";
import type { SettingsProjection } from "../src/server/settings.js";
import type { SettingsMutationResult } from "../src/server/settingsStore.js";
import {
  createSettingsHandlers,
  type SettingsHandlers,
  type SettingsHandlersCtx,
} from "../src/server/handlers/settings.js";

type Authorized<C extends AuthorizedCommand["command"]> = Extract<AuthorizedCommand, { command: C }>;

const PROJECTION: SettingsProjection = {
  autoApprovePermissions: { value: "ask", scope: "default", entryRevision: null, layers: {} },
  inactivityWarningSeconds: { value: 300, scope: "default", entryRevision: null, layers: {} },
};

function fixture(result: SettingsMutationResult = {
  ok: true,
  entryRevision: "entry-1",
  revision: "rev-1",
  created: false,
}): {
  handlers: SettingsHandlers;
  frames: unknown[];
  logs: string[];
  publishes: string[];
} {
  const frames: unknown[] = [];
  const logs: string[] = [];
  const publishes: string[] = [];
  const ctx: SettingsHandlersCtx = {
    deps: {
      settings: {
        save: async () => result,
        remove: async () => result,
      },
    },
    send: message => { frames.push(message); },
    log: line => { logs.push(line); },
    runSafely: (_label, work) => { void work; },
    settingsProjectionFor: () => ({ revision: "rev-1", settings: PROJECTION }),
    publishSettingsEverywhere: changed => { publishes.push(`all:${changed.join(",")}`); },
    publishSettingsScoped: (projectId, changed) => { publishes.push(`${projectId}:${changed.join(",")}`); },
  };
  return { handlers: createSettingsHandlers(ctx), frames, logs, publishes };
}

describe("8E1 settings handlers", () => {

  it("rejects a command outside the family at compile time", () => {
    const fx = fixture();
    const outside: Authorized<"files/read"> = {
      command: "files/read",
      target: { kind: "files", projectId: "p1" },
      payload: { path: "a.ts" },
    };
    // @ts-expect-error files/read is outside the settings family
    fx.handlers.handle(outside);
    assert.ok(fx.handlers);
  });
});
