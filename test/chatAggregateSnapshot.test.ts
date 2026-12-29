// CHAT-07: ChatAggregate composition — spawn → transport → initialize →
// chatId-routed updates with sessionId validation, pre-session/new buffering
// drained on id match, honest cancellation, full teardown.

import { cancelCapturedTurn } from "./support/capturedCancel.js";
import { settle, until } from "./support/ticks.js";
import assert from "node:assert";
import {
  RequestError,
  type NewSessionRequest,
  type NewSessionResponse,
  type PromptResponse,
  type SessionUpdate,
} from "@agentclientprotocol/sdk/unstable";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import { LaunchAgentDefinitionMissing } from "../src/chat/chatLifecycle.js";
import type { ChatAggregate, OutEnvelope } from "../src/chat/chatTypes.js";
import { PromptAbandonedError } from "../src/chat/promptDelivery.js";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";
import type { AttachmentDraft } from "../src/attachments/attachmentDraft.js";
import { AttachmentSendError } from "../src/attachments/blockBuilder.js";
import { isAuthIntent, isAuthRequired } from "../src/util/errors.js";
import { createMockAgent, DEFAULT_INITIALIZE_RESPONSE } from "./mocks/agent.js";
import { connectMockAgent } from "./support/agentFixtures.js";
import { manualPresentationPorts } from "./support/manualPresentationPorts.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import type { TurnHealth } from "../src/host/turnWatchdog.js";
import { createChatViewPresenter, createSnapshotDelivery } from "../src/presentation/chatViewPresenter.js";
import { inertWatchdog } from "./support/watchdogFixture.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { createRecordingLog, type RecordingLog } from "./support/recordingLog.js";
import { recordingOwner, type SettlementRecords } from "./support/submissionOwner.js";
import { PNG_1X1 as PNG_A } from "./support/png.js";
import { agentDefinition, chunk, makeFixture } from "./support/chatAggregateFixture.js";

describe("snapshot boundary (49 D-11)", () => {
  it("a flushed presentation op reaches the snapshot base and never the replayed tail", async () => {
    type ChatOpMessage = Extract<import("../src/wire/protocol.js").HostMessage, { t: "op" }>;
    let resolvePrompt!: (response: PromptResponse) => void;
    const mock = createMockAgent({
      prompt: () => new Promise<PromptResponse>((resolve) => { resolvePrompt = resolve; }),
    });
    // Presentation never flushes on its own: only the reducer's own flush
    // (here snapshot()) turns the second chunk's queued presentation into an op.
    const presentation = manualPresentationPorts();
    const f = makeFixture(mock, { presentationPorts: presentation });
    try {
      await f.chat.start();
      const prompting = f.chat.prompt("stream");
      // Let the local user echo land first so both chunks share one agent run.
      await settle();
      // The first chunk opens the run and is emitted; the second only marks
      // the presentation dirty, so its patch is produced by snapshot()'s flush.
      mock.emitSessionUpdate("s1", chunk("hel"));
      await settle();
      mock.emitSessionUpdate("s1", chunk("lo"));
      await until(() => presentation.isPending(), "presentation pending");
      assert.ok(presentation.isPending(), "the second chunk is applied with its presentation still queued");

      const delivered: ChatOpMessage[] = [];
      const delivery = createSnapshotDelivery<ChatOpMessage>((op) => delivered.push(op), (op) => op.rev);
      delivery.begin();
      const before = f.envelopes.length;
      const snapshot = f.chat.snapshot();
      const flushed = f.envelopes.slice(before);
      assert.ok(flushed.length >= 1, "the snapshot flush emitted at least one op inside snapshot()");
      for (const envelope of flushed) {
        delivery.deliver({ t: "op", chatId: envelope.chatId, rev: envelope.rev, op: envelope.op });
      }
      createChatViewPresenter().postSnapshot({
        delivery,
        post: () => {},
        install: () => {},
        chatId: "chat-1",
        snapshot: { rev: snapshot.rev, items: snapshot.items },
        firstUnseenItemId: null,
      });

      const agentItems = snapshot.items.filter((item) => (item as { type?: string }).type === "agent") as Array<{ id: string; text: string }>;
      assert.strictEqual(agentItems.length, 1, "the streamed row is in the base exactly once");
      assert.strictEqual(agentItems[0]!.text, "hello");
      assert.ok(flushed.every((envelope) => envelope.rev <= snapshot.rev), "flushed ops are covered by the base rev");
      assert.ok(!delivered.some((op) => op.rev <= snapshot.rev), "the base covers the flushed op — it must not replay");
      assert.ok(!delivered.some((op) => JSON.stringify(op.op).includes(agentItems[0]!.id)), "the flushed item never replays in the tail");

      resolvePrompt({ stopReason: "end_turn" });
      await prompting;
    } finally {
      resolvePrompt({ stopReason: "cancelled" });
      await f.chat.dispose();
    }
  });
});
