// W4 S-4 characterisation: chat/option-select through both host adapters.

import assert from "node:assert/strict";
import { createChatHandlers, type ChatHandlerCtx } from "../src/vscode/handlers/chat.js";
import { createChatComposerHandlers } from "../src/server/handlers/chatComposer.js";
import type { ChatComposerHandlersCtx } from "../src/server/handlers/chatComposerCtx.js";

const OPTIONS = {
  source: "configOptions" as const,
  options: [{ id: "model", name: "Model", currentValue: "a", values: [{ value: "a", label: "A" }, { value: "b", label: "B" }] }],
};

type SetResult = { ok: true } | { ok: false; reason: string };

function panelRun(configId: string, chatPresent: boolean, result: SetResult) {
  const cleared: string[] = [];
  const frames: unknown[] = [];
  const chat = {
    sessionOptions: () => OPTIONS,
    setOption: async () => result,
  };
  const handlers = createChatHandlers({
    deps: { registry: { get: (id: string) => (id === "c" && chatPresent ? { chat } : undefined) } },
    messageCenter: { clear: (key: string) => { cleared.push(key); return true; } },
    post: (frame: unknown) => frames.push(frame),
  } as unknown as ChatHandlerCtx);
  return (async () => {
    const out = await handlers["chat/option-select"]!({ chatId: "c", configId, value: "b" } as never);
    return { cleared, frames, out };
  })();
}

function serverRun(configId: string, chatPresent: boolean, result: SetResult, withCenter = true) {
  const cleared: string[] = [];
  const frames: unknown[] = [];
  const logs: string[] = [];
  const chat = {
    sessionOptions: () => OPTIONS,
    setOption: async () => result,
  };
  const runtime = {
    projectId: "p1",
    application: () => ({ registry: { get: (id: string) => (id === "c" && chatPresent ? { chat } : undefined) } }),
  };
  const center = { clear: (key: string) => { cleared.push(key); return true; }, raise: () => undefined };
  const handlers = createChatComposerHandlers({
    deps: {
      projects: { get: (id: string) => (id === "p1" ? runtime : undefined) },
      projectEvents: {},
    },
    ingress: {},
    send: (frame: unknown) => frames.push(frame),
    post: (frame: unknown) => frames.push(frame),
    log: {
      error: (line: string) => logs.push(line),
      warn: (line: string) => logs.push(line),
      info: (line: string) => logs.push(line),
      debug: (line: string) => logs.push(line),
    },
    centerOf: () => (withCenter ? center : undefined),
    tabId: "tab-1",
  } as unknown as ChatComposerHandlersCtx);
  return (async () => {
    const out = await handlers.handle({
      command: "chat/option-select",
      target: { kind: "chat", projectId: "p1", chatId: "c" },
      intent: { command: "chat/option-select", chatId: "c", configId, value: "b" },
    } as never, {});
    return { cleared, frames, out, logs };
  })();
}

describe("w4 option-select characterisation", () => {
  it("native panel: clear failure, name, setOption, post frame, return failure", async () => {
    assert.deepEqual(await panelRun("model", true, { ok: true }), {
      cleared: ["option-rejected:c"], frames: [], out: undefined,
    });
    assert.deepEqual(await panelRun("model", true, { ok: false, reason: "nope" }), {
      cleared: ["option-rejected:c"],
      frames: [{ t: "option-error", chatId: "c", optionName: "Model", reason: "nope" }],
      out: {
        ok: false,
        failure: {
          code: "option.rejected",
          params: { optionName: "Model", reason: "nope" },
          scope: { kind: "field", chatId: "c", field: "option:model" },
          key: "option-rejected:c",
        },
      },
    });
    assert.deepEqual(await panelRun("other", true, { ok: false, reason: "bad" }), {
      cleared: ["option-rejected:c"],
      frames: [{ t: "option-error", chatId: "c", optionName: "other", reason: "bad" }],
      out: {
        ok: false,
        failure: {
          code: "option.rejected",
          params: { optionName: "other", reason: "bad" },
          scope: { kind: "field", chatId: "c", field: "option:other" },
          key: "option-rejected:c",
        },
      },
    });
    assert.deepEqual(await panelRun("model", false, { ok: true }), {
      cleared: [], frames: [], out: undefined,
    });
  });

  it("server: tab-scoped clear/failure, frame, and unknown-chat log", async () => {
    assert.deepEqual(await serverRun("model", true, { ok: true }), {
      cleared: ["option-rejected:c:tab:tab-1"], frames: [], out: undefined, logs: [],
    });
    assert.deepEqual(await serverRun("model", true, { ok: false, reason: "nope" }), {
      cleared: ["option-rejected:c:tab:tab-1"],
      frames: [{ t: "option-error", chatId: "c", optionName: "Model", reason: "nope" }],
      out: {
        ok: false,
        failure: {
          code: "option.rejected",
          params: { optionName: "Model", reason: "nope" },
          scope: { kind: "field", chatId: "c", field: "option:model" },
          key: "option-rejected:c:tab:tab-1",
        },
      },
      logs: [],
    });
    assert.deepEqual(await serverRun("other", true, { ok: false, reason: "bad" }, false), {
      cleared: [],
      frames: [{ t: "option-error", chatId: "c", optionName: "other", reason: "bad" }],
      out: {
        ok: false,
        failure: {
          code: "option.rejected",
          params: { optionName: "other", reason: "bad" },
          scope: { kind: "field", chatId: "c", field: "option:other" },
          key: "option-rejected:c:tab:tab-1",
        },
      },
      logs: [],
    });
    assert.deepEqual(await serverRun("model", false, { ok: true }), {
      cleared: [], frames: [], out: undefined, logs: ["channel: chat/option-select for an unknown chat"],
    });
  });
});
