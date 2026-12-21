// Debug-level trace of the ACP wire, shared by both hosts and by chat and discovery
// connections: one line per request, response and notification, with its duration and
// size. It names methods, ids, enum values and counts only. Message content, tool titles
// and arguments, error texts and paths are never read into a line; the opt-in traffic
// log is the place for whole frames.
//
// Streams stay readable: of a run of identical updates (agent_message_chunk, ...) the
// first is logged at once and the rest as one summary line when the run ends.

import { isPlainObject } from "./guards.js";
import type { Log } from "./log.js";

type Direction = "client->agent" | "agent->client";

/** A frame above this size is logged by size only, so debug never parses bulk data twice. */
const MAX_PARSED_CHARS = 1024 * 1024;

/** Agent-supplied names and ids: shown only when they look like one. */
export function safeToken(value: unknown): string {
  if (typeof value === "number" || typeof value === "boolean" || value === null) return String(value);
  return typeof value === "string" && /^[\w$/.:@-]{1,100}$/.test(value) ? value : "(unprintable)";
}

const sizeOf = (chars: number): string => chars < 1024 ? `${chars} chars` : `${(chars / 1024).toFixed(1)}k chars`;

/** `name=value` for each listed scalar field that is present. */
function scalars(source: Record<string, unknown>, names: readonly string[]): string[] {
  return names.flatMap((name) => {
    const value = source[name];
    return value === undefined || value === null || typeof value === "object" ? [] : [`${name}=${safeToken(value)}`];
  });
}

const UPDATE_FIELDS = ["toolCallId", "kind", "status", "state", "stopReason", "currentModeId", "used", "size", "messageId", "terminalId", "planId", "childSessionId"] as const;
const PARAM_FIELDS = ["sessionId", "protocolVersion", "configId", "modeId", "methodId", "requestId", "terminalId", "toolCallId"] as const;
const RESULT_FIELDS = ["sessionId", "protocolVersion", "stopReason", "messageId", "terminalId"] as const;

/** A capability object as dotted names: `true` and `{}` mean advertised, other scalars
 * show their value, null means absent. Bounded, because an agent sends it. */
function capabilityNames(value: unknown, path = "", depth = 0): string[] {
  if (isPlainObject(value)) {
    const entries = Object.entries(value).slice(0, 50);
    if (entries.length === 0 || depth >= 6) return path === "" ? [] : [path];
    return entries.flatMap(([name, inner]) =>
      capabilityNames(inner, `${path}${path === "" ? "" : "."}${safeToken(name)}`, depth + 1));
  }
  if (value === undefined || value === null) return [];
  if (value === true) return [path];
  return [`${path}=${Array.isArray(value) ? `[${value.length}]` : safeToken(value)}`];
}

/** What one side of `initialize` says about itself (v1 and v2 field names). */
function describeAdvertisement(body: Record<string, unknown>): string {
  const info = [body.info, body.clientInfo, body.agentInfo].find(isPlainObject);
  const names = capabilityNames(body.capabilities ?? body.clientCapabilities ?? body.agentCapabilities).slice(0, 100);
  // Ids and types only: a method may also hold environment values.
  const auth = Array.isArray(body.authMethods)
    ? body.authMethods.slice(0, 20).filter(isPlainObject).map((method) => `${safeToken(method.id ?? method.methodId)}:${safeToken(method.type ?? "agent")}`)
    : [];
  return [
    `capabilities: ${names.length > 0 ? names.join(", ") : "none"}`,
    ...(info === undefined ? [] : [`name: ${safeToken(info.name)} ${safeToken(info.version)}`]),
    ...(auth.length === 0 ? [] : [`auth methods: ${auth.join(", ")}`]),
  ].join("; ");
}

export function createWireTrace(log: Log, prefix: string, now: () => number = Date.now): (direction: Direction, frame: string) => void {
  /** Requests waiting for their answer, keyed by sender and id. */
  const pending = new Map<string, { method: string; at: number }>();
  let mainSession: unknown;
  let run: { key: string; more: number; chars: number; at: number } | undefined;

  const write = (text: string): void => log.debug(`${prefix} wire ${text}`);

  function endRun(): void {
    const ended = run;
    run = undefined;
    if (ended !== undefined && ended.more > 0) {
      write(`${ended.key}: ${ended.more} more in ${now() - ended.at}ms (${sizeOf(ended.chars)})`);
    }
  }

  function trace(direction: Direction, frame: string): void {
    const arrow = direction === "client->agent" ? "->" : "<-";
    const size = sizeOf(frame.length);
    if (frame.length > MAX_PARSED_CHARS) {
      endRun();
      write(`${arrow} large frame (${size}, not parsed)`);
      return;
    }
    let message: unknown;
    try { message = JSON.parse(frame); } catch { message = undefined; }
    if (!isPlainObject(message)) {
      endRun();
      write(`${arrow} not a JSON-RPC message (${size})`);
      return;
    }
    const params = isPlainObject(message.params) ? message.params : {};
    if (typeof message.method === "string") {
      const method = safeToken(message.method);
      const update = isPlainObject(params.update) ? params.update : undefined;
      mainSession ??= params.sessionId;
      if (message.id === undefined && update !== undefined) {
        const variant = safeToken(update.sessionUpdate);
        const child = params.sessionId === mainSession ? "" : ` session=${safeToken(params.sessionId)}`;
        const streamed = variant.endsWith("_chunk");
        const key = `${arrow} ${method} ${variant}${child}`;
        if (streamed && run?.key === key) {
          run.more += 1;
          run.chars += frame.length;
          return;
        }
        endRun();
        if (streamed) run = { key, more: 0, chars: 0, at: now() };
        write(`${key} (${[...scalars(update, UPDATE_FIELDS), size].join(", ")})`);
        return;
      }
      endRun();
      const details = [...scalars(params, PARAM_FIELDS), size].join(", ");
      if (message.id === undefined) {
        write(`${arrow} ${method} (notification, ${details})`);
        return;
      }
      pending.set(`${direction} ${JSON.stringify(message.id)}`, { method, at: now() });
      write(`${arrow} ${method} #${safeToken(message.id)} (request, ${details})`);
      if (method === "initialize") write(`${arrow} client advertises ${describeAdvertisement(params)}`);
      return;
    }
    endRun();
    // An answer travels against its request.
    const asked = `${direction === "client->agent" ? "agent->client" : "client->agent"} ${JSON.stringify(message.id)}`;
    const request = pending.get(asked);
    pending.delete(asked);
    const took = request === undefined ? "without a known request" : `after ${now() - request.at}ms`;
    const result = isPlainObject(message.result) ? message.result : {};
    if (message.error === undefined) mainSession ??= result.sessionId;
    const outcome = message.error === undefined
      ? ["ok", ...scalars(result, RESULT_FIELDS)]
      : [`error code=${safeToken(isPlainObject(message.error) ? message.error.code : undefined)}`];
    write(`${arrow} ${request?.method ?? "answer"} #${safeToken(message.id)} answered ${took} (${[...outcome, size].join(", ")})`);
    if (request?.method === "initialize" && message.error === undefined) write(`${arrow} agent advertises ${describeAdvertisement(result)}`);
  }

  return (direction, frame) => {
    // Nothing is parsed unless the line can be written.
    if (log.debugEnabled?.() === false) return;
    try {
      trace(direction, frame);
    } catch {
      // Tracing must never disturb the transport it observes.
    }
  };
}
