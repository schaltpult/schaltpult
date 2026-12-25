// Explicit `initialize` handshake (the fluent client does NOT auto-initialize)
// with strict protocolVersion validation and capability recording.

import {
  methods,
  PROTOCOL_VERSION,
  RequestError,
  type ClientApp,
  type ClientConnection,
  type CreateElicitationResponse,
  type InitializeRequest,
  type RequestPermissionResponse,
} from "@agentclientprotocol/sdk/unstable";
import { factsOfV1Request } from "./rawPermissionRequests.js";
import { requestInitialize } from "../protocol/v1/initializeRpc.js";
import { createElicitationRequest } from "../protocol/elicitationRequest.js";
import { trackPermissionRequest } from "../protocol/permissionRequest.js";
import { fieldsOf, isPlainObject as isObject } from "../util/guards.js";
import { mapValid } from "../util/mapValid.js";

import { completeElicitationNotification, requestChildOf, requestOwnerScopeOf } from "./requestScope.js";
import type {
  PermissionOptionView,
  PermissionLocationView,
  AgentRequestPort,
  AgentRequestEvents,
} from "./agentRequestTypes.js";
import type { CapabilityRecord, AuthMethodView, InitializeResult, PeerCapabilities } from "./initializeTypes.js";

export class ProtocolVersionMismatchError extends Error {
  readonly received: unknown;
  constructor(received: unknown) {
    super(`Agent returned protocolVersion ${String(received)}, expected ${PROTOCOL_VERSION}`);
    this.name = "ProtocolVersionMismatchError";
    this.received = received;
  }
}

export class MalformedInitializeResponseError extends Error {
  constructor(detail: string) {
    super(`Malformed initialize response: ${detail}`);
    this.name = "MalformedInitializeResponseError";
  }
}

/**
 * §2.4 semantics: object fields are advertised when they are objects;
 * boolean fields (`loadSession`) only when strictly `true`. Omitted, null,
 * malformed, or `false` all mean not advertised.
 */
export function mapAgentCapabilities(raw: unknown): CapabilityRecord {
  const caps = isObject(raw) ? raw : {};
  const objectField = (key: string): boolean => isObject(caps[key]);
  const sessionCaps = isObject(caps.sessionCapabilities) ? caps.sessionCapabilities : {};
  const sessionMethod = (key: string): boolean => isObject(sessionCaps[key]);
  const promptCaps = isObject(caps.promptCapabilities) ? caps.promptCapabilities : {};
  return {
    loadSession: caps.loadSession === true,
    prompt: objectField("promptCapabilities"),
    mcp: objectField("mcpCapabilities"),
    session: objectField("sessionCapabilities"),
    sessionList: sessionMethod("list"),
    sessionResume: sessionMethod("resume"),
    sessionClose: sessionMethod("close"),
    auth: objectField("auth"),
    providers: objectField("providers"),
    nes: objectField("nes"),
    promptImage: promptCaps.image === true,
    promptAudio: promptCaps.audio === true,
    promptEmbeddedContext: promptCaps.embeddedContext === true,
  };
}

/**
 * The port's capability record: the §2.4 view plus the v1 markers the port
 * exposes for later protocol-neutral decisions. `mcpStdio` is implicit in v1.
 */
export function mapPeerCapabilities(raw: unknown): PeerCapabilities {
  const caps = isObject(raw) ? raw : {};
  const sessionCaps = isObject(caps.sessionCapabilities) ? caps.sessionCapabilities : {};
  const authCaps = isObject(caps.auth) ? caps.auth : {};
  const mcpCaps = isObject(caps.mcpCapabilities) ? caps.mcpCapabilities : {};
  return {
    ...mapAgentCapabilities(raw),
    sessionDelete: isObject(sessionCaps.delete),
    sessionTitle: isObject(sessionCaps.title),
    sessionFork: isObject(sessionCaps.fork),
    sessionOptions: isObject(sessionCaps.options),
    authStatus: isObject(authCaps.status),
    authLogout: isObject(authCaps.logout),
    additionalDirectories: isObject(sessionCaps.additionalDirectories),
    mcpStdio: true,
    mcpHttp: mcpCaps.http === true,
    // v2-only namespaced extension; never advertised on v1.
    heldPromptCancel: false,
  };
}

/** All-or-nothing: undefined unless every element is a string (an empty array is valid). */
export function stringArray(v: unknown): string[] | undefined {
  return Array.isArray(v) && v.every((e) => typeof e === "string") ? (v as string[]) : undefined;
}

function stringRecord(v: unknown): Record<string, string> | undefined {
  if (!isObject(v)) return undefined;
  for (const value of Object.values(v)) {
    if (typeof value !== "string") return undefined;
  }
  return v as Record<string, string>;
}

