// v2 `initialize` handshake. The v2 SDK client rejects any
// response whose protocolVersion is not 2 before returning it, so this module
// maps the request shape, the response capabilities and the SDK's failure
// modes. A v1-only agent's reply is identified from the raw response frame
// (`observeInitializeExchange`), not guessed from the SDK's parse error.

import {
  RequestError,
  methods,
  type ClientConnection,
  type InitializeRequest,
  type InitializeResponse,
  type Stream,
} from "@agentclientprotocol/sdk/experimental/v2/unstable";
import {
  MalformedInitializeResponseError,
  ProtocolVersionMismatchError,
  stringArray,
  type InitializeDeps,
} from "../../connection/connection.js";
import type { AuthMethodView, InitializeResult } from "../../connection/initializeTypes.js";
import type { PeerCapabilities } from "../../connection/initializeTypes.js";
import { isPlainObject as isObject } from "../../util/guards.js";
import { errorMessage } from "../../util/errorMessage.js";

/** The client side of the v2 handshake, split the same way as v1's profile. */
export type V2ClientProfile = {
  clientInfo: { name: string; version: string; title?: string };
  /** Per-host elicitation support; omitted modes are not advertised. */
  elicitation: { form: boolean; url: boolean };
  /** The host can run the agent in an interactive terminal; false = not advertised. */
  terminalAuth: boolean;
};

export function v2ClientProfile(
  name: string,
  clientVersion: string,
  elicitation: { form: boolean; url: boolean } = { form: true, url: true },
  host: { terminalAuth: boolean } = { terminalAuth: true },
): V2ClientProfile {
  return {
    clientInfo: { name, version: clientVersion, title: "Schaltpult" },
    elicitation,
    terminalAuth: host.terminalAuth,
  };
}

export function v2InitializeRequest(profile: V2ClientProfile): InitializeRequest {
  const { form, url } = profile.elicitation;
  return {
    protocolVersion: 2,
    info: {
      name: profile.clientInfo.name,
      version: profile.clientInfo.version,
      ...(profile.clientInfo.title !== undefined ? { title: profile.clientInfo.title } : {}),
    },
    // Terminal auth where the host has a terminal, applying `session_rewound`, and exactly the handled elicitation modes;
    // no subagents marker in v2.
    capabilities: {
      ...(profile.terminalAuth ? { auth: { terminal: {} } } : {}),
      session: { rewind: {} },
      ...(form || url
        ? { elicitation: { ...(form ? { form: {} } : {}), ...(url ? { url: {} } : {}) } }
        : {}),
    },
  };
}

/** v2 terminal env is `[{name,value}]`; a duplicate name cannot be relaunched
 * faithfully, so the whole method is dropped (task 2). */
function envRecord(value: unknown): Record<string, string> | undefined {
  if (!Array.isArray(value)) return undefined;
  const env: Record<string, string> = {};
  for (const entry of value) {
    if (!isObject(entry) || typeof entry.name !== "string" || typeof entry.value !== "string") return undefined;
    if (Object.hasOwn(env, entry.name)) return undefined;
    env[entry.name] = entry.value;
  }
  return env;
}

/**
 * Presence checks, never boolean values: in v2 a support marker is an object
 * (plan task 2). `session` present commits the agent to the baseline session
 * methods; `loadSession` reports the replay-capable reopen (v2 resume +
 * replayFrom), not a v1 `session/load` method.
 */
export function mapV2Capabilities(raw: unknown, authMethods?: unknown): PeerCapabilities {
  const caps = isObject(raw) ? raw : {};
  const session = isObject(caps.session) ? caps.session : undefined;
  const prompt = session !== undefined && isObject(session.prompt) ? session.prompt : undefined;
  const mcp = session !== undefined && isObject(session.mcp) ? session.mcp : undefined;
  const promptMeta = prompt !== undefined && isObject(prompt._meta) ? prompt._meta : undefined;
  return {
    // v2 has no session/load method, but session/resume + replayFrom is the
    // transcript-carrying reopen: the host's History reopen and crash
    // recovery key off this flag to choose replay.
    loadSession: session !== undefined,
    prompt: prompt !== undefined,
    mcp: mcp !== undefined,
    session: session !== undefined,
    sessionList: session !== undefined,
    sessionResume: session !== undefined,
    sessionClose: session !== undefined,
    auth: isObject(caps.auth),
    providers: isObject(caps.providers),
    nes: false,
    promptImage: prompt !== undefined && isObject(prompt.image),
    promptAudio: prompt !== undefined && isObject(prompt.audio),
    promptEmbeddedContext: prompt !== undefined && isObject(prompt.embeddedContext),
    sessionDelete: session !== undefined && isObject(session.delete),
    sessionTitle: session !== undefined && isObject(session.title),
    sessionFork: session !== undefined && isObject(session.fork),
    sessionOptions: session !== undefined && isObject(session.options),
    authStatus: isObject(caps.auth) && isObject(caps.auth.status),
    quota: isObject(caps.quota),
    // A non-empty list commits the agent to auth/login and auth/logout.
    authLogout: Array.isArray(authMethods) && authMethods.length > 0,
    additionalDirectories: session !== undefined && isObject(session.additionalDirectories),
    mcpStdio: mcp !== undefined && isObject(mcp.stdio),
    mcpHttp: mcp !== undefined && isObject(mcp.http),
    // Namespaced extension: object presence means supported; malformed values are ignored.
    heldPromptCancel: promptMeta !== undefined && isObject(promptMeta["dev.schaltpult/heldPromptCancel"]),
  };
}

