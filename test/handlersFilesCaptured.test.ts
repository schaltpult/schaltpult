// 8E1 (R-1): files/captured/tool handler unit tests through a fake ctx.

import assert from "node:assert/strict";
import { createCapturedBodyStore } from "../src/host/capturedBodyStore.js";
import type { AuthorizedCommand } from "../src/server/authority/types.js";
import type { ToolItem } from "../src/timeline/types.js";
import { createFakeProject, createFakeProjects } from "./support/fakeRootChannel.js";
import {
  createFilesCapturedHandlers,
  type FilesCapturedHandlers,
  type FilesCapturedHandlersCtx,
} from "../src/server/handlers/filesCaptured.js";
import { noopLog, type Log } from "../src/util/log.js";
const collectLog = (sink: (line: string) => void): Log => ({ error: sink, warn: sink, info: sink, debug: sink });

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
};

function fixture(withRoot = true): Fixture {
  const frames: unknown[] = [];
  const logs: string[] = [];
  const project = createFakeProject("p1", withRoot ? [{ chatId: "chat-1", items: [toolItem()] }] : []);
  const ctx: FilesCapturedHandlersCtx = {
    deps: {
      projects: createFakeProjects(project),
    },
    capturedStore: createCapturedBodyStore(),
    tabId: "tab-1",
    send: message => { frames.push(message); },
    post: message => { frames.push(message); },
    log: collectLog((line) => { logs.push(line); }),
    runSafely: (_label, work) => { void work; },
    refusals: {
      projectPathField: raw => (typeof raw === "string" ? { path: raw } : {}),
      capturedRetry: () => {},
      capturedRefusal: (projectId, chatId, toolCallId, side, reason) => {
        frames.push({ t: "captured/refused", projectId, chatId, toolCallId, side, reason });
      },
      capturedCopyOutcome: () => {},
    },
    displayedChildIdFor: () => undefined,
  };
  const handlers = createFilesCapturedHandlers(ctx);
  return { handlers, frames, logs };
}

const BODY: Authorized<"captured/body"> = {
  command: "captured/body",
  target: { kind: "chat", projectId: "p1", chatId: "chat-1" },
  payload: { toolCallId: "tool-1", diffIndex: 0 },
};

const OPEN: Authorized<"tool/open-location"> = {
  command: "tool/open-location",
  target: { kind: "chat", projectId: "p1", chatId: "chat-1" },
  intent: { command: "tool/open-location", chatId: "chat-1", toolCallId: "tool-1", locationIndex: 0 },
};