/**
 * SDK-union guards over `initialize.authMethods`: an entry survives only with
 * a string `id` + `name`; a missing `type` means `agent` (protocol default).
 * Malformed entries are ignored, not fatal. Terminal entries keep only
 * well-formed `args`/`env`.
 */
export function parseAuthMethods(raw: unknown): AuthMethodView[] {
  return mapValid<AuthMethodView>(raw, (entry) => {
    if (!isObject(entry)) return undefined;
    if (typeof entry.id !== "string" || typeof entry.name !== "string") return undefined;
    if (entry.type === "terminal") {
      const args = stringArray(entry.args);
      const env = stringRecord(entry.env);
      // A terminal method whose args/env are present but malformed cannot be
      // relaunched faithfully — ignore the entry rather than guess.
      if (entry.args !== undefined && entry.args !== null && args === undefined) return undefined;
      if (entry.env !== undefined && entry.env !== null && env === undefined) return undefined;
      return {
        id: entry.id,
        name: entry.name,
        type: "terminal",
        ...(typeof entry.description === "string" ? { description: entry.description } : {}),
        ...(args !== undefined ? { args } : {}),
        ...(env !== undefined ? { env } : {}),
      };
    }
    if (entry.type === undefined || entry.type === null || entry.type === "agent") {
      return {
        id: entry.id,
        name: entry.name,
        type: "agent",
        ...(typeof entry.description === "string" ? { description: entry.description } : {}),
      };
    }
    // any other `type` value is unknown to this client — ignored
    return undefined;
  });
}

/** Routes agent requests through generation-owned hooks; supplied session IDs
 * must match the current owner, while request-scoped auth needs no session. */
export function registerAgentRequestHandlers<T extends ClientApp>(
  app: T,
  hooks: AgentRequestPort,
  events: AgentRequestEvents = {},
  /** The unparsed params of a permission request; absent: no rule applies. */
  rawRequest?: (requestId: unknown) => unknown,
): T {
  return app
    .onRequest(methods.client.session.requestPermission, (ctx) =>
      new Promise<RequestPermissionResponse>((resolve) => {
        const scope = requestOwnerScopeOf(hooks, ctx.params, ctx.requestId);
        const child = requestChildOf(scope, isObject(ctx.params) ? ctx.params.sessionId : undefined);
        const params: Record<string, unknown> = isObject(ctx.params) ? ctx.params : {};
        const toolCall = isObject(params.toolCall) ? params.toolCall : {};
        const facts = factsOfV1Request(rawRequest?.(ctx.requestId));
        try {
          hooks.registerInteraction({
            kind: "permission",
            requestId: String(ctx.requestId),
            wireRequestId: ctx.requestId ?? String(ctx.requestId),
            ...(child !== undefined ? { child } : {}),
            title: typeof toolCall.title === "string" ? toolCall.title : "permission request",
            toolKind: typeof toolCall.kind === "string" ? toolCall.kind : "other",
            rawInput: stringifyRawInput(toolCall.rawInput),
            locations: parsePermissionLocations(toolCall.locations),
            options: parsePermissionOptions(params.options),
            ...(facts !== undefined ? { facts } : {}),
          });
        } catch (error) {
          // THIS card failed construction — settle exactly
          // this request cancelled; never park an unreachable resolver and
          // never touch sibling requests.
          void error;
          events.permissionResponded?.("error");
          resolve({ outcome: { outcome: "cancelled" } });
          return;
        }
        trackPermissionRequest<RequestPermissionResponse>(hooks, events, {
          requestId: ctx.requestId,
          signal: ctx.signal,
          scope,
          resolve,
        });
      }),
    )
    .onRequest(methods.client.elicitation.create, (ctx) => {
      // Untrusted agent payload — shape-guard before anything is
      // tracked; malformed params are a JSON-RPC error, never a crash.
      const scope = requestOwnerScopeOf(hooks, ctx.params, ctx.requestId);
      // The elicitation params union carries sessionId only in its session
      // scope variant — read it structurally, never by narrowing the union.
      const child = requestChildOf(scope, fieldsOf(ctx.params).sessionId);
      const params: unknown = ctx.params;
      if (
        !isObject(params) ||
        typeof params.mode !== "string" ||
        params.mode.length === 0 ||
        typeof params.message !== "string"
      ) {
        throw new RequestError(-32602, "malformed elicitation/create params");
      }
      return createElicitationRequest<CreateElicitationResponse>(hooks, {
        mode: params.mode,
        message: params.message,
        params,
        requestId: ctx.requestId,
        signal: ctx.signal,
        scope,
        child,
      });
    })
    .onNotification(methods.client.elicitation.complete, (ctx) => {
      // Three-id rule — the ACP elicitationId is opaque here; the
      // aggregate decides whether it matches a tracked card.
      completeElicitationNotification(hooks, ctx.params);
    })
    .onNotification(methods.client.auth.statusUpdate, (ctx) => {
      hooks.authStatusUpdated?.(ctx.params);
    });
}

