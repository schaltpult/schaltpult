// Shared ChatAggregate fixture: one fake spawn/connection/recording harness.
import { cancelCapturedTurn } from "./capturedCancel.js";
import { settle, until } from "./ticks.js";
import assert from "node:assert";
import {
  RequestError,
  type NewSessionRequest,
  type NewSessionResponse,
  type PromptResponse,
  type SessionUpdate,
} from "@agentclientprotocol/sdk/unstable";
import { createChatAggregate } from "../../src/chat/chatAggregate.js";
import { LaunchAgentDefinitionMissing } from "../../src/chat/chatLifecycle.js";
import type { ChatAggregate, OutEnvelope } from "../../src/chat/chatTypes.js";
import { PromptAbandonedError } from "../../src/chat/promptDelivery.js";
import type { AgentDefinition } from "../../src/connection/spawnTypes.js";
import type { AttachmentDraft } from "../../src/attachments/attachmentDraft.js";
import { AttachmentSendError } from "../../src/attachments/blockBuilder.js";
import { isAuthIntent, isAuthRequired } from "../../src/util/errors.js";
import { createMockAgent, DEFAULT_INITIALIZE_RESPONSE } from "../mocks/agent.js";
import { connectMockAgent } from "./agentFixtures.js";
import { manualPresentationPorts } from "./manualPresentationPorts.js";
import type { AcpPeer } from "../../src/protocol/peer.js";
import type { TurnHealth } from "../../src/host/turnWatchdog.js";
import { createChatViewPresenter, createSnapshotDelivery } from "../../src/presentation/chatViewPresenter.js";
import { inertWatchdog } from "./watchdogFixture.js";
import { fakeSpawned } from "./fakeSpawned.js";
import { createRecordingLog, type RecordingLog } from "./recordingLog.js";
import { recordingOwner, type SettlementRecords } from "./submissionOwner.js";
import { PNG_1X1 as PNG_A } from "./png.js";

export const agentDefinition: AgentDefinition = { command: "mock", args: [] };

export type Fixture = {
  chat: ChatAggregate;
  deps: Parameters<typeof createChatAggregate>[0]["deps"];
  spawned: ReturnType<typeof fakeSpawned>;
  mock: ReturnType<typeof createMockAgent>;
  envelopes: OutEnvelope[];
  states: Array<{ lifecycle: string; turn: string }>;
  /** Every agent definition establish() actually handed to spawnAgent. */
  spawns: AgentDefinition[];
  log: RecordingLog;
};

export function makeFixture(
  mock = createMockAgent(),
  overrides: Partial<Pick<
    Parameters<typeof createChatAggregate>[0]["deps"],
    "resolveLaunchAgentDefinition" | "presentationPorts" | "createWatchdog" | "onTurnHealth" | "onHealthDismissal"
  >> = {},
): Fixture {
  const envelopes: OutEnvelope[] = [];
  const states: Array<{ lifecycle: string; turn: string }> = [];
  const spawned = fakeSpawned();
  const spawns: AgentDefinition[] = [];
  const log = createRecordingLog();

  const deps = {
    ...overrides,
    spawnAgent: (launched: AgentDefinition) => {
      spawns.push(launched);
      return spawned;
    },
    createConnection: connectMockAgent(mock),
    initialize: (peer: AcpPeer) => peer.initialize(),
    isAuthIntent,
    isAuthRequired,
    log: log.log,
    emit: (e: OutEnvelope) => envelopes.push(e),
    onStateChange: (s: { lifecycle: { phase: string }; turn: { phase: string } }) =>
      states.push({ lifecycle: s.lifecycle.phase, turn: s.turn.phase }),
  };

  const chat = createChatAggregate({ agentDefinition, cwd: "/ws", chatId: "chat-1", deps });
  return { chat, deps, spawned, mock, envelopes, states, spawns, log };
}

export const chunk = (text: string): SessionUpdate =>
  ({ sessionUpdate: "agent_message_chunk", messageId: "m1", content: { type: "text", text } }) as SessionUpdate;
