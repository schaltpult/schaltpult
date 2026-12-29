// Shared fixture for the queued-submission application suites: a real chat
// service over in-memory SDK mock agents with a configurable failed-work port.

import assert from "node:assert/strict";
import { deliverV1 } from "./v1Updates.js";
import {
  client,
  methods,
  type ClientConnection,
} from "@agentclientprotocol/sdk/unstable";
import type { CatalogEntry } from "../../src/discovery/catalog.js";
import {
  createChatService,
  type ChatService,
  type ChatServiceDeps,
  type HostAggregateDeps,
} from "../../src/application/chatService.js";
import type { AcceptSubmitOutcome } from "../../src/application/submissionTypes.js";
import type { SubmissionAcceptanceRecord } from "../../src/application/submissionAcceptance.js";
import { createChatRegistry, type ChatRegistry } from "../../src/chat/chatRegistry.js";
import type { QueuedPromptProjection } from "../../src/chat/promptQueue.js";
import {
  createMockAgent,
  DEFAULT_INITIALIZE_RESPONSE,
  type MockAgent,
  type MockAgentOverrides,
} from "../mocks/agent.js";
import { testV1Connection } from "./testInitialize.js";
import { mockSpawnedAgent } from "./agentFixtures.js";
import type { AcpPeer } from "../../src/protocol/peer.js";
import { deferred } from "./deferred.js";
import { noopLog } from "../../src/util/log.js";

export const SESSION_CAPS = { ...DEFAULT_INITIALIZE_RESPONSE, agentCapabilities: { loadSession: true } };

export const ENTRY: CatalogEntry = {
  name: "demo-agent",
  agentDefinition: { command: "mock" },
};

/** The host-side port payload (51-03), typed from the production dependency. */
type SubmissionSettlement = Parameters<NonNullable<ChatServiceDeps["onSubmissionSettled"]>>[0];

export type Fixture = {
  service: ChatService;
  registry: ChatRegistry;
  requests: { prompt: unknown[]; newSession: unknown[] };
  settlements: SubmissionSettlement[];
  accepted: SubmissionAcceptanceRecord[];
  queuedChanges: QueuedPromptProjection[];
  logs: string[];
  /** Live accessor — the mock is created with the connection, after the fixture. */
  mock(): MockAgent;
};

export function createFixture(opts?: {
  agentOverrides?: MockAgentOverrides;
  /** Absent = no failed-work owner; the shipped busy refusal must stay. */
  port?: boolean;
  /** Holds initialize until it resolves: the chat stays connecting. */
  initializeGate?: Promise<void>;
}): Fixture {
  const requests: { prompt: unknown[]; newSession: unknown[] } = { prompt: [], newSession: [] };
  const settlements: SubmissionSettlement[] = [];
  const accepted: SubmissionAcceptanceRecord[] = [];
  const queuedChanges: QueuedPromptProjection[] = [];
  const logs: string[] = [];
  const registry = createChatRegistry();
  let mock!: MockAgent;
  const deps: ChatServiceDeps = {
    registry,
    catalog: () => [ENTRY],
    consent: { has: () => true },
    resolveCwd: async () => ({ dir: "/w" }),
    createHostDeps: (): HostAggregateDeps => ({
      spawnAgent: () => mockSpawnedAgent(),
      createConnection: (_c, hooks) => {
        mock = createMockAgent({
          initialize: SESSION_CAPS,
          newSession: async (params) => {
            requests.newSession.push(params);
            return (opts?.agentOverrides?.newSession?.(params)) ?? { sessionId: "s1" };
          },
          prompt: async (params) => {
            requests.prompt.push(params);
            return (opts?.agentOverrides?.prompt?.(params)) ?? { stopReason: "end_turn" as const };
          },
        });
        const app = client({ name: "queued-submission-test" }).onNotification(
          methods.client.session.update,
          (ctx) => deliverV1(hooks, ctx.params),
        );
        const conn: ClientConnection = app.connect(mock.app);
        return testV1Connection(conn);
      },
      initialize: async (peer: AcpPeer) => {
        if (opts?.initializeGate !== undefined) await opts.initializeGate;
        return peer.initialize();
      },
      isAuthIntent: () => false,
      isAuthRequired: () => false,
      log: noopLog,
    }),
    log: {
      error: (line: string) => logs.push(line),
      warn: (line: string) => logs.push(line),
      info: (line: string) => logs.push(line),
      debug: (line: string) => logs.push(line),
    },
    ...(opts?.port === true
      ? { onSubmissionSettled: (settlement: SubmissionSettlement) => settlements.push(settlement) }
      : {}),
  };
  const service = createChatService(deps);
  service.attach({
    makeView: () => ({
      emit: () => {},
      onStateChange: () => {},
      onSessionInfo: () => {},
      onInteractionsChange: () => {},
      onQueuedChange: (projection) => queuedChanges.push(projection),
    }),
    events: { chatRegistered: () => {}, loadOverlay: () => {} },
  });
  return { service, registry, requests, settlements, accepted, queuedChanges, logs, mock: () => mock };
}

export async function startedChat(f: Fixture): Promise<string> {
  const outcome = await f.service.startConversation(ENTRY);
  assert.strictEqual(outcome.status, "started");
  return (outcome as { chatId: string }).chatId;
}

export const identity = (chatId: string) => ({ runtimeId: "rt-1", projectId: "pj-1", tabId: "tab-1", chatId });

export const accept = (
  f: Fixture,
  chatId: string,
  over: Partial<Parameters<ChatService["acceptSubmission"]>[0]> = {},
) => f.service.acceptSubmission({
  chatId,
  text: "hello",
  actionId: "act-1",
  draftRevision: 1,
  identity: identity(chatId),
  onAccepted: (record) => f.accepted.push(record),
  ...over,
});

export const chatOf = (f: Fixture, chatId: string) => {
  const entry = f.registry.get(chatId);
  assert.ok(entry !== undefined, "chat is registered");
  return entry!.chat;
};

export function promptTextOf(request: unknown): string {
  const blocks = (request as { prompt: { type: string; text?: string }[] }).prompt;
  return blocks.filter((b) => b.type === "text").map((b) => b.text ?? "").join("");
}

export const recordOf = (outcome: AcceptSubmitOutcome): SubmissionAcceptanceRecord =>
  (outcome as { acceptance: SubmissionAcceptanceRecord }).acceptance;

// 51-03 adds these fields in GREEN; loose reads keep the RED run compiling.
export const viewState = (item: unknown): string | undefined =>
  (item as { state?: string }).state;
export const deltaOf = (projection: QueuedPromptProjection): string | undefined =>
  (projection as { lastDelta?: string }).lastDelta;

/** A prompt override that parks the first prompt behind a deferred gate. */
export function blockedPrompt(stopReason: "end_turn" | "cancelled" = "end_turn") {
  const entered = deferred<void>();
  const release = deferred<void>();
  const overrides: MockAgentOverrides = {
    prompt: async () => {
      entered.resolve();
      await release.promise;
      return { stopReason };
    },
  };
  return { entered, release, overrides };
}
