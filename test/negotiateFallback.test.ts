// V8 E: `auto` against a real v1-only child — exactly two spawns, the first
// process tree is retired through the ownership path, the chat works on v1,
// and the cached version makes the next start a single spawn.

import assert from "node:assert/strict";
import { join } from "node:path";
import { client } from "@agentclientprotocol/sdk/unstable";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChatAggregate, ChatConnection, ChatHooks, ChatAggregateDeps } from "../src/chat/chatTypes.js";
import { connectV2Agent } from "../src/protocol/v2/connect.js";
import { v2ClientProfile } from "../src/protocol/v2/initialize.js";
import { createV1Peer } from "../src/protocol/v1/peer.js";
import { protocolOf } from "../src/protocol/peer.js";
import type { ProtocolVersion } from "../src/domain/agentProtocol.js";
import { registerSessionUpdateListener } from "../src/protocol/sessionUpdateListener.js";
import { connectTransport } from "../src/connection/transport.js";
import { spawnAgent } from "../src/connection/spawn.js";
import type { AgentDefinition, SpawnedAgent } from "../src/connection/spawnTypes.js";
import { createCapabilityCache, type CapabilityCache } from "../src/discovery/capabilityCache.js";
import type { ConnectionIdentity } from "../src/domain/connectionIdentity.js";
import { isAuthRequired } from "../src/util/errors.js";
import { noopLog } from "../src/util/log.js";
import { memoryState } from "./support/memoryState.js";

const LEGACY_AGENT = join(process.cwd(), "test/support/v1OnlyAgent.ts");

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function groupPresent(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

async function waitGone(pid: number, timeoutMs = 10_000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (!alive(pid)) return;
    await delay(25);
  }
  throw new Error(`pid ${pid} is still alive`);
}

async function until(ready: () => boolean, maxTicks = 400): Promise<void> {
  for (let i = 0; i < maxTicks && !ready(); i += 1) await delay(10);
  assert.ok(ready(), "condition not reached");
}

type Launch = { definition: AgentDefinition; spawned: SpawnedAgent };

function makeChat(
  cache: CapabilityCache,
  launches: Launch[],
  connections: ProtocolVersion[],
  chatId: string,
): ChatAggregate {
  const deps: ChatAggregateDeps = {
    spawnAgent(definition, cwd) {
      const spawned = spawnAgent(definition, cwd);
      launches.push({ definition, spawned });
      return spawned;
    },
    createConnection(
      child,
      hooks: ChatHooks,
      _identity: ConnectionIdentity,
      definition: AgentDefinition,
    ): ChatConnection {
      connections.push(protocolOf(definition));
      if (protocolOf(definition) === 2) {
        return connectV2Agent({
          child,
          hooks,
          clientName: "test",
          clientVersion: "1",
          profile: v2ClientProfile("test", "1"),
          log: noopLog,
        });
      }
      const app = registerSessionUpdateListener(client({ name: "test" }), hooks);
      const conn = app.connect(connectTransport(child));
      return {
        peer: createV1Peer(conn, undefined, { clientVersion: "1", logLine: () => {} }),
        close: (error) => conn.close(error),
      };
    },
    initialize: (peer) => peer.initialize(),
    isAuthIntent: isAuthRequired,
    isAuthRequired,
    agentName: "legacy",
    protocolVersions: cache,
    log: noopLog,
    emit: () => {},
    onStateChange: () => {},
  };
  return createChatAggregate({
    agentDefinition: {
      command: process.execPath,
      args: ["--no-warnings", LEGACY_AGENT],
      protocol: "auto",
    },
    cwd: process.cwd(),
    chatId,
    deps,
  });
}

describe("auto negotiation with a real v1-only child (V8 D5)", function () {
  this.timeout(120_000);

  it("falls back once, retires the first process tree, works on v1, and caches v1", async () => {
    const cache = createCapabilityCache(memoryState({ clone: true }));
    const launches: Launch[] = [];
    const connections: ProtocolVersion[] = [];
    const chat = makeChat(cache, launches, connections, "fallback-1");
    try {
      await chat.start();
      assert.deepEqual(
        connections,
        [2, 1],
        "one v2 probe and one v1 reconnect",
      );
      const firstPid = launches[0]!.spawned.child.pid;
      assert.ok(firstPid !== undefined, "the v2 probe has a pid");
      await waitGone(firstPid);
      assert.equal(groupPresent(firstPid), false, "the discarded probe's process group is gone");

      const items = chat.snapshot().items;
      const stderrIndex = items.findIndex(
        (item) => item.type === "stderr" && item.text.includes("rejected ACP v2 initialize"),
      );
      const noticeIndex = items.findIndex(
        (item) => item.type === "notice" && item.text === "Agent speaks ACP v1; reconnected with v1",
      );
      assert.ok(stderrIndex >= 0, "the discarded probe's stderr reaches the chat's start-up log");
      assert.ok(noticeIndex >= 0, "the fallback notice is a host row");
      assert.ok(noticeIndex > stderrIndex, "the notice follows the discarded probe's stderr");

      await chat.prompt("hello");
      await until(() => chat.state().turn.phase === "idle");
      const agentText = chat.snapshot().items
        .filter((item) => item.type === "agent")
        .map((item) => (item as { text: string }).text)
        .join("");
      assert.ok(agentText.includes("OK"), `the v1 turn produced agent text (got ${JSON.stringify(agentText)})`);
    } finally {
      await chat.dispose();
    }
    assert.equal(launches.length, 2, "no extra spawn beyond the one fallback");

    const secondLaunches: Launch[] = [];
    const secondConnections: ProtocolVersion[] = [];
    const second = makeChat(cache, secondLaunches, secondConnections, "fallback-2");
    try {
      await second.start();
      assert.equal(secondLaunches.length, 1, "the cached v1 start spawns exactly once");
      assert.deepEqual(secondConnections, [1], "the cached v1 start connects v1 directly");
      const notice = second.snapshot().items.find((item) => item.type === "notice");
      assert.equal(notice, undefined, "no fallback notice when the cached v1 is used");
    } finally {
      await second.dispose();
    }
  });
});
