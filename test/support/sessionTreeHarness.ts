// 19-01/19-03: shared session-tree e2e harness — a production-path
// client()↔agent() pair per fixture (parser at the session/update slot,
// request handlers on top), wired into a real chatAggregate. In-process (no
// real child process), but every dispose runs in the caller's finally.

import type { ChildProcess } from "node:child_process";
import { createChatAggregate } from "../../src/chat/chatAggregate.js";
import type { ChatAggregate, ChatConnection, ChatHooks, OutEnvelope } from "../../src/chat/chatTypes.js";
import { isAuthRequired } from "../../src/util/errors.js";
import { noopLog } from "../../src/util/log.js";
import type { AgentDefinition } from "../../src/connection/spawnTypes.js";
import type { RequestPermissionRequest, SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import { createMockAgent, type MockAgent } from "../mocks/agent.js";
import type { AcpPeer } from "../../src/protocol/peer.js";
import { createWaitFor } from "./waitFor.js";
import { productionMockConnection } from "./agentFixtures.js";
import { fakeSpawned } from "./fakeSpawned.js";
import {
  flattenSubagentRows,
  type SubagentTreeParentGroup,
  type SubagentTreeRow,
  type SubagentTreeView,
} from "../../src/agentOverview/treeProjection.js";

export const waitFor = createWaitFor(5);

export const agentDefinition: AgentDefinition = { command: "mock", args: [] };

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
  return productionMockConnection(mock, hooks, "session-tree-e2e");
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


/** Every row across a tree's main and idle partitions (production flatten). */
export function rowsOf(tree: SubagentTreeView): readonly SubagentTreeRow[] {
  return flattenSubagentRows(tree);
}

/** Rows in `f`'s tree for one session id, across both partitions. */
export function rowsFor(f: TreeFixture, sessionId: string): readonly SubagentTreeRow[] {
  return rowsOf(f.chat.subagentTree()).filter((row) => row.sessionId === sessionId);
}

/** One row in a tree by its session id, across both partitions. */
export function rowBySession(tree: SubagentTreeView, sessionId: string): SubagentTreeRow | undefined {
  return rowsOf(tree).find((row) => row.sessionId === sessionId);
}

/** Every row of one parent group, across its main and idle partitions. */
export function rowsInGroup(group: SubagentTreeParentGroup): readonly SubagentTreeRow[] {
  return flattenSubagentRows({ rootChatId: "", groups: [group] });
}

/** One agent message chunk update (unique messageId per text unless a prefix is given). */
export function textChunk(t: string, prefix = "m"): SessionUpdate {
  return { sessionUpdate: "agent_message_chunk", messageId: `${prefix}-${t}`, content: { type: "text", text: t } };
}

/** A minimal allow/deny permission request for a session/toolCall pair. */
export function permissionRequest(sessionId: string, toolCallId: string, title = "Sandbox"): RequestPermissionRequest {
  return {
    sessionId,
    toolCall: { toolCallId, title },
    options: [
      { optionId: "allow", name: "Allow", kind: "allow_once" },
      { optionId: "deny", name: "Deny", kind: "reject_once" },
    ],
  };
}

/** The last posted frame matching `pred`. */
export const postsLast = (posts: Record<string, unknown>[], pred: (p: Record<string, unknown>) => boolean) =>
  [...posts].reverse().find(pred);
