// Extracted from ./handlersDiagnostics.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 8E1 (R-1): diagnostics/traffic/report handler unit tests through a fake ctx.

import assert from "node:assert/strict";
import type { AuthorizedCommand } from "../src/server/authority/types.js";
import { createStandalonePorts } from "../src/server/standalonePorts.js";
import type { StandaloneReport } from "../src/server/standaloneReport.js";
import { createFakeProject, createFakeProjects } from "./support/fakeRootChannel.js";
import {
  createDiagnosticsHandlers,
  type DiagnosticsHandlers,
  type DiagnosticsHandlersCtx,
} from "../src/server/handlers/diagnostics.js";

type Authorized<C extends AuthorizedCommand["command"]> = Extract<AuthorizedCommand, { command: C }>;

const REPORT: StandaloneReport = {
  server: { platform: "test", arch: "test", pathDirs: [], clientVersion: "test" },
};

function fixture(overrides: Partial<DiagnosticsHandlersCtx> = {}): {
  handlers: DiagnosticsHandlers;
  frames: unknown[];
  logs: string[];
  reportCalls: Array<string | undefined>;
} {
  const frames: unknown[] = [];
  const logs: string[] = [];
  const reportCalls: Array<string | undefined> = [];
  const ctx: DiagnosticsHandlersCtx = {
    deps: {
      projects: createFakeProjects(createFakeProject("p1"), createFakeProject("p2")),
      ports: createStandalonePorts({ log: () => {}, clientVersion: "test" }),
      reportFor: async projectId => {
        reportCalls.push(projectId);
        return REPORT;
      },
    },
    send: message => { frames.push(message); },
    log: line => { logs.push(line); },
    runSafely: (_label, work) => { void work; },
    state: { boundProjectId: "p1" },
    ...overrides,
  };
  return { handlers: createDiagnosticsHandlers(ctx), frames, logs, reportCalls };
}

describe("8E1 diagnostics handlers", () => {

  it("rejects a command outside the family at compile time", () => {
    const fx = fixture();
    const outside: Authorized<"chat/draft"> = {
      command: "chat/draft",
      target: { kind: "chat", projectId: "p1", chatId: "c1" },
      intent: { command: "chat/draft", chatId: "c1", text: "" },
    };
    // @ts-expect-error chat/draft is outside the diagnostics family
    fx.handlers.handle(outside);
    assert.ok(fx.handlers);
  });
});
