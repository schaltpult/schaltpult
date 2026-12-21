// Chat lifecycle logging, shared by every chat module (and so by both hosts).
// Debug is the default level; `chatLog` raises the few lines that matter at info,
// warn or error (one concise line per milestone or failure). Lines carry the
// `[chat=<id> generation=<n>]` prefix so one chat can be grepped. Never pass message content here: IDs, counts, types, enum values and
// durations only; agent-supplied text goes through the redactor first.

import { isNormalizedUpdate } from "../protocol/normalized.js";
import { isPlainObject } from "../util/guards.js";
import type { Log } from "../util/log.js";

type ChatDebugDeps = { readonly log: Log; readonly now?: () => number };
type ChatIdent = { readonly chatId: string; readonly generation?: number };

/** Agent-authored error text passes through the connection's launch-secret redactor. */
export function redactDetail(redact: ((text: string) => string) | undefined, text: string): string {
  return redact === undefined ? text : redact(text);
}

/** The prefix every line about one chat starts with. */
export function chatTag(ident: ChatIdent): string {
  return `[chat=${ident.chatId}${ident.generation === undefined ? "" : ` generation=${ident.generation}`}]`;
}

/** One line for a chat (and generation, when one is known) at the given level. */
export function chatLog(deps: ChatDebugDeps, ident: ChatIdent, level: "error" | "warn" | "info" | "debug", text: string): void {
  deps.log[level](`${chatTag(ident)} chatAggregate: ${text}`);
}

/** One debug line for a chat (and generation, when one is known). */
export function chatDebug(deps: ChatDebugDeps, ident: ChatIdent, text: string): void {
  chatLog(deps, ident, "debug", text);
}

/** The injected clock (tests) or the wall clock. */
export function chatNow(deps: ChatDebugDeps): number {
  return deps.now === undefined ? Date.now() : deps.now();
}

/** Safe shape of a prompt payload: block count and per-type counts, never content. */
export function describeBlocks(blocks: ReadonlyArray<{ type: string }>): string {
  const counts = new Map<string, number>();
  for (const block of blocks) counts.set(block.type, (counts.get(block.type) ?? 0) + 1);
  return `blocks=${blocks.length} types=${[...counts].map(([type, n]) => `${type}:${n}`).join(",")}`;
}

/** The advertised capability names (host-typed record keys), or "none". */
export function describeCapabilities(capabilities: object | undefined): string {
  const names = Object.entries(capabilities ?? {}).filter(([, on]) => on === true).map(([name]) => name);
  return names.length > 0 ? names.join(", ") : "none";
}

/** Agent-supplied enum value: anything that is not a plain identifier is not logged. */
function enumToken(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return /^[A-Za-z0-9_-]{1,40}$/.test(value) ? value : "other";
}

type ObservedTool = { id: string; kind?: string; status?: string };
type ObservedUpdate = { response?: string; tool?: ObservedTool };

/** What one session/update means for the trace; both wire forms (raw v1, normalized v2).
 * `response` names agent output; user echoes, state and metadata are not a response. */
function observedUpdate(update: unknown): ObservedUpdate {
  if (isNormalizedUpdate(update)) {
    switch (update.kind) {
      case "message":
      case "messageChunk":
        return update.role === "user" ? {} : { response: update.role === "thought" ? "thought" : "message" };
      case "tool": {
        const { kind, status } = update.fields;
        return {
          response: "tool",
          tool: {
            id: update.toolCallId,
            ...(kind.kind === "set" ? { kind: enumToken(kind.value) } : {}),
            ...(status.kind === "set" ? { status: enumToken(status.value) } : {}),
          },
        };
      }
      case "plan":
      case "terminal":
        return { response: update.kind };
      default:
        return {};
    }
  }
  if (!isPlainObject(update)) return {};
  switch (update.sessionUpdate) {
    case "agent_message_chunk":
      return { response: "message" };
    case "agent_thought_chunk":
      return { response: "thought" };
    case "plan":
      return { response: "plan" };
    case "tool_call":
    case "tool_call_update":
      return {
        response: "tool",
        ...(typeof update.toolCallId === "string"
          ? { tool: { id: update.toolCallId, kind: enumToken(update.kind), status: enumToken(update.status) } }
          : {}),
      };
    default:
      return {};
  }
}

const TOOL_ENDED = new Set(["completed", "failed", "cancelled"]);

/** The per-turn trace. `start()` on leaving idle, `end()` on every path that returns the
 * turn to idle (settle, crash, close, reconnect); `end()` is a no-op unless a turn is being
 * tracked, so no path can log a turn twice. `observe()` sees every root and child update:
 * one "first response" line per turn and one started/ended line per tool call, never a line
 * per streamed chunk. */
export type TurnLog = {
  start(): void;
  observe(ident: ChatIdent, sessionId: string, subagent: boolean, update: unknown): void;
  end(ident: ChatIdent, outcome: string, via?: string): void;
};

export function createTurnLog(deps: ChatDebugDeps): TurnLog {
  let turn: { startedAt: number; updates: number; toolCalls: number; responded: boolean } | undefined;
  /** Unfinished tool calls. They may outlive their turn (v2 background work), not their generation. */
  const tools = new Map<string, { startedAt: number; kind: string }>();
  let generation: number | undefined;
  /** Tool calls already ended: later patches of them are not a new call. */
  const ended = new Set<string>();
  return {
    start() {
      if (turn !== undefined) return;
      turn = { startedAt: chatNow(deps), updates: 0, toolCalls: 0, responded: false };
    },
    observe(ident, sessionId, subagent, update) {
      if (ident.generation !== generation) {
        generation = ident.generation;
        tools.clear();
        ended.clear();
      }
      if (turn !== undefined) turn.updates += 1;
      const { response, tool } = observedUpdate(update);
      if (turn !== undefined && !turn.responded && response !== undefined) {
        turn.responded = true;
        chatDebug(deps, ident, `first response after ${chatNow(deps) - turn.startedAt}ms (type=${response}, subagent=${subagent})`);
      }
      if (tool === undefined) return;
      const key = JSON.stringify([sessionId, tool.id]);
      let known = tools.get(key);
      if (known === undefined) {
        // Outside a turn an unknown call is replayed history, not new work.
        if (turn === undefined || ended.has(key)) return;
        known = { startedAt: chatNow(deps), kind: tool.kind ?? "other" };
        tools.set(key, known);
        turn.toolCalls += 1;
        chatDebug(deps, ident, `tool call started (toolCallId=${tool.id}, kind=${known.kind}, subagent=${subagent})`);
      } else if (tool.kind !== undefined) {
        known.kind = tool.kind;
      }
      if (tool.status === undefined || !TOOL_ENDED.has(tool.status)) return;
      tools.delete(key);
      ended.add(key);
      chatDebug(deps, ident, `tool call ended (toolCallId=${tool.id}, kind=${known.kind}, status=${tool.status}) after ${chatNow(deps) - known.startedAt}ms`);
    },
    end(ident, outcome, via) {
      if (turn === undefined) return;
      const { startedAt, updates, toolCalls } = turn;
      turn = undefined;
      // A failed prompt is a warning; cancelled, closed, crashed and normal endings stay debug
      // (a crash is already logged once at error).
      chatLog(
        deps,
        ident,
        outcome === "failed" ? "warn" : "debug",
        `turn ended (outcome=${outcome}${via === undefined ? "" : `, event=${via}`}) after ${chatNow(deps) - startedAt}ms (updates=${updates}, toolCalls=${toolCalls}, unfinishedToolCalls=${tools.size})`,
      );
    },
  };
}