describe("8E1 filesCaptured handlers", () => {
  it("logs and answers nothing for files/read and files/list on an unknown runtime", () => {
    const frames: unknown[] = [];
    const logs: string[] = [];
    const handlers = createFilesCapturedHandlers({
      deps: { projects: createFakeProjects() },
      capturedStore: createCapturedBodyStore(),
      tabId: "tab-1",
      send: message => { frames.push(message); },
      post: message => { frames.push(message); },
      log: collectLog((line) => { logs.push(line); }),
      runSafely: (_label, work) => { void work; },
      refusals: {
        projectPathField: () => ({}),
        capturedRetry: () => {},
        capturedRefusal: () => {},
        capturedCopyOutcome: () => {},
      },
      displayedChildIdFor: () => undefined,
    });
    handlers.handle({ command: "files/read", target: { kind: "files", projectId: "p1" }, payload: { path: "a.ts" } });
    handlers.handle({ command: "files/list", target: { kind: "files", projectId: "p1" }, payload: { path: "" } });
    assert.deepEqual(frames, []);
    assert.deepEqual(logs, ["channel: files/read for an unknown runtime", "channel: files/list for an unknown runtime"]);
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

  it("mints a captured diff body for a live row", () => {
    const fx = fixture();
    fx.handlers.handle(BODY);
    const answer = fx.frames[0] as { t?: unknown; token?: unknown; kind?: unknown };
    assert.equal(answer.t, "captured/answer");
    assert.equal(answer.kind, "diff");
    assert.equal(typeof answer.token, "string");
  });

  it("refuses a captured body for a missing row", () => {
    const fx = fixture();
    fx.handlers.handle({ ...BODY, payload: { toolCallId: "absent", diffIndex: 0 } });
    assert.equal((fx.frames[0] as { t?: unknown }).t, "captured/refused");
    assert.equal((fx.frames[0] as { reason?: unknown }).reason, "missing");
  });

  it("resolves a minted diff handle twice", () => {
    const fx = fixture();
    fx.handlers.handle(BODY);
    const token = (fx.frames[0] as { token: string }).token;
    fx.handlers.handle({
      command: "captured/resolve",
      target: { kind: "chat", projectId: "p1", chatId: "chat-1" },
      payload: { toolCallId: "tool-1", diffIndex: 0, token },
    });
    assert.equal((fx.frames[1] as { t?: unknown }).t, "captured/body");
    assert.equal((fx.frames[1] as { oldText?: unknown }).oldText, "old");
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

  it("refuses a copy of a diff side as unavailable", () => {
    const fx = fixture();
    fx.handlers.handle(BODY);
    const token = (fx.frames[0] as { token: string }).token;
    fx.handlers.handle({
      command: "captured/copy",
      target: { kind: "chat", projectId: "p1", chatId: "chat-1" },
      payload: { toolCallId: "tool-1", diffIndex: 0, token },
    });
    assert.equal((fx.frames[1] as { reason?: unknown }).reason, "unavailable");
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
    const frames: unknown[] = [];
    const logs: string[] = [];
    const handlers = createFilesCapturedHandlers({
      deps: { projects: createFakeProjects() },
      capturedStore: createCapturedBodyStore(),
      tabId: "tab-1",
      send: message => { frames.push(message); },
      post: message => { frames.push(message); },
      log: collectLog((line) => { logs.push(line); }),
      runSafely: (_label, work) => { void work; },
      refusals: {
        projectPathField: () => ({}),
        capturedRetry: () => {},
        capturedRefusal: () => {},
        capturedCopyOutcome: () => {},
      },
      displayedChildIdFor: () => undefined,
    });
    handlers.handle(OPEN);
    assert.deepEqual(frames, []);
    assert.deepEqual(logs, ["channel: tool/open-location for an unknown runtime"]);
  });

  it("logs tool/cancel-item for an unknown chat", async () => {
    const logs: string[] = [];
    const handlers = createFilesCapturedHandlers({
      deps: { projects: createFakeProjects(createFakeProject("p1")) },
      capturedStore: createCapturedBodyStore(),
      tabId: "tab-1",
      send: () => {},
      post: () => {},
      log: collectLog((line) => { logs.push(line); }),
      runSafely: (_label, work) => { void work; },
      refusals: {
        projectPathField: () => ({}),
        capturedRetry: () => {},
        capturedRefusal: () => {},
        capturedCopyOutcome: () => {},
      },
      displayedChildIdFor: () => undefined,
    });
    handlers.handle({
      command: "tool/cancel-item",
      target: { kind: "chat", projectId: "p1", chatId: "absent" },
      intent: { command: "tool/cancel-item", chatId: "absent", toolRowId: "row-1" },
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(logs, ["channel: tool/cancel-item for an unknown chat"]);
  });

  it("re-reads the advertised row for tool/cancel-item", async () => {
    const project = createFakeProject("p1", [{ chatId: "chat-1", items: [toolItem()] }]);
    const handlers = createFilesCapturedHandlers({
      deps: { projects: createFakeProjects(project) },
      capturedStore: createCapturedBodyStore(),
      tabId: "tab-1",
      send: () => {},
      post: () => {},
      log: noopLog,
      runSafely: (_label, work) => { void work; },
      refusals: {
        projectPathField: () => ({}),
        capturedRetry: () => {},
        capturedRefusal: () => {},
        capturedCopyOutcome: () => {},
      },
      displayedChildIdFor: () => undefined,
    });
    handlers.handle({
      command: "tool/cancel-item",
      target: { kind: "chat", projectId: "p1", chatId: "chat-1" },
      intent: { command: "tool/cancel-item", chatId: "chat-1", toolRowId: "row-1" },
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(project.effects.cancels, ["row-1"]);
  });
});
