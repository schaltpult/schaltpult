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

describe("ChatAggregate health dismissal (52-WR-03)", () => {
  it("guards no-stall/stale, is idempotent and clears on healthy before publishing", async () => {
    let publish!: (health: TurnHealth) => void;
    const events: string[] = [];
    const f = makeFixture(createMockAgent({ prompt: () => new Promise<PromptResponse>(() => {}) }), {
      createWatchdog: ({ onHealthChange }) => {
        publish = onHealthChange;
        return inertWatchdog();
      },
      onTurnHealth: (health) => events.push(`health:${health.state}`),
      onHealthDismissal: (dismissed) => events.push(`dismissed:${dismissed}`),
    });
    await f.chat.start();
    void f.chat.prompt("hold").catch(() => {});
    await until(() => f.chat.state().turn.phase === "running", "turn running");
    assert.equal(f.chat.dismissHealth(), "no-stall", "a healthy turn has nothing to dismiss");
    assert.equal(f.chat.healthDismissed(), false);

    publish({ state: "possibly-stalled", thresholdSeconds: 1, secondsSinceProgress: 2 });
    const identity = f.chat.state().turnIdentity;
    assert.equal(identity.status, "active");
    if (identity.status !== "active") return;
    assert.equal(
      f.chat.dismissHealth({ generation: identity.generation, turnToken: identity.turnToken + 1 }),
      "stale",
      "a stale captured identity never dismisses a newer turn",
    );
    assert.deepEqual(events, ["health:possibly-stalled"]);

    assert.equal(
      f.chat.dismissHealth({ generation: identity.generation, turnToken: identity.turnToken }),
      "dismissed",
    );
    assert.equal(f.chat.healthDismissed(), true);
    assert.equal(f.chat.dismissHealth(), "dismissed", "a second dismissal is idempotent");
    assert.deepEqual(events, ["health:possibly-stalled", "dismissed:true"]);

    publish({ state: "healthy" });
    assert.equal(f.chat.healthDismissed(), false);
    assert.deepEqual(events, [
      "health:possibly-stalled",
      "dismissed:true",
      "dismissed:false",
      "health:healthy",
    ]);
    await f.chat.dispose();
  });

  it("clears the dismissal when the dismissed turn settles", async () => {
    let publish!: (health: TurnHealth) => void;
    let finish!: (response: PromptResponse) => void;
    const events: string[] = [];
    const f = makeFixture(
      createMockAgent({ prompt: () => new Promise<PromptResponse>((resolve) => { finish = resolve; }) }),
      {
        createWatchdog: ({ onHealthChange }) => {
          publish = onHealthChange;
          return inertWatchdog();
        },
        onHealthDismissal: (dismissed) => events.push(`dismissed:${dismissed}`),
      },
    );
    await f.chat.start();
    void f.chat.prompt("hold").catch(() => {});
    await until(() => f.chat.state().turn.phase === "running", "turn running");
    publish({ state: "possibly-stalled", thresholdSeconds: 1, secondsSinceProgress: 2 });
    assert.equal(f.chat.dismissHealth(), "dismissed");
    assert.equal(f.chat.healthDismissed(), true);

    finish({ stopReason: "end_turn" } as PromptResponse);
    await until(() => f.chat.state().turn.phase === "idle", "turn idle");
    assert.equal(f.chat.healthDismissed(), false, "settle clears independently of a healthy frame");
    assert.deepEqual(events, ["dismissed:true", "dismissed:false"]);
    await f.chat.dispose();
  });
});
