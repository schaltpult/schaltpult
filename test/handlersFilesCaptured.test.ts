// 8E1 (R-1): files/captured/tool handler unit tests through a fake ctx.

import assert from "node:assert/strict";
import { createCapturedBodyStore } from "../src/host/capturedBodyStore.js";
import type { AuthorizedCommand } from "../src/server/authority/types.js";
import type { ToolItem } from "../src/timeline/types.js";
import { createFakeProject, createFakeProjects, type FakeProject, type FakeRoot } from "./support/fakeRootChannel.js";
import {
  createFilesCapturedHandlers,
  type FilesCapturedHandlers,
  type FilesCapturedHandlersCtx,
} from "../src/server/handlers/filesCaptured.js";
import type { Log } from "../src/util/log.js";
import { sinkLog } from "./support/recordingLog.js";
import { createWorkQueue } from "./support/workQueue.js";

type Authorized<C extends AuthorizedCommand["command"]> = Extract<AuthorizedCommand, { command: C }>;

function toolItem(): ToolItem {
  return {
    type: "tool",
    id: "row-1",
    toolCallId: "tool-1",
    title: "",
    kind: "other",
    status: "done",
    content: "",
    html: "",
    rawInput: "input",
    canCancel: true,
    locations: [{ path: "/work/p1/a.ts", line: 3 }],
    diffs: [{
      path: "a.ts",
      oldText: "old",
      newText: "new",
      oldTruncated: false,
      newTruncated: false,
      oldHtml: "old",
      newHtml: "new",
      previewHtml: "",
    }],
  };
}

type Fixture = {
  handlers: FilesCapturedHandlers;
  frames: unknown[];
  logs: string[];
  project: FakeProject;
  flush(): Promise<void>;
};

type FixtureOptions = {
  /** Root seed for the default fake project p1. */
  roots?: readonly FakeRoot[];
  /** Complete projects override (for an unknown-runtime case). */
  projects?: ReturnType<typeof createFakeProjects>;
  project?: FakeProject;
  log?: Log;
  refusals?: Partial<FilesCapturedHandlersCtx["refusals"]>;
  deps?: Partial<FilesCapturedHandlersCtx["deps"]>;
};

function fixture(options: FixtureOptions = {}): Fixture {
  const frames: unknown[] = [];
  const logs: string[] = [];
  const project = options.project
    ?? createFakeProject("p1", options.roots ?? [{ chatId: "chat-1", items: [toolItem()] }]);
  const queue = createWorkQueue();
  const ctx: FilesCapturedHandlersCtx = {
    deps: {
      projects: options.projects ?? createFakeProjects(project),
      ...options.deps,
    },
    capturedStore: createCapturedBodyStore(),
    tabId: "tab-1",
    send: message => { frames.push(message); },
    post: message => { frames.push(message); },
    log: options.log ?? sinkLog((line) => { logs.push(line); }),
    runSafely: queue.runSafely,
    refusals: {
      projectPathField: raw => (typeof raw === "string" ? { path: raw } : {}),
      capturedRetry: () => {},
      capturedRefusal: (projectId, chatId, toolCallId, field, reason) => {
        frames.push({ t: "captured/refused", projectId, chatId, toolCallId, field, reason });
      },
      capturedCopyOutcome: () => {},
      ...options.refusals,
    },
    displayedChildIdFor: () => undefined,
  };
  const handlers = createFilesCapturedHandlers(ctx);
  return { handlers, frames, logs, project, flush: queue.flush };
}

const BODY: Authorized<"captured/body"> = {
  command: "captured/body",
  target: { kind: "chat", projectId: "p1", chatId: "chat-1" },
  payload: { toolCallId: "tool-1", field: "input" },
};

const OPEN: Authorized<"tool/open-location"> = {
  command: "tool/open-location",
  target: { kind: "chat", projectId: "p1", chatId: "chat-1" },
  intent: { command: "tool/open-location", chatId: "chat-1", toolCallId: "tool-1", locationIndex: 0 },
};

