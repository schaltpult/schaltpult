// 19-01/19-03: shared session-tree e2e harness — a production-path
// client()↔agent() pair per fixture (parser at the session/update slot,
// request handlers on top), wired into a real chatAggregate. In-process (no
// real child process), but every dispose runs in the caller's finally.

import {
  client,
  type ClientConnection,
} from "@agentclientprotocol/sdk/unstable";
import type { ChildProcess } from "node:child_process";
import { createChatAggregate } from "../../src/chat/chatAggregate.js";
import type { ChatAggregate, ChatConnection, ChatHooks, OutEnvelope } from "../../src/chat/chatTypes.js";
import { registerAgentRequestHandlers } from "../../src/connection/connection.js";
import { registerSessionUpdateListener } from "../../src/protocol/sessionUpdateListener.js";
import { isAuthRequired } from "../../src/util/errors.js";
import { noopLog } from "../../src/util/log.js";
import type { AgentDefinition, SpawnedAgent, CrashInfo } from "../../src/connection/spawnTypes.js";
import { createMockAgent, type MockAgent } from "../mocks/agent.js";
import { TEST_CLIENT_VERSION, testV1Connection } from "./testInitialize.js";
import type { AcpPeer } from "../../src/protocol/peer.js";
import { createWaitFor } from "./waitFor.js";

export const waitFor = createWaitFor(5);

export const agentDefinition: AgentDefinition = { command: "mock", args: [] };

function fakeSpawned() {
  const stderrCbs: Array<(line: string) => void> = [];
  const crashCbs: Array<(info: CrashInfo) => void> = [];
  const spawned = {
    child: {} as ChildProcess,
    mechanism: "posix" as const,
    exited: new Promise<never>(() => {}),
    killCount: 0,
    async kill(this: { killCount: number }) { this.killCount++; },
    // Required force signature ahead of the public contract (28-05); force
    // shares the double's termination record.
    forceKill(this: { killCount: number }) { this.killCount++; },
    onStderrLine(cb: (line: string) => void) { stderrCbs.push(cb); },
    onCrash(cb: (info: CrashInfo) => void) { crashCbs.push(cb); },
    emitStderr(line: string) { for (const cb of stderrCbs) cb(line); },
    emitCrash(info: CrashInfo) { for (const cb of crashCbs) cb(info); },
  } satisfies SpawnedAgent & {
    forceKill(): void;
    killCount: number;
    emitStderr(l: string): void;
    emitCrash(i: CrashInfo): void;
  };
  return spawned;
}

export type TreeFixture = {
  chat: ChatAggregate;
  mock: MockAgent;
  envelopes: OutEnvelope[];
  /** AC-03: number of spawnAgent calls — children must never add processes. */
  spawnCount(): number;
  dispose(): Promise<void>;
};

/** Production-path connection: the exact registration order extension.ts
 * uses (parser at the session/update slot, request handlers on top). */
export function productionConnection(hooks: ChatHooks, mock: MockAgent): ChatConnection {
  const app = registerAgentRequestHandlers(
    registerSessionUpdateListener(client({ name: "session-tree-e2e" }), hooks),
    hooks,
  );
  const conn: ClientConnection = app.connect(mock.app);
  return testV1Connection(conn);
}

export function makeTreeFixture(
  mock = createMockAgent(),
  chatId = "tree-1",
  extraDeps: Partial<Parameters<typeof createChatAggregate>[0]["deps"]> = {},
): TreeFixture {
  const envelopes: OutEnvelope[] = [];
  const states: Array<{ lifecycle: string; turn: string }> = [];
  const spawned = fakeSpawned();
  let spawnCalls = 0;
  const deps = {
    ...extraDeps,
    spawnAgent: () => { spawnCalls += 1; return spawned; },
    createConnection: extraDeps.createConnection ?? ((_child: ChildProcess, hooks: ChatHooks): ChatConnection =>
      productionConnection(hooks, mock)),
    initialize: (peer: AcpPeer) => peer.initialize(),
    isAuthIntent: isAuthRequired,
    isAuthRequired,
    log: noopLog,
    emit: (e: OutEnvelope) => envelopes.push(e),
    onStateChange: (s: { lifecycle: { phase: string }; turn: { phase: string } }) =>
      states.push({ lifecycle: s.lifecycle.phase, turn: s.turn.phase }),
  };
  const chat = createChatAggregate({ agentDefinition, cwd: "/ws", chatId, deps });
  return {
    chat,
    mock,
    envelopes,
    spawnCount: () => spawnCalls,
    dispose: async () => { await chat.dispose(); },
  };
}

