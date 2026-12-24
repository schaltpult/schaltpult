// The permission requests exactly as the agent sent them. The SDK validates a
// request before the handler sees it and drops what it does not know or cannot
// read: an unknown field, a malformed location. An "always allow" rule has to
// see those too, so it reads the frame itself. Without it no rule applies.

import { isPlainObject } from "../util/guards.js";

const METHOD = "session/request_permission";
/** Requests the SDK refused are never taken; the oldest go first. */
const MAX_KEPT = 64;

export type RawPermissionRequests<S> = {
  stream: S;
  /** The raw params of this request, once; undefined when they are not known for certain. */
  take(requestId: unknown): unknown;
};

export function observePermissionRequests<S extends { readable: ReadableStream; writable: WritableStream }>(stream: S): RawPermissionRequests<S> {
  const kept = new Map<unknown, unknown>();
  const readable = stream.readable.pipeThrough(new TransformStream<unknown, unknown>({
    transform(message, controller) {
      if (isPlainObject(message) && message.method === METHOD && Object.hasOwn(message, "id")) {
        // Two open requests with one id: nobody can tell which is which.
        kept.set(message.id, kept.has(message.id) ? undefined : structuredClone(message.params));
        for (const id of kept.keys()) {
          if (kept.size <= MAX_KEPT) break;
          kept.delete(id);
        }
      }
      controller.enqueue(message);
    },
  }));
  return {
    stream: { ...stream, writable: stream.writable, readable },
    take(requestId) {
      const params = kept.get(requestId);
      kept.delete(requestId);
      return params;
    },
  };
}

/** What a rule may look at; the title and the description are not in it. */
export type PermissionFacts = {
  readonly kind: unknown;
  /** The agent's name for the tool, when it sends one. */
  readonly tool: unknown;
  readonly rawInput: unknown;
  readonly locations: unknown;
};

function factsOfToolCall(toolCall: unknown): PermissionFacts | undefined {
  if (!isPlainObject(toolCall)) return undefined;
  return { kind: toolCall.kind, tool: toolCall.name, rawInput: toolCall.rawInput, locations: toolCall.locations };
}

export function factsOfV1Request(params: unknown): PermissionFacts | undefined {
  return isPlainObject(params) ? factsOfToolCall(params.toolCall) : undefined;
}

export function factsOfV2Request(params: unknown): PermissionFacts | undefined {
  const subject = isPlainObject(params) ? params.subject : undefined;
  if (!isPlainObject(subject)) return undefined;
  if (subject.type === "tool_call") return factsOfToolCall(subject.toolCall);
  if (subject.type !== "command") return undefined;
  // The subject is the input. Only its type and the id that links it to a tool
  // row say nothing about what runs.
  const { type: _type, toolCallId: _toolCallId, ...rawInput } = subject;
  return { kind: "execute", tool: undefined, rawInput, locations: undefined };
}
