// W4 S-4 characterisation: the three routeSubmission input builders (acceptance
// flow, failed-work retry, VS Code chat/send) across the routing inputs.

import assert from "node:assert/strict";
import { createSubmissionFlow } from "../src/application/submissionFlow.js";
import { createFailedWorkStore } from "../src/application/failedWork.js";
import { createStoppedWorkStore } from "../src/application/stoppedWork.js";
import { createByteOwnership } from "../src/application/byteOwnership.js";
import { createFailedWorkRecovery } from "../src/server/failedWorkRecovery.js";
import { createEmitter } from "../src/util/emitter.js";
import type { ComposerHandlerCtx } from "../src/vscode/handlers/composer.js";
import { completeChat } from "./support/fakeChat.js";
import { noopLog } from "../src/util/log.js";
import type { FailedWorkChange } from "../src/server/projectTypes.js";
import type { SubmissionMode } from "../src/wire/protocol.js";

// Load the VS Code handler family without the real vscode host module; the
// chat/send route path never touches the vscode API.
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

type Route = "queue" | "next" | "send";
const routeOf = (busy: boolean, version: number | undefined, inFlight: boolean, mode: SubmissionMode | undefined, queueAvailable: boolean): Route => {
  if (mode === "send-now") {
    if (version !== 2) return queueAvailable && busy ? "queue" : "send";
    if (inFlight) return queueAvailable ? "next" : "send";
    return "send";
  }
  return queueAvailable && busy ? "queue" : "send";
};

describe("w4 routeSubmission input characterisation", () => {
  it("submission flow acceptance routes every mode/version/in-flight/queue-available cell", async () => {
    const modes: Array<SubmissionMode | undefined> = ["queue", "send-now", undefined];
    const versions: Array<number | undefined> = [1, 2, undefined];
    for (const queueAvailable of [true, false]) {
      for (const busy of [true, false]) {
        for (const version of versions) {
          for (const inFlight of [true, false]) {
            for (const mode of modes) {
              const calls: string[] = [];
              const chat = completeChat<Record<string, unknown>>({
                busyForSend: () => busy,
                protocolVersion: () => version,
                requestInFlight: () => inFlight,
                state: () => ({ sessionId: undefined }),
                enqueuePrompt: () => { calls.push("queue"); },
                enqueueNextPrompt: () => { calls.push("next"); },
                prompt: async () => { calls.push("send"); return undefined; },
                appendNotice: () => {},
              });
              const entry = { chatId: "c", agentName: "agent", cwd: "/w", chat };
              const flow = createSubmissionFlow({
                registry: { get: (id: string) => (id === "c" ? entry : undefined) } as never,
                log: noopLog,
                ...(queueAvailable ? { onSubmissionSettled: () => {} } : {}),
                onSubmissionSent: () => {},
              });
              const outcome = await flow.acceptSubmission({
                chatId: "c",
                text: "hi",
                actionId: "a1",
                draftRevision: 1,
                identity: { runtimeId: "r", projectId: "p", tabId: "t" },
                ...(mode !== undefined ? { mode } : {}),
              });
              if (!queueAvailable && busy) {
                assert.deepEqual(outcome, { status: "refused", chatId: "c", reason: "busy" });
                assert.deepEqual(calls, []);
              } else {
                assert.equal(outcome.status === "refused", false, `not refused for ${JSON.stringify({ busy, version, inFlight, mode, queueAvailable })}`);
                assert.deepEqual(calls, [routeOf(busy, version, inFlight, mode, queueAvailable)]);
              }
            }
          }
        }
      }
    }
  });

  it("failed-work retry forces send-now with the queue available", async () => {
    for (const requestInFlight of [true, false]) {
      for (const busy of [true, false]) {
        for (const protocolVersion of [2, 1]) {
          const calls: string[] = [];
          const failedWork = createFailedWorkStore();
          const failedWorkListeners = createEmitter<[FailedWorkChange]>();
          const added = failedWork.add({
            projectId: "p1",
            chatId: "c1",
            actionId: "act-1",
            agentName: "Agent",
            text: "hello",
            attachments: [],
            reason: "original",
            outcome: "uncertain",
            via: "direct",
            idempotencyKey: "key-1",
          });
          assert.equal(added.kind, "added");
          if (added.kind !== "added") throw new Error("expected failed item");
          const chat = {
            state: () => ({ binding: { state: "established" }, lifecycle: { phase: "ready" } }),
            protocolVersion: () => protocolVersion,
            busyForSend: () => busy,
            requestInFlight: () => requestInFlight,
            enqueueNextPrompt: () => { calls.push("next"); return { count: 0, items: [] }; },
            prompt: async () => { calls.push("send"); },
          };
          const recovery = createFailedWorkRecovery({
            projectId: "p1",
            app: () => ({ registry: { get: (chatId: string) => (chatId === "c1" ? { chat } : undefined) } }) as never,
            failedWork,
            stoppedWork: createStoppedWorkStore(),
            bytes: createByteOwnership({ runtimeTag: "5eed0002" }),
            failedWorkListeners,
            retrying: new Set<string>(),
            previousStoppedRecord: () => undefined,
          });
          const outcome = await recovery.retryFailed({ tabId: "tab-1", chatId: "c1", itemId: added.item.itemId, recoveryId: "r1" });
          if (protocolVersion !== 2) {
            assert.equal(outcome.kind, "refused");
            assert.deepEqual(calls, []);
          } else {
            assert.deepEqual(calls, [routeOf(busy, 2, requestInFlight, "send-now", true)]);
          }
        }
      }
    }
  });

  it("VS Code chat/send routes every mode/version/busy/in-flight cell with the queue available", async () => {
    const modes: Array<SubmissionMode | undefined> = ["queue", "send-now", undefined];
    const versions: Array<number | undefined> = [1, 2, undefined];
    for (const busy of [true, false]) {
      for (const version of versions) {
        for (const inFlight of [true, false]) {
          for (const mode of modes) {
            const calls: string[] = [];
            const chat = {
              busyForSend: () => busy,
              protocolVersion: () => version,
              requestInFlight: () => inFlight,
              enqueuePrompt: () => { calls.push("queue"); },
              enqueueNextPrompt: () => { calls.push("next"); },
            };
            const ctx = {
              deps: {
                registry: { get: (id: string) => (id === "c" ? { chat } : undefined) },
                telemetry: { event: () => {} },
                chatService: {
                  submitPrompt: async () => {
                    calls.push("send");
                    return { status: "sent", chatId: "c", firstPrompt: false };
                  },
                },
              },
              display: {
                setDraft: () => {},
                attachmentsOf: () => [],
                setAttachments: () => {},
              },
              statusSink: { clear: () => true, raise: () => undefined },
              STATUS_ID: "panel",
              attachmentNotices: new Map(),
              attachmentLedger: { nextPickerRejection: () => 0, remember: () => {}, rememberNotAdded: () => {}, clear: () => {} },
              pickerRejections: new Map(),
              post: () => {},
              postAttachments: () => {},
              postQueuedPrompts: () => {},
              rememberAttachmentMessage: () => {},
              clearAttachmentMessages: () => {},
              recoveryKindOf: () => "none",
            } as unknown as ComposerHandlerCtx;
            const handlers = createComposerHandlers(ctx);
            await handlers["chat/send"]!({ command: "chat/send", chatId: "c", text: "hi", ...(mode !== undefined ? { mode } : {}) } as never);
            assert.deepEqual(calls, [routeOf(busy, version, inFlight, mode, true)]);
          }
        }
      }
    }
  });
});
