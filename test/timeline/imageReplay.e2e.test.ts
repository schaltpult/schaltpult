// 16-01 (IMG-06): tri-path determinism e2e — path 1 (live mock-agent
// streaming) and path 3 (session/load replay) through the REAL ChatAggregate
// over createMockAgent, converging byte-identically on the unit path's item
// stream. Assertions land on the COMMITTED snapshot() (HIST-08), never
// intermediate frames. Teardown always closes the chat (mocha-hang rule).

import assert from "node:assert";
import { deliverV1 } from "../support/v1Updates.js";
import { client, methods, type ClientConnection } from "@agentclientprotocol/sdk/unstable";
import type { SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import type { ChildProcess } from "node:child_process";
import { createChatAggregate } from "../../src/chat/chatAggregate.js";
import type { ChatAggregate, ChatConnection, ChatHooks, OutEnvelope } from "../../src/chat/chatTypes.js";
import type { AgentDefinition, SpawnedAgent } from "../../src/connection/spawnTypes.js";
import { isAuthRequired } from "../../src/util/errors.js";
import { createMockAgent, DEFAULT_INITIALIZE_RESPONSE, SOAK_IMAGE_PNG_BASE64 } from "../mocks/agent.js";
import { unitPathItems, type Fixture as ImageFixture } from "./determinismFixtures.js";
import { TEST_CLIENT_VERSION, testV1Connection } from "../support/testInitialize.js";
import type { AcpPeer } from "../../src/protocol/peer.js";
import { noopLog } from "../../src/util/log.js";

const agentDefinition: AgentDefinition = { command: "mock", args: [] };

function fakeSpawned(): SpawnedAgent & { killCount: number } {
  const spawned: SpawnedAgent & { killCount: number } = {
    child: {} as ChildProcess,
    mechanism: "posix",
    exited: new Promise(() => {}),
    killCount: 0,
    async kill() { this.killCount += 1; },
    forceKill() { this.killCount += 1; },
    onStderrLine() {},
    onCrash() {},
  };
  return spawned;
}

type Harness = {
  chat: ChatAggregate;
  mock: ReturnType<typeof createMockAgent>;
};

function makeFixture(mock: ReturnType<typeof createMockAgent>): Harness {
  const spawned = fakeSpawned();
  const envelopes: OutEnvelope[] = [];
  const deps = {
    spawnAgent: () => spawned,
    createConnection: (_child: ChildProcess, hooks: ChatHooks): ChatConnection => {
      const app = client({ name: "test" })
        .onNotification(methods.client.session.update, (ctx) => deliverV1(hooks, ctx.params));
      const conn: ClientConnection = app.connect(mock.app);
      return testV1Connection(conn);
    },
    initialize: (peer: AcpPeer) => peer.initialize(),
    isAuthIntent: isAuthRequired,
    isAuthRequired,
    log: noopLog,
    emit: (e: OutEnvelope) => envelopes.push(e),
    onStateChange: () => {},
  };
  const chat = createChatAggregate({ agentDefinition, cwd: "/ws", chatId: "chat-1", deps });
  return { chat, mock };
}

/** Determinism mock: advertises loadSession (NOT soakInitializeResponse —
 * that advertises resume only, Pitfall 7). */
function determinismInitialize() {
  return {
    ...DEFAULT_INITIALIZE_RESPONSE,
    agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } },
  };
}

function settle() {
  return new Promise((r) => setImmediate(r));
}

/** The live turn's prompt echo consumes a reducer sequence number before
 * the image row — normalize ids so byte equality is over content, not seq.
 * 25-01 (FIX-04): accept-time stamps are host-clock values; the aggregate path
 * cannot inject a clock, so strip them symmetrically on both sides. */
function stripIds(items: { id: string; createdAt?: number; createdAtLabel?: string }[]): unknown[] {
  return items.map(({ id, createdAt: _createdAt, createdAtLabel: _createdAtLabel, ...rest }) =>
    ({ ...rest, id: "normalized" }));
}

describe("16-01 IMG-06 image replay e2e (live vs session/load)", () => {
  // reject rows ride the same e2e paths — every path must produce the same
  // labeled placeholder (budget-ordering rejects are unit-only, Pitfall 4)
  const fixtures: ImageFixture[] = [
    { id: "png-real-encoder", block: { type: "image", data: SOAK_IMAGE_PNG_BASE64, mimeType: "image/png" } },
    {
      id: "svg-payload",
      block: {
        type: "image",
        mimeType: "image/png",
        data: Buffer.from("<svg onload=\"alert(1)\"></svg>", "utf8").toString("base64"),
      },
    },
  ];
  for (const fixture of fixtures) {
    it(`live path: streamed agent_message_chunk image block commits the unit item stream (${fixture.id})`, async () => {
      const mock = createMockAgent({ initialize: determinismInitialize() });
      const f = makeFixture(mock);
      try {
        await f.chat.start();
        // A live turn needs a bound session: the first prompt creates it
        // (chatId-owned echo row appended). The image-frame convergence is
        // asserted on the image-family rows the paths own.
        await f.chat.prompt("hello");
        mock.emitSessionUpdate("s1", {
          sessionUpdate: "agent_message_chunk",
          messageId: "m1",
          content: fixture.block as { type: string },
        } as SessionUpdate);
        await settle();
        await settle();
        assert.deepEqual(
          stripIds(f.chat.snapshot().items.filter((i) => i.type === "image" || i.type === "placeholder")),
          stripIds(unitPathItems(fixture)),
        );
      } finally {
        await f.chat.close();
      }
    });

    it(`replay path: session/load replay commits the same item stream (${fixture.id})`, async () => {
      const mock = createMockAgent({
        initialize: determinismInitialize(),
        loadSession: async () => {
          mock.emitSessionUpdate("sess-9", {
            sessionUpdate: "agent_message_chunk",
            messageId: "m1",
            content: fixture.block as { type: string },
          } as SessionUpdate);
          await settle();
          return {};
        },
      });
      const f = makeFixture(mock);
      try {
        await f.chat.loadExisting("sess-9");
        assert.deepEqual(stripIds(f.chat.snapshot().items), stripIds(unitPathItems(fixture)));
      } finally {
        await f.chat.close();
      }
    });
  }
});
