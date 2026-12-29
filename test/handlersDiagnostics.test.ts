// 8E1 (R-1): diagnostics/traffic/report handler unit tests through a fake ctx.

import assert from "node:assert/strict";
import { createStandalonePorts } from "../src/server/standalonePorts.js";
import { noopLog } from "../src/util/log.js";
import { createRecordingLog } from "./support/recordingLog.js";
import type { StandaloneReport } from "../src/server/standaloneReport.js";
import { createFakeProject, createFakeProjects } from "./support/fakeRootChannel.js";
import {
  createDiagnosticsHandlers,
  type DiagnosticsHandlers,
  type DiagnosticsHandlersCtx,
} from "../src/server/handlers/diagnostics.js";
import { createWorkQueue } from "./support/workQueue.js";

const REPORT: StandaloneReport = {
  server: { platform: "test", arch: "test", pathDirs: [], clientVersion: "test" },
};

function fixture(overrides: Partial<DiagnosticsHandlersCtx> = {}): {
  handlers: DiagnosticsHandlers;
  frames: unknown[];
  reportCalls: Array<string | undefined>;
  flush(): Promise<void>;
} {
  const frames: unknown[] = [];
  const log = createRecordingLog();
  const reportCalls: Array<string | undefined> = [];
  const queue = createWorkQueue();
  const ctx: DiagnosticsHandlersCtx = {
    deps: {
      projects: createFakeProjects(createFakeProject("p1"), createFakeProject("p2")),
      ports: createStandalonePorts({ log: noopLog, clientVersion: "test" }),
      reportFor: async projectId => {
        reportCalls.push(projectId);
        return REPORT;
      },
    },
    send: message => { frames.push(message); },
    log: log.log,
    runSafely: queue.runSafely,
    state: { boundProjectId: "p1" },
    ...overrides,
  };
  return { handlers: createDiagnosticsHandlers(ctx), frames, reportCalls, flush: queue.flush };
}

describe("8E1 diagnostics handlers", () => {
  it("answers an unbound diagnostics read with the explicit refusal frame", () => {
    const fx = fixture({ state: { boundProjectId: undefined } });
    fx.handlers.handle({ command: "diagnostics/read", target: { kind: "diagnostics", projectId: null } }, {});
    assert.deepEqual(fx.frames, [{
      t: "diagnostics",
      projectId: null,
      refused: true,
      reason: "unbound",
      entries: [],
      truncated: { project: 0, chat: 0 },
      limits: { project: 0, chat: 0 },
    }]);
  });

  it("answers a foreign diagnostics read without project data", () => {
    const fx = fixture();
    fx.handlers.handle({ command: "diagnostics/read", target: { kind: "diagnostics", projectId: "p2" } }, {});
    assert.equal((fx.frames[0] as { refused?: unknown }).refused, true);
    assert.equal((fx.frames[0] as { reason?: unknown }).reason, "foreign");
  });

  it("answers a successful diagnostics read from the bound project", () => {
    const fx = fixture();
    fx.handlers.handle({ command: "diagnostics/read", target: { kind: "diagnostics", projectId: "p1" } }, {});
    assert.deepEqual(fx.frames, [{
      t: "diagnostics",
      projectId: "p1",
      entries: [],
      truncated: { project: 0, chat: 0 },
      limits: { project: 0, chat: 0 },
    }]);
  });

  it("answers an unbound traffic read with bound: false", () => {
    const fx = fixture({ state: { boundProjectId: undefined } });
    fx.handlers.handle({ command: "traffic/read", target: { kind: "traffic", projectId: null } }, {});
    assert.deepEqual(fx.frames, [{ t: "traffic", projectId: null, enabled: false, lines: [], dropped: 0, bound: false }]);
  });

  it("answers traffic/enable, disable and clear from the bound ring", () => {
    const fx = fixture();
    fx.handlers.handle({ command: "traffic/enable", target: { kind: "project", projectId: "p1" } }, {});
    assert.equal((fx.frames[0] as { enabled?: unknown }).enabled, true);
    fx.handlers.handle({ command: "traffic/disable", target: { kind: "project", projectId: "p1" } }, {});
    assert.equal((fx.frames[1] as { enabled?: unknown }).enabled, false);
    fx.handlers.handle({ command: "traffic/clear", target: { kind: "project", projectId: "p1" } }, {});
    assert.deepEqual((fx.frames[2] as { lines?: unknown }).lines, []);
  });

  it("serves report/read for the bound project and refuses a foreign claim", async () => {
    const fx = fixture();
    fx.handlers.handle({ command: "report/read", target: { kind: "report", projectId: "p1" } }, {});
    await fx.flush();
    assert.deepEqual(fx.reportCalls, ["p1"]);
    assert.equal((fx.frames[0] as { t?: unknown }).t, "report");

    fx.handlers.handle({ command: "report/read", target: { kind: "report", projectId: "p2" } }, {});
    await fx.flush();
    assert.deepEqual(fx.reportCalls, ["p1", undefined]);
    assert.equal((fx.frames[1] as { refused?: unknown }).refused, true);
  });

  it("answers report/read with failed when no source is wired", async () => {
    const fx = fixture({ deps: {
      projects: createFakeProjects(createFakeProject("p1")),
      ports: createStandalonePorts({ log: noopLog, clientVersion: "test" }),
    } });
    fx.handlers.handle({ command: "report/read", target: { kind: "report", projectId: null } }, {});
    await fx.flush();
    assert.deepEqual(fx.frames, [{ t: "report", failed: true }]);
  });
});
