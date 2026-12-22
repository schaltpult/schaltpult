// Queue-steer §11.15 (stop/close): stop counts only waiting rows and never a
// handoff row; a handoff row alone clears nothing.

import assert from "node:assert/strict";
import { createByteOwnership } from "../src/application/byteOwnership.js";
import { createStoppedWorkStore } from "../src/application/stoppedWork.js";
import { createPromptQueue } from "../src/chat/promptQueue.js";
import { createStoppedChats } from "../src/server/stoppedChats.js";
import { createTabContextStore } from "../src/server/tabContext.js";
import { messageText } from "../src/messages/catalog.js";

function fixture(queue: ReturnType<typeof createPromptQueue>, head: ReturnType<ReturnType<typeof createPromptQueue>["shift"]>) {
  const chat = {
    state: () => ({ background: [], lifecycle: { phase: "ready" }, turn: { phase: "idle" } }),
    turnIdentity: () => ({ status: "absent" as const }),
    connectionIdentity: () => undefined,
    pendingInteractions: () => [],
    queuedProjection: () => queue.projection(head, "sent"),
    snapshot: () => ({ rev: 0, items: [] }),
  };
  const entry = { agentName: "agent", cwd: "/ws", chatId: "c1", chat };
  const app = {
    registry: { get: (chatId: string) => (chatId === "c1" ? entry : undefined) },
    facts: { notifyStop: () => {} },
    service: { closeConversation: async () => ({ status: "closed", chatId: "c1" }) },
  };
  return createStoppedChats({
    projectId: "p1",
    app: () => app as never,
    stoppedWork: createStoppedWorkStore(),
    bytes: createByteOwnership({ runtimeTag: "5eed0001" }),
    tabContexts: createTabContextStore({ projectId: "p1", mintToken: () => "tab-1" }),
  });
}

describe("stoppedChats queue clearance (queue-steer §11.15)", () => {
  it("counts one cleared queued row beside a handoff row and keeps the handoff row out", async () => {
    let n = 0;
    const queue = createPromptQueue(() => `q-${++n}`);
    queue.enqueue("handoff", [], "act-head");
    queue.enqueue("waiting", []);
    const head = queue.shift()!;
    const stopped = fixture(queue, head);
    const request = { tabId: "tab-1", chatId: "c1", draft: { kind: "absent" as const, revision: 1 } };
    const asked = await stopped.stop({ kind: "request", ...request });
    assert.equal(asked.kind, "decision", "a waiting row asks before stopping");
    const outcome = await stopped.stop({ kind: "confirm", ...request });
    assert.deepEqual(outcome, { kind: "stopped", clearedQueued: 1 });
    assert.equal(stopped.stopClearedCount("c1"), 1);
  });

  it("reports zero cleared rows when only the handoff row remains", async () => {
    let n = 0;
    const queue = createPromptQueue(() => `q-${++n}`);
    queue.enqueue("handoff", [], "act-head");
    const head = queue.shift()!;
    const stopped = fixture(queue, head);
    const outcome = await stopped.stop({
      kind: "request",
      tabId: "tab-1",
      chatId: "c1",
      draft: { kind: "absent", revision: 1 },
    });
    assert.deepEqual(outcome, { kind: "stopped", clearedQueued: 0 },
      "the handoff row alone never reports a cleared queued message");
    assert.equal(stopped.stopClearedCount("c1"), 0);
  });

  it("reports queued and next rows separately on stop and exposes both counts", async () => {
    let n = 0;
    const queue = createPromptQueue(() => `q-${++n}`);
    queue.enqueue("handoff", [], "act-head");
    const head = queue.shift()!;
    queue.enqueue("waiting", []);
    queue.enqueueNext("next", []);
    const stopped = fixture(queue, head);
    const request = { tabId: "tab-1", chatId: "c1", draft: { kind: "absent" as const, revision: 1 } };
    const asked = await stopped.stop({ kind: "request", ...request });
    assert.equal(asked.kind, "decision");
    const outcome = await stopped.stop({ kind: "confirm", ...request });
    assert.deepEqual(outcome, { kind: "stopped", clearedQueued: 1, clearedNext: 1 });
    assert.equal(stopped.stopClearedCount("c1"), 1);
    assert.equal(stopped.stopClearedNextCount("c1"), 1);
    assert.equal(
      messageText("stop.conversation-stopped", { cleared: 1, clearedNext: 1, hasFailed: false }),
      "Conversation stopped. Cleared 1 queued message. Cleared 1 message that was about to send.",
    );
    assert.equal(
      messageText("stop.conversation-stopped", { cleared: 0, clearedNext: 2, hasFailed: false }),
      "Conversation stopped. Cleared 2 messages that were about to send.",
    );
  });

  it("reports a next-only stop as clearedNext with zero clearedQueued", async () => {
    let n = 0;
    const queue = createPromptQueue(() => `q-${++n}`);
    queue.enqueueNext("next only", []);
    const stopped = fixture(queue, undefined);
    const request = { tabId: "tab-1", chatId: "c1", draft: { kind: "absent" as const, revision: 1 } };
    assert.equal((await stopped.stop({ kind: "request", ...request })).kind, "decision");
    const outcome = await stopped.stop({ kind: "confirm", ...request });
    assert.deepEqual(outcome, { kind: "stopped", clearedQueued: 0, clearedNext: 1 });
    assert.equal(stopped.stopClearedCount("c1"), 0);
    assert.equal(stopped.stopClearedNextCount("c1"), 1);
  });
});