/**
 * Guarded v2 `authMethods`: `methodId` + a required `type`; terminal `env`
 * arrays become the unchanged record form the auth controller consumes.
 * Unknown types stay ignored, exactly as on v1.
 */
export function parseV2AuthMethods(raw: unknown): AuthMethodView[] {
  if (!Array.isArray(raw)) return [];
  const methods: AuthMethodView[] = [];
  for (const entry of raw) {
    if (!isObject(entry)) continue;
    if (typeof entry.methodId !== "string" || typeof entry.name !== "string") continue;
    if (typeof entry.type !== "string" || entry.type.length === 0) continue;
    if (entry.type === "terminal") {
      const args = stringArray(entry.args);
      if (entry.args !== undefined && entry.args !== null && args === undefined) continue;
      const env = envRecord(entry.env);
      if (entry.env !== undefined && entry.env !== null && env === undefined) continue;
      methods.push({
        id: entry.methodId,
        name: entry.name,
        type: "terminal",
        ...(typeof entry.description === "string" ? { description: entry.description } : {}),
        ...(args !== undefined ? { args } : {}),
        ...(env !== undefined ? { env } : {}),
      });
    } else if (entry.type === "agent") {
      methods.push({
        id: entry.methodId,
        name: entry.name,
        type: "agent",
        ...(typeof entry.description === "string" ? { description: entry.description } : {}),
      });
    }
  }
  return methods;
}

/**
 * The raw agent→client frames, inspected for the initialize response's
 * `protocolVersion` before the v2 SDK validates (and rejects) it. A v1-only
 * agent's reply is exactly the case the SDK's parse error cannot describe.
 */
type InitializeExchangeObserver = {
  stream: Stream;
  protocolVersion(): unknown;
};

export function observeInitializeExchange(stream: Stream): InitializeExchangeObserver {
  let seen: unknown;
  let observed = false;
  const readable = stream.readable.pipeThrough(
    new TransformStream<unknown, unknown>({
      transform(message, controller) {
        if (!observed && isObject(message) && "result" in message) {
          const result = message.result;
          if (isObject(result) && Object.hasOwn(result, "protocolVersion")) {
            observed = true;
            seen = result.protocolVersion;
          }
        }
        controller.enqueue(message);
      },
    }),
  );
  return {
    stream: { writable: stream.writable, readable } as Stream,
    protocolVersion: () => seen,
  };
}

function supportedVersionsOf(data: unknown): number[] | undefined {
  if (!isObject(data) || !Array.isArray(data.supported)) return undefined;
  const versions = data.supported.filter((value): value is number => typeof value === "number");
  return versions.length > 0 ? versions : undefined;
}

/**
 * Maps the v2 SDK's initialize failure to the app's explicit errors. The SDK
 * rejects a v1 reply while parsing its required v2 `info`; the raw frame
 * observer supplies the received version. A -32022 already names the agent's
 * supported versions.
 */
export function mapV2InitializeError(error: unknown, observedProtocolVersion: unknown): Error {
  if (error instanceof RequestError) {
    if (error.code === -32022) {
      const supported = supportedVersionsOf(error.data);
      return new Error(
        supported !== undefined
          ? `Agent does not support ACP v2 — it supports protocol version(s) ${supported.join(", ")}`
          : "Agent does not support ACP v2 (no supported protocol version was reported)",
      );
    }
    if (error.code === -32600) {
      if (isObject(error.data) && typeof error.data.receivedProtocolVersion === "number") {
        return new ProtocolVersionMismatchError(error.data.receivedProtocolVersion);
      }
    }
    return error;
  }
  if (typeof observedProtocolVersion === "number" && observedProtocolVersion !== 2) {
    return new ProtocolVersionMismatchError(observedProtocolVersion);
  }
  const detail = errorMessage(error);
  return new MalformedInitializeResponseError(detail);
}

export type V2InitializeDeps = InitializeDeps & {
  /** Raw-frame observer; absent in hand-built connections. */
  observedProtocolVersion?(): unknown;
};

/**
 * Sends the v2 `initialize`, validates the response, records capabilities and
 * logs the greeting. Any failure closes the connection: the v2 SDK has no
 * fallback of its own and an uninitialized connection is unusable.
 */
export async function initializeConnectionV2(
  conn: ClientConnection,
  deps: V2InitializeDeps,
  profile: V2ClientProfile,
): Promise<InitializeResult> {
  let response: InitializeResponse;
  try {
    response = await conn.agent.request(methods.agent.initialize, v2InitializeRequest(profile));
  } catch (error) {
    const mapped = mapV2InitializeError(error, deps.observedProtocolVersion?.());
    conn.close(mapped);
    throw mapped;
  }

  if (response.protocolVersion !== 2) {
    // Defensive: the SDK already enforces this; never continue on another version.
    const err = new ProtocolVersionMismatchError(response.protocolVersion);
    conn.close(err);
    throw err;
  }
  const info = response.info;
  if (!isObject(info) || typeof info.name !== "string" || typeof info.version !== "string") {
    const err = new MalformedInitializeResponseError("info.name/version missing");
    conn.close(err);
    throw err;
  }
  deps.logLine?.(`${info.name} ${info.version}`);
  return {
    protocolVersion: 2,
    agentInfo: { name: info.name, version: info.version },
    capabilities: mapV2Capabilities(response.capabilities, response.authMethods),
    authMethods: parseV2AuthMethods(response.authMethods),
  };
}
