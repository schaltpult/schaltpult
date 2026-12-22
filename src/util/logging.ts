// Output channels. Channel creation is injected so tests (and
// non-VS Code hosts) supply an in-memory implementation. Env values are
// never formatted into either channel by this module.

import type { ConnectionIdentity } from "../domain/connectionIdentity.js";
import { isObjectLike } from "./guards.js";
import {
  createLevelledLog,
  oneLine,
  type LevelledLog,
  type LogLevel,
} from "./log.js";

import { createWireTrace } from "./wireTrace.js";

export { oneLine } from "./log.js";

export type LogChannel = {
  appendLine(line: string): void;
  /** Reveals the channel (`preserveFocus` keeps the editor focused); optional for in-memory test implementations. */
  show?(preserveFocus?: boolean): void;
};

export type TrafficDirection = "client->agent" | "agent->client";

export type LogChannels = {
  /** The "Schaltpult" channel's levelled log. */
  log: LevelledLog;
  /** Reveals the "Schaltpult" channel (`preserveFocus` keeps the editor focused). */
  reveal(preserveFocus?: boolean): void;
  /**
   * Explicit enabling call: lazily creates (once) and returns the "Schaltpult
   * Traffic" channel and grants logging permission.
   */
  enableTraffic(): LogChannel;
  /** Synchronously grants/revokes traffic logging permission. */
  setTrafficEnabled(enabled: boolean): void;
  /** Whether traffic logging is currently authorized. */
  isTrafficEnabled(): boolean;
  /** Live transport tap: appends iff logging permission is granted. */
  tap(direction: TrafficDirection, frame: string): void;
  bindTraffic(identity: ConnectionIdentity): (direction: TrafficDirection, frame: string) => void;
  /** Discovery connections carry their agent label, never a
   * synthetic chat identity. Same classifier, redaction and permission guard
   * as `bindTraffic`. */
  bindDiscoveryTraffic(agentName: string): (direction: TrafficDirection, frame: string) => void;
};

export type CreateLogChannelsOptions = {
  createChannel: (name: string) => LogChannel;
  logTraffic: boolean;
  logLevel: LogLevel;
  now?: () => Date;
};

/** Base64 payloads (attachment file bytes) must never land
 * verbatim in the traffic log. Truncation applies to the LOGGED text only —
 * the wire frame itself is untouched. Generic on serialized frame text, so
 * any base64-carrying field (image/audio data, blobs, nested resources) is
 * covered without per-call-site edits. */
const TRAFFIC_LOG_BASE64_LIMIT = 4096;
// Whitespace-chunked base64 must be redacted too — ANY number
// of whitespace-separated runs of 256+ chars (two 3 000-char lines is exactly
// how JSON pretty-printers wrap long strings, and must not evade redaction).
// A leading 256+ base64 run followed by further whitespace-separated 256+
// runs, with optional =/= padding. Scanned linearly: a regex alternation over
// runs of this shape backtracks quadratically on megabyte-scale image base64
// (a single 8 MiB image ≈ 11 M chars froze the extension host for minutes).
const CHUNK_MIN = 256;
const isB64Char = (c: string): boolean =>
  (c >= "A" && c <= "Z") || (c >= "a" && c <= "z") || (c >= "0" && c <= "9") || c === "+" || c === "/";
const isWs = (c: string): boolean => c === " " || c === "\t" || c === "\n" || c === "\r";

function nextChunkedRun(text: string, from: number): { start: number; end: number } | null {
  let i = from;
  while (i < text.length) {
    if (!isB64Char(text[i])) { i++; continue; }
    let j = i;
    while (j < text.length && isB64Char(text[j])) j++;
    if (j - i <= TRAFFIC_LOG_BASE64_LIMIT && j - i < CHUNK_MIN) { i = j; continue; }
    let end = j;
    for (;;) {
      let w = end;
      while (w < text.length && isWs(text[w])) w++;
      if (w === end) break;
      let e = w;
      while (e < text.length && isB64Char(text[e])) e++;
      if (e - w < CHUNK_MIN) break;
      end = e;
    }
    if (end < text.length && text[end] === "=") {
      end++;
      if (end < text.length && text[end] === "=") end++;
    }
    // Standalone runs need the plain-run threshold; chunked sequences start at 256.
    if (end > j || j - i > TRAFFIC_LOG_BASE64_LIMIT) return { start: i, end };
    i = end;
  }
  return null;
}

export function redactTrafficFrameText(text: string): string {
  // Run.length counts UTF-16 chars (incl. matched whitespace), not
  // decoded bytes — label accordingly.
  let out = "";
  let copied = 0;
  for (;;) {
    const hit = nextChunkedRun(text, copied);
    if (hit === null) break;
    out += text.slice(copied, hit.start) + `[${hit.end - hit.start} base64 chars omitted]`;
    copied = hit.end;
  }
  return copied === 0 ? text : out + text.slice(copied);
}

/** `auth/status` answers and `auth/status_update` name the user's accounts: `name`,
 * `email` and `organization` never reach a log. Every other frame is returned as is. */
function redactAccounts(frame: string): string {
  if (!/"accounts"/.test(frame)) return frame;
  let parsed: unknown;
  try {
    parsed = JSON.parse(frame);
  } catch {
    return frame;
  }
  if (!isObjectLike(parsed)) return frame;
  const status = isObjectLike(parsed.result) ? parsed.result : parsed.params;
  if (!isObjectLike(status) || typeof status.state !== "string" || !Array.isArray(status.accounts)) return frame;
  for (const account of status.accounts as unknown[]) {
    if (!isObjectLike(account)) continue;
    for (const key of ["name", "email", "organization"]) {
      if (account[key] !== undefined && account[key] !== null) account[key] = "[omitted]";
    }
  }
  return JSON.stringify(parsed);
}

