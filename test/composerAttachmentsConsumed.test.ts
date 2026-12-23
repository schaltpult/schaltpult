// F14: the VS Code composer consumes only the resolved attachment ids on every
// send route (direct, queue, next); unconsumed chips stay attached.

import assert from "node:assert/strict";
import type { ComposerHandlerCtx } from "../src/vscode/handlers/composer.js";
import type { AttachmentDraft } from "../src/attachments/attachmentDraft.js";

const Module = require("node:module") as {
  _load: (this: unknown, request: string, ...rest: unknown[]) => unknown;
};
const createComposerHandlers = (() => {
  const original = Module._load;
  Module._load = function (this: unknown, request: string, ...rest: unknown[]) {
    if (request === "vscode") return {};
    return original.apply(this, [request, ...rest]);
  };
  try {
    return (require("../src/vscode/handlers/composer.js") as typeof import("../src/vscode/handlers/composer.js")).createComposerHandlers;
  } finally {
    Module._load = original;
  }
})();

function draft(id: string): AttachmentDraft {
  return { id, name: `${id}.txt`, fsPath: `/w/${id}.txt`, uri: `file:///w/${id}.txt` };
}

function harness(options: { busy?: boolean; protocolVersion?: number; inFlight?: boolean; attachments?: AttachmentDraft[] } = {}) {
  const busy = options.busy ?? false;
  const protocolVersion = options.protocolVersion ?? 1;
  const inFlight = options.inFlight ?? false;
  let attachments = [...(options.attachments ?? [draft("att-1"), draft("att-2")])];
  const enqueued: { route: string; text: string; ids: string[] }[] = [];
  const sent: { text: string; ids: string[] }[] = [];
  let attachmentPosts = 0;
  const chat = {
    busyForSend: () => busy,
    protocolVersion: () => protocolVersion,
    requestInFlight: () => inFlight,
    enqueuePrompt: (text: string, list: readonly AttachmentDraft[]) => {
      enqueued.push({ route: "queue", text, ids: list.map((a) => a.id) });
    },
    enqueueNextPrompt: (text: string, list: readonly AttachmentDraft[]) => {
      enqueued.push({ route: "next", text, ids: list.map((a) => a.id) });
    },
  };
  const ctx = {
    deps: {
      registry: { get: (id: string) => (id === "c" ? { chat } : undefined) },
      log: { error: () => {}, warn: () => {}, info: () => {}, debug: () => {} },
      chatService: {
        submitPrompt: async (_chatId: string, text: string, list: readonly AttachmentDraft[]) => {
          sent.push({ text, ids: list.map((a) => a.id) });
          return { status: "sent", chatId: "c", firstPrompt: false };
        },
      },
    },
    display: {
      setDraft: () => {},
      draftOf: () => "",
      attachmentsOf: () => attachments,
      setAttachments: (_id: string, list: readonly AttachmentDraft[]) => { attachments = [...list]; },
    },
    statusSink: { clear: () => true, raise: () => undefined },
    STATUS_ID: "panel",
    attachmentNotices: new Map(),
    attachmentLedger: { nextPickerRejection: () => 0, remember: () => {}, rememberNotAdded: () => {}, clear: () => {} },
    post: () => {},
    postAttachments: () => { attachmentPosts += 1; },
    postQueuedPrompts: () => {},
    recoveryKindOf: () => "none",
  } as unknown as ComposerHandlerCtx;
  const handlers = createComposerHandlers(ctx);
  return {
    send: (intent: Record<string, unknown>) =>
      handlers["chat/send"]!({ command: "chat/send", chatId: "c", ...intent } as never),
    attachmentIds: () => attachments.map((a) => a.id),
    attachmentPosts: () => attachmentPosts,
    enqueued,
    sent,
  };
}

describe("F14 composer attachment consumption by consumed id", () => {
  it("direct send consumes only the resolved ids", async () => {
    const h = harness();
    await h.send({ text: "hi", attachmentIds: ["att-1"] });
    assert.deepEqual(h.sent, [{ text: "hi", ids: ["att-1"] }]);
    assert.deepEqual(h.attachmentIds(), ["att-2"]);
    assert.ok(h.attachmentPosts() >= 1);
  });

  it("queue route consumes only the resolved ids", async () => {
    const h = harness({ busy: true });
    await h.send({ text: "/compact", attachmentIds: ["att-1"] });
    assert.deepEqual(h.enqueued, [{ route: "queue", text: "/compact", ids: ["att-1"] }]);
    assert.deepEqual(h.attachmentIds(), ["att-2"]);
    assert.equal(h.attachmentPosts(), 1);
  });

  it("next route consumes only the resolved ids", async () => {
    const h = harness({ busy: true, protocolVersion: 2, inFlight: true });
    await h.send({ text: "/compact", mode: "send-now", attachmentIds: ["att-1"] });
    assert.deepEqual(h.enqueued, [{ route: "next", text: "/compact", ids: ["att-1"] }]);
    assert.deepEqual(h.attachmentIds(), ["att-2"]);
    assert.equal(h.attachmentPosts(), 1);
  });

  it("a text-only slash command leaves every attached chip in place on queue", async () => {
    const h = harness({ busy: true });
    await h.send({ text: "/compact" });
    assert.deepEqual(h.enqueued, [{ route: "queue", text: "/compact", ids: [] }]);
    assert.deepEqual(h.attachmentIds(), ["att-1", "att-2"]);
    assert.equal(h.attachmentPosts(), 0);
  });
});
