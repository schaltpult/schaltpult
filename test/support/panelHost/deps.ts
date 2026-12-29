// The per-chat HostAggregateDeps factory for the panel harness: real registry
// and aggregates over per-chat mock ACP agents, with the harness's injectable
// seams (permission rules, watchdog, options/commands capture, aggregateDeps).
import type { ChildProcess } from "node:child_process";
import { client } from "@agentclientprotocol/sdk/unstable";
import { deliverV1 } from "../v1Updates.js";
import { createMockAgent, type MockAgent, type MockAgentOverrides } from "../../mocks/agent.js";
import { registerAgentRequestHandlers } from "../../../src/connection/connection.js";
import { registerSessionUpdateListener } from "../../../src/protocol/sessionUpdateListener.js";
import type { ChatHooks } from "../../../src/chat/chatTypes.js";
import type { HostAggregateDeps } from "../../../src/application/chatService.js";
import type { AcpPeer } from "../../../src/protocol/peer.js";
import { createTurnWatchdog, type TurnHealth } from "../../../src/host/turnWatchdog.js";
import { testV1Connection } from "../testInitialize.js";
import type { Log } from "../../../src/util/log.js";
import type { LoadHostPanelOptions, SpawnedTools } from "./types.js";
import { fakeSpawned } from "../fakeSpawned.js";

export type HostDepsFactoryInput = {
  opts: LoadHostPanelOptions | undefined;
  agentOverrides: (getMock: () => MockAgent) => MockAgentOverrides;
  unboundSlots: { tools?: SpawnedTools }[];
  spawned: SpawnedTools[];
  log: Log;
};

/** One factory per aggregate; the owning chatId is bound by the registry
 *  wrapper after register returns (see chatSlots in the harness). */
export function createHostDepsFactory(input: HostDepsFactoryInput): () => HostAggregateDeps {
  const { opts, agentOverrides, unboundSlots, spawned, log } = input;
  const permissionRules = opts?.permissionRules;
  const watchdogPorts = opts?.watchdogPorts;
  return () => {
    const slot: { tools?: SpawnedTools } = {};
    unboundSlots.push(slot);

    let mock!: MockAgent;
    mock = createMockAgent({
      // Default scripted turn: one agent chunk per prompt so every chat
      // has a live timeline (aggregates are lazy — no session until prompt).
      prompt: async () => {
        const n = mock.received.prompt.length;
        mock.emitSessionUpdate("s1", {
          sessionUpdate: "agent_message_chunk",
          messageId: `p${n}`,
          content: { type: "text", text: `turn ${n}` },
        });
        await new Promise<void>((resolve) => setImmediate(resolve));
        return { stopReason: "end_turn" };
      },
      ...agentOverrides(() => mock),
    });
    let deliver: (params: unknown) => void = () => {};
    let spawnAgent = fakeSpawned();
    const tools: SpawnedTools = {
      mock,
      deliver: (p) => deliver(p),
      stderr: (l) => spawnAgent.emitStderr(l),
      crash: (i) => spawnAgent.emitCrash(i),
    };
    spawned.push(tools);
    slot.tools = tools;
    const baseDeps = {
      ...(permissionRules === undefined ? {} : { permissionRules: permissionRules.rules.forChat("workspace", "demo-agent") }),
      spawnAgent: () => {
        spawnAgent = fakeSpawned();
        return spawnAgent;
      },
      createConnection: (
        _child: ChildProcess,
        hooks: ChatHooks,
      ) => {
        deliver = (p) => deliverV1(hooks, p);
        // 21-03: production registration order — the parser sits at the
        // session/update slot (subagent_update parses into association
        // ops only through it), request handlers on top.
        const app = registerAgentRequestHandlers(
          registerSessionUpdateListener(client({ name: "handshake-fixture" }), hooks),
          hooks,
          {},
          permissionRules?.raw,
        );
        const conn = app.connect(mock.app);
        return testV1Connection(conn);
      },
      initialize: (peer: AcpPeer) => peer.initialize(),
      ...(opts?.onSessionOptions !== undefined
        ? { onSessionOptions: opts.onSessionOptions }
        : {}),
      ...(opts?.onCommands !== undefined
        ? { onCommands: opts.onCommands }
        : {}),
      isAuthIntent: () => false,
      isAuthRequired: () => false,
      autoApproveSetting: opts?.autoApproveSetting ?? (() => ({ mode: "ask" as const })),
      ...(watchdogPorts !== undefined
        ? {
            createWatchdog: ({ onHealthChange }: { onHealthChange(h: TurnHealth): void }) =>
              createTurnWatchdog(watchdogPorts, onHealthChange),
          }
        : {}),
      log,
    } satisfies HostAggregateDeps;
    return {
      ...baseDeps,
      ...(opts?.aggregateDeps ? opts.aggregateDeps(spawned.length - 1) : {}),
    };
  };
}