/** JSON-RPC ids are strings/numbers/null by convention; a hostile agent can
 * send any JSON value. Format total, never throw. */
function formatId(id: unknown): string {
  if (id === null || typeof id === "string" || typeof id === "number" || typeof id === "boolean") {
    return String(id);
  }
  try {
    return JSON.stringify(id) ?? "null";
  } catch {
    return "?";
  }
}

/** The class token is host text but its method/id come from the frame; apply
 * the same redaction guarantee as the frame body. */
function token(value: string): string {
  return redactTrafficFrameText(oneLine(value));
}

type ParsedTrafficFrame =
  | { kind: "request"; method: string; id: unknown }
  | { kind: "notification"; method: string }
  | { kind: "response"; id: unknown }
  | { kind: "raw" };

/** One parse path for the classifier and the kind helper, so the two can
 * never drift. Pure and total — hostile output is RAW. */
function parseTrafficFrame(frame: string): ParsedTrafficFrame {
  let parsed: unknown;
  try {
    parsed = JSON.parse(frame);
  } catch {
    return { kind: "raw" };
  }
  if (!isObjectLike(parsed)) return { kind: "raw" };
  const o = parsed;
  const method = typeof o.method === "string" ? o.method : undefined;
  const hasId = "id" in o;
  if (method !== undefined && hasId) return { kind: "request", method, id: o.id };
  if (method !== undefined) return { kind: "notification", method };
  if (hasId) return { kind: "response", id: o.id };
  return { kind: "raw" };
}

/** JSON-RPC class of one complete transport line. Pure and total —
 * hostile or truncated agent output is RAW, never a throw. */
export function classifyTrafficFrame(frame: string): string {
  const parsed = parseTrafficFrame(frame);
  switch (parsed.kind) {
    case "request":
      return `REQUEST ${token(parsed.method)} id=${token(formatId(parsed.id))}`;
    case "notification":
      return `NOTIFICATION ${token(parsed.method)}`;
    case "response":
      return `RESPONSE id=${token(formatId(parsed.id))}`;
    case "raw":
      return "RAW";
  }
}

/** The structured class for the traffic ring, without the formatted
 * detail (the UI must not re-parse the display text). */
export function trafficFrameKind(frame: string): "request" | "response" | "notification" | "raw" {
  return parseTrafficFrame(frame).kind;
}

/** Classification runs on the raw frame; redaction touches the frame text only,
 * so the identity prefix and class token can never be truncated. RAW omits the
 * direction token — a non-JSON fragment has no recoverable direction. */
export function renderTrafficLine(prefix: string, direction: TrafficDirection, frame: string): string {
  const cls = classifyTrafficFrame(frame);
  const body = cls === "RAW"
    ? `RAW ${redactTrafficFrameText(frame)}`
    : `${direction} ${cls} ${redactTrafficFrameText(redactAccounts(frame))}`;
  return prefix.length === 0 ? body : `${prefix} ${body}`;
}

export function createLogChannels(options: CreateLogChannelsOptions): LogChannels {
  const { createChannel, logTraffic, logLevel } = options;
  const client = createChannel("Schaltpult");
  const log = createLevelledLog({
    write: (line) => client.appendLine(line),
    level: logLevel,
    now: options.now ?? (() => new Date()),
  });
  let traffic: LogChannel | null = null;
  let trafficEnabled = logTraffic;
  const enableTraffic = (): LogChannel => {
    if (traffic === null) {
      traffic = createChannel("Schaltpult Traffic");
      traffic.appendLine(
        "WARNING: logged traffic frames may include sensitive content (prompts, file contents, credentials).",
      );
    }
    trafficEnabled = true;
    return traffic;
  };
  if (logTraffic) enableTraffic();
  const append = (line: string): void => {
    if (trafficEnabled) enableTraffic().appendLine(line);
  };
  return {
    log,
    reveal: (preserveFocus) => { client.show?.(preserveFocus); },
    enableTraffic,
    setTrafficEnabled: (enabled) => {
      trafficEnabled = enabled;
    },
    isTrafficEnabled: () => trafficEnabled,
    // Guard BEFORE redaction: the tap is always installed, and building the
    // redacted line for every frame would tax (or, pre-fix, hang) the host
    // even with traffic logging off.
    tap: (direction, frame) => { if (trafficEnabled) append(renderTrafficLine("", direction, frame)); },
    bindTraffic: ({ chatId, generation }) => {
      const prefix = `[chat=${chatId} generation=${generation}]`;
      const trace = createWireTrace(log, prefix);
      return (direction, frame) => { trace(direction, frame); if (trafficEnabled) append(renderTrafficLine(prefix, direction, frame)); };
    },
    bindDiscoveryTraffic: (agentName) => {
      const prefix = `[discovery agent=${oneLine(agentName)}]`;
      const trace = createWireTrace(log, prefix);
      return (direction, frame) => { trace(direction, frame); if (trafficEnabled) append(renderTrafficLine(prefix, direction, frame)); };
    },
  };
}

/** Pure schaltpult.logTraffic toggle response — unit-testable without vscode. */
export function createTrafficConfigHandler(channels: LogChannels): (newValue: boolean) => void {
  return (newValue) => {
    // Revoke permission before appending the client status line so no frame
    // racing the message can be appended.
    channels.setTrafficEnabled(newValue);
    if (newValue) channels.enableTraffic().show?.();
    else channels.log.info("traffic logging off");
  };
}
