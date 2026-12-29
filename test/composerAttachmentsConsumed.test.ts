// F14: the VS Code composer consumes only the resolved attachment ids on every
// send route (direct, queue, next); unconsumed chips stay attached.

import type { Submission } from "../src/chat/submission.js";
import assert from "node:assert/strict";
import type { ComposerHandlerCtx } from "../src/vscode/handlers/composer.js";
import type { AttachmentDraft } from "../src/attachments/attachmentDraft.js";
import { createChatDisplayStore } from "../src/wire/panelState.js";
import { fakeChat } from "./support/fakeChat.js";
import { loadWithVscodeStub } from "./support/vscodeStub.js";

const composerPath = require.resolve("../src/vscode/handlers/composer.js");
const createComposerHandlers = loadWithVscodeStub(
  { api: {}, bust: [composerPath] },
  () => (require(composerPath) as typeof import("../src/vscode/handlers/composer.js")).createComposerHandlers,
);

function draft(id: string): AttachmentDraft {
  return { id, name: `${id}.txt`, size: 1, kind: "file", bytes: new Uint8Array(1) };
}

function harness(options: { busy?: boolean; protocolVersion?: 1 | 2; inFlight?: boolean; attachments?: AttachmentDraft[] } = {}) {
  const busy = options.busy ?? false;
  const protocolVersion = options.protocolVersion ?? 1;
  const inFlight = options.inFlight ?? false;
  const display = createChatDisplayStore();
  display.setAttachments("c", options.attachments ?? [draft("att-1"), draft("att-2")]);
  const enqueued: { route: string; text: string; ids: string[] }[] = [];
  const sent: { text: string; ids: string[] }[] = [];
  let attachmentPosts = 0;
  const chat = fakeChat({
    busyForSend: () => busy,
    protocolVersion: () => protocolVersion,
    requestInFlight: () => inFlight,
    enqueuePrompt: ({ text, attachments: list = [] }: Submission) => {
      enqueued.push({ route: "queue", text, ids: list.map((a) => a.id) });
      return { count: 0, items: [] };
    },
    enqueueNextPrompt: ({ text, attachments: list = [] }: Submission) => {
      enqueued.push({ route: "next", text, ids: list.map((a) => a.id) });
      return { count: 0, items: [] };
    },
  });
  const ctx: ComposerHandlerCtx = {
    // The handler reads only registry.get, log.warn and chatService.submitPrompt.
    deps: {
      registry: { get: (id: string) => (id === "c" ? { chatId: "c", agentName: "a", cwd: "/w", chat } : undefined) },
      log: { error: () => {}, warn: () => {}, info: () => {}, debug: () => {} },
      chatService: {
        submitPrompt: async (_chatId: string, text: string, list?: readonly AttachmentDraft[]) => {
          sent.push({ text, ids: (list ?? []).map((a) => a.id) });
          return { status: "sent", chatId: "c", firstPrompt: false };
        },
      },
    } as unknown as ComposerHandlerCtx["deps"],
    display,
    statusSink: { clear: () => true, raise: () => undefined },
    STATUS_ID: "panel",
    attachmentLedger: { nextPickerRejection: () => 0, remember: () => {}, rememberNotAdded: () => {}, clear: () => {} },
    post: () => {},
    postAttachments: () => { attachmentPosts += 1; },
    postQueuedPrompts: () => {},
    recoveryKindOf: () => "none",
    titleOf: (_chatId, agentName) => agentName,
  };
  const handlers = createComposerHandlers(ctx);
  return {
    send: (intent: { text: string; attachmentIds?: string[] }) =>
      handlers["chat/send"]({ command: "chat/send", chatId: "c", ...intent }),
    attachmentIds: () => display.attachmentsOf("c").map((a) => a.id),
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

  it("a text-only slash command leaves every attached chip in place on queue", async () => {
    const h = harness({ busy: true });
    await h.send({ text: "/compact" });
    assert.deepEqual(h.enqueued, [{ route: "queue", text: "/compact", ids: [] }]);
    assert.deepEqual(h.attachmentIds(), ["att-1", "att-2"]);
    assert.equal(h.attachmentPosts(), 0);
  });
});