describe("8E1 filesCaptured handlers", () => {
  it("logs and answers nothing for files/read and files/list on an unknown runtime", () => {
    const fx = fixture({ projects: createFakeProjects() });
    fx.handlers.handle({ command: "files/read", target: { kind: "files", projectId: "p1" }, payload: { path: "a.ts" } });
    fx.handlers.handle({ command: "files/list", target: { kind: "files", projectId: "p1" }, payload: { path: "" } });
    assert.deepEqual(fx.frames, []);
    assert.deepEqual(fx.logs, ["channel: files/read for an unknown runtime", "channel: files/list for an unknown runtime"]);
  });

  it("a refused files/read returns the typed project failure for the boundary (4F)", async () => {
    const fx = fixture();
    const outcome = await fx.handlers.handle({
      command: "files/read",
      target: { kind: "files", projectId: "p1" },
      payload: { path: "a.ts" },
    }) as { code?: string; scope?: unknown; key?: string; params?: unknown };
    assert.equal((fx.frames[0] as { t?: unknown }).t, "files/refused");
    assert.equal(outcome.code, "files.refused");
    assert.deepEqual(outcome.scope, { kind: "project", projectId: "p1" });
    assert.equal(outcome.key, "files-refused:tab-1:read:a.ts");
    assert.deepEqual(outcome.params, { reason: "project-changed", request: "read", path: "a.ts" });
  });

  it("mints a captured body for a live row", () => {
    const fx = fixture();
    fx.handlers.handle(BODY);
    const answer = fx.frames[0] as { t?: unknown; token?: unknown; field?: unknown };
    assert.equal(answer.t, "captured/answer");
    assert.equal(answer.field, "input");
    assert.equal(typeof answer.token, "string");
  });

  it("refuses a captured body for a missing row", () => {
    const fx = fixture();
    fx.handlers.handle({ ...BODY, payload: { toolCallId: "absent", field: "input" } });
    assert.equal((fx.frames[0] as { t?: unknown }).t, "captured/refused");
    assert.equal((fx.frames[0] as { reason?: unknown }).reason, "missing");
  });

  it("copies a raw side and reports the page verdict", () => {
    const fx = fixture();
    fx.handlers.handle({
      command: "captured/body",
      target: { kind: "chat", projectId: "p1", chatId: "chat-1" },
      payload: { toolCallId: "tool-1", field: "input" },
    });
    const token = (fx.frames[0] as { token: string }).token;
    fx.handlers.handle({
      command: "captured/copy",
      target: { kind: "chat", projectId: "p1", chatId: "chat-1" },
      payload: { toolCallId: "tool-1", field: "input", token },
    });
    assert.equal((fx.frames[1] as { t?: unknown }).t, "captured/copy-text");
    assert.equal((fx.frames[1] as { text?: unknown }).text, "input");
    fx.handlers.handle({
      command: "captured/copy-result",
      target: { kind: "chat", projectId: "p1", chatId: "chat-1" },
      payload: { toolCallId: "tool-1", field: "input", outcome: "copied" },
    });
    assert.equal((fx.frames[2] as { t?: unknown }).t, "captured/copy-outcome");
    assert.equal((fx.frames[2] as { outcome?: unknown }).outcome, "copied");
  });

  it("opens a contained stored location and refuses an unknown chat", () => {
    const fx = fixture();
    fx.handlers.handle(OPEN);
    assert.deepEqual(fx.frames[0], { t: "files/open", projectId: "p1", path: "a.ts", line: 3 });
    fx.handlers.handle({
      ...OPEN,
      target: { kind: "chat", projectId: "p1", chatId: "absent" },
    });
    assert.deepEqual(fx.frames[1], { t: "files/refused", projectId: "p1", request: "read", reason: "unusable-location" });
  });

  it("logs tool/open-location for an unknown runtime", () => {
    const fx = fixture({ projects: createFakeProjects() });
    fx.handlers.handle(OPEN);
    assert.deepEqual(fx.frames, []);
    assert.deepEqual(fx.logs, ["channel: tool/open-location for an unknown runtime"]);
  });

  it("logs tool/cancel-item for an unknown chat", async () => {
    const fx = fixture({ roots: [] });
    fx.handlers.handle({
      command: "tool/cancel-item",
      target: { kind: "chat", projectId: "p1", chatId: "absent" },
      intent: { command: "tool/cancel-item", chatId: "absent", toolRowId: "row-1" },
    });
    await fx.flush();
    assert.deepEqual(fx.logs, ["channel: tool/cancel-item for an unknown chat"]);
  });

  it("re-reads the advertised row for tool/cancel-item", async () => {
    const fx = fixture();
    fx.handlers.handle({
      command: "tool/cancel-item",
      target: { kind: "chat", projectId: "p1", chatId: "chat-1" },
      intent: { command: "tool/cancel-item", chatId: "chat-1", toolRowId: "row-1" },
    });
    await fx.flush();
    assert.deepEqual(fx.project.effects.cancels, ["row-1"]);
  });
});
