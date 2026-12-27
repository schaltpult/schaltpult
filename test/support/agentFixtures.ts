// Host-side stand-ins shared by the chat aggregate/service suites: the spawn
// result a mock agent is given, and the v1 SDK bridge over that mock. Every
// aggregate test drove the same inline copies; a real child never exists.
import type { ChildProcess } from "node:child_process";
import { deliverV1 } from "./v1Updates.js";
import {
  client,
  methods,
  type ClientConnection,
  type RequestPermissionResponse,
} from "@agentclientprotocol/sdk/unstable";
import type { ChatConnection, ChatHooks } from "../../src/chat/chatTypes.js";
import type { SpawnedAgent } from "../../src/connection/spawnTypes.js";
import type { MockAgent } from "../mocks/agent.js";
import { testV1Connection } from "./testInitialize.js";

/** The spawn result for a mock agent: no real process, no stderr, never exits. */
export function mockSpawnedAgent(): SpawnedAgent & { forceKill(): void } {
  return {
    child: {} as ChildProcess,
    mechanism: "posix" as const,
    exited: new Promise<never>(() => {}),
    kill: async () => {},
    forceKill() {},
    onStderrLine: () => {},
    onCrash: () => {},
  };
}

/** What a held permission request resolves with when the host answers it with an error. */
export type PermissionErrorAnswer = "cancelled-with-error" | "cancelled" | "raw";

/** A real v1 SDK pair over `mock`; permission requests are held for the host.
 *  `errorAnswer` picks the resolution of an errored request: a cancelled
 *  outcome carrying the error (the default), a bare cancelled outcome, or the
 *  error object itself. */
export function connectMockAgent(
  mock: MockAgent,
  clientName = "test",
  errorAnswer: PermissionErrorAnswer = "cancelled-with-error",
): (child: ChildProcess, hooks: ChatHooks) => ChatConnection {
  return (_child, hooks) => {
    const app = client({ name: clientName })
      .onNotification(methods.client.session.update, (ctx) => deliverV1(hooks, ctx.params))
      .onRequest(methods.client.session.requestPermission, (ctx) =>
        new Promise((resolve) => {
          hooks.openRequest<RequestPermissionResponse>(String(ctx.requestId), {
            responder: {
              respond: (r) => resolve(r),
              respondWithError: (e) => {
                if (errorAnswer === "raw") resolve(e as unknown as RequestPermissionResponse);
                else if (errorAnswer === "cancelled") resolve({ outcome: { outcome: "cancelled" } } as RequestPermissionResponse);
                else resolve({ outcome: { outcome: "cancelled" }, _err: e } as RequestPermissionResponse & { _err: unknown });
              },
            },
            cancelledResult: { outcome: { outcome: "cancelled" } },
            signal: ctx.signal,
            onAbort: "cancelled",
          });
        }),
      );
    const conn: ClientConnection = app.connect(mock.app);
    return testV1Connection(conn);
  };
}
