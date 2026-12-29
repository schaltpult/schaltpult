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
import type { CatalogEntry } from "../../src/discovery/catalog.js";
import type { SpawnedAgent } from "../../src/connection/spawnTypes.js";
import type { AgentRequestEvents } from "../../src/connection/agentRequestTypes.js";
import { registerAgentRequestHandlers } from "../../src/connection/connection.js";
import { registerSessionUpdateListener } from "../../src/protocol/sessionUpdateListener.js";
import type { MockAgent } from "../mocks/agent.js";
import { testV1Connection } from "./testInitialize.js";
import { fakeSpawned } from "./fakeSpawned.js";

/** The spawn result for a mock agent: no real process, no stderr, never exits. */
export function mockSpawnedAgent(
  options: Parameters<typeof fakeSpawned>[0] = {},
): SpawnedAgent & { forceKill(): void } {
  return fakeSpawned(options);
}

/** What a held permission request resolves with when the host answers it with an error. */
export type PermissionErrorAnswer = "cancelled-with-error" | "cancelled" | "raw";

export type MockConnectionOptions = {
  /** Agent-request events (permission requested/responded counters). */
  events?: AgentRequestEvents;
  /** Records "response" when a permission request is answered normally and
   *  "close" when the connection closes (the teardown-ordering suites). */
  wireEvents?: string[];
  /** The unparsed params of a permission request for always-allow rules. */
  rawRequest?: (requestId: unknown) => unknown;
  /** Opt-in legacy direct permission handler for the few tests asserting the
   *  factory-made error answers instead of the production envelope. */
  legacyRequestHandler?: PermissionErrorAnswer;
};

/** The production request-handler path over a mock agent: session/update
 *  parser at its slot, permission/elicitation handlers registered on top. */
export function productionMockConnection(
  mock: MockAgent,
  hooks: ChatHooks,
  clientName = "test",
  options: Omit<MockConnectionOptions, "legacyRequestHandler"> = {},
): ChatConnection {
  const app = registerAgentRequestHandlers(
    registerSessionUpdateListener(client({ name: clientName }), hooks),
    hooks,
    options.events ?? {},
    options.rawRequest,
  );
  const conn: ClientConnection = app.connect(mock.app);
  return testV1Connection(conn);
}

/** A real v1 SDK pair over `mock`; permission requests are held for the host.
 *  By default this drives the production request-handler path, so cards,
 *  scopes, child attribution and events behave as in the app. */
export function connectMockAgent(
  mock: MockAgent,
  clientName = "test",
  options: MockConnectionOptions = {},
): (child: ChildProcess, hooks: ChatHooks) => ChatConnection {
  const wireEvents = options.wireEvents;
  const wrap = (connection: ChatConnection): ChatConnection => wireEvents === undefined
    ? connection
    : { peer: connection.peer, close: (error) => { wireEvents.push("close"); connection.close(error); } };
  if (options.legacyRequestHandler === undefined) {
    const events: AgentRequestEvents | undefined = wireEvents === undefined
      ? options.events
      : {
        ...options.events,
        permissionResponded: (outcome) => {
          options.events?.permissionResponded?.(outcome);
          if (outcome === "responded") wireEvents.push("response");
        },
      };
    const productionOptions: Omit<MockConnectionOptions, "legacyRequestHandler"> = {
      ...(events === undefined ? {} : { events }),
      ...(options.rawRequest === undefined ? {} : { rawRequest: options.rawRequest }),
    };
    return (_child, hooks) => wrap(productionMockConnection(mock, hooks, clientName, productionOptions));
  }
  const errorAnswer = options.legacyRequestHandler;
  return (_child, hooks) => {
    const app = client({ name: clientName })
      .onNotification(methods.client.session.update, (ctx) => deliverV1(hooks, ctx.params))
      .onRequest(methods.client.session.requestPermission, (ctx) =>
        new Promise((resolve) => {
          hooks.openRequest<RequestPermissionResponse>(String(ctx.requestId), {
            responder: {
              respond: (r) => { wireEvents?.push("response"); resolve(r); },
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
    return wrap(testV1Connection(conn));
  };
}

/** A complete catalog entry for suites that never read the real definition;
 *  defaults to the mock command the standalone fixtures launch. */
export function catalogEntry(name: string, overrides: Partial<CatalogEntry> = {}): CatalogEntry {
  return {
    name,
    agentDefinition: { command: "mock" },
    ...overrides,
  };
}