/** ParseAuthMethods-style guard over untrusted permission options —
 * malformed entries are ignored, never fatal, and never stored raw. */
export function parsePermissionOptions(raw: unknown): PermissionOptionView[] {
  return mapValid(raw, (entry) => {
    if (!isObject(entry)) return undefined;
    if (typeof entry.optionId !== "string" || typeof entry.name !== "string") return undefined;
    return {
      optionId: entry.optionId,
      name: entry.name,
      kind: typeof entry.kind === "string" ? entry.kind : "other",
    };
  });
}

/** The rawInput summary is plain TEXT in the renderer —
 * stringify whatever the agent sent (strings verbatim) and bound it so the
 * wire push stays small. The renderer truncates to 240 for display. */
const RAW_INPUT_WIRE_CAP = 2000;
export function stringifyRawInput(raw: unknown): string {
  let text: string;
  if (typeof raw === "string") text = raw;
  else {
    try { text = JSON.stringify(raw) ?? ""; } catch { return ""; }
  }
  return text.length > RAW_INPUT_WIRE_CAP ? `${text.slice(0, RAW_INPUT_WIRE_CAP)}…` : text;
}

/** Guard over untrusted tool-call locations — malformed entries dropped. */
export function parsePermissionLocations(raw: unknown): PermissionLocationView[] {
  if (!Array.isArray(raw)) return [];
  const locations: PermissionLocationView[] = [];
  for (const entry of raw.slice(0, 20)) {
    if (!isObject(entry) || typeof entry.path !== "string" || entry.path.length === 0) continue;
    const line = entry.line;
    locations.push({
      path: entry.path,
      ...(typeof line === "number" && Number.isInteger(line) && line >= 0 ? { line } : {}),
    });
  }
  return locations;
}

// --- Options/commands meta views --------------
// The parsing lives in the pure domain module so browser code
// shares one canonical projection without importing connection infrastructure.

export type InitializeDeps = {
  /** Where the one-line `agentInfo` greeting goes; chats log it themselves with their identity. */
  logLine?(line: string): void;
};

export type ClientProfile = Readonly<{
  clientInfo: NonNullable<InitializeRequest["clientInfo"]>;
  clientCapabilities: NonNullable<InitializeRequest["clientCapabilities"]>;
}>;

/** What every host of the client supports in a v1 session. */
export const SESSION_CAPABILITIES = { cursors: {}, configOptions: { boolean: {} } };

/**
 * Sends `initialize`, validates the response, records capabilities, and logs
 * the agent greeting. On a version mismatch or malformed response the
 * connection is closed and an explicit error is thrown — no negotiation, no
 * silent hang.
 */
export async function initializeConnection(
  conn: ClientConnection,
  deps: InitializeDeps,
  clientVersion: string,
  profile: ClientProfile = {
    clientCapabilities: { auth: { terminal: true }, elicitation: { form: {}, url: {} }, session: SESSION_CAPABILITIES, subagents: {} },
    clientInfo: { name: "vscode-schaltpult", version: clientVersion },
  },
): Promise<InitializeResult> {
  const init = await requestInitialize(conn, {
    protocolVersion: PROTOCOL_VERSION,
    // Advertise exactly the implemented client
    // capabilities — terminal auth plus the elicitation modes this host
    // handles. Each supported elicitation mode must be explicit.
    clientCapabilities: profile.clientCapabilities,
    clientInfo: profile.clientInfo,
  });

  if (typeof init.protocolVersion !== "number") {
    const err = new MalformedInitializeResponseError("protocolVersion is not a number");
    conn.close(err);
    throw err;
  }
  if (init.protocolVersion !== PROTOCOL_VERSION) {
    const err = new ProtocolVersionMismatchError(init.protocolVersion);
    conn.close(err);
    throw err;
  }

  // Optional and nullable in the v1 schema; a present value must be complete.
  const info = init.agentInfo ?? undefined;
  if (info !== undefined && (!isObject(info) || typeof info.name !== "string" || typeof info.version !== "string")) {
    const err = new MalformedInitializeResponseError("agentInfo.name/version malformed");
    conn.close(err);
    throw err;
  }

  if (info !== undefined) deps.logLine?.(`${info.name} ${info.version}`);

  return {
    protocolVersion: init.protocolVersion,
    ...(info !== undefined ? { agentInfo: { name: info.name, version: info.version } } : {}),
    capabilities: mapPeerCapabilities(init.agentCapabilities),
    authMethods: parseAuthMethods(init.authMethods),
  };
}
