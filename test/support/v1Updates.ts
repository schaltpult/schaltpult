// v1 wire updates for tests that sit behind the connection. The connection
// converts every v1 `session/update` into normalized updates; these helpers do
// the same step, so a test can keep writing the wire form.
import type { NormalizedUpdate, SessionUpdateParams } from "../../src/protocol/normalized.js";
import { adaptSessionMessage, adaptSessionMessageChunk, adaptSubagentUpdate } from "../../src/protocol/subagentWire.js";
import { normalizeV1Update } from "../../src/protocol/v1/normalize.js";
import { createChildNode, type ChildNode } from "../../src/subagents/childNode.js";
import { createTimelineReducer } from "../../src/timeline/reducer.js";
import type { Envelope, TimelineReducer } from "../../src/timeline/types.js";
import { isPlainObject } from "../../src/util/guards.js";

/** The updates a v1 wire payload becomes; a normalized update passes through. */
function normalizedOf(update: unknown): NormalizedUpdate[] {
  const normalized = isPlainObject(update) && typeof update.kind === "string" && update.sessionUpdate === undefined;
  return normalized ? [update as NormalizedUpdate] : normalizeV1Update(update);
}

/** The one normalized update a well-formed v1 update becomes. */
export function v1Update(update: Record<string, unknown>): NormalizedUpdate {
  const [first, ...rest] = normalizeV1Update(update);
  if (first === undefined || rest.length > 0) throw new Error(`not one update: ${JSON.stringify(update)}`);
  return first;
}

/** Hand a v1 notification to the chat as the connection does. */
export function deliverV1(sink: { onUpdate(params: SessionUpdateParams): void }, params: unknown): void {
  const { sessionId, update } = params as { sessionId: string; update: unknown };
  for (const item of normalizedOf(update)) sink.onUpdate({ sessionId, update: item });
}

const defined = <T>(ops: T | undefined): T => {
  if (ops === undefined) throw new Error("malformed draft update");
  return ops;
};
/** The ops of a well-formed draft update; `sessionUpdate` is filled in. */
export const subagentOps = (fields: object) => defined(adaptSubagentUpdate({ ...fields, sessionUpdate: "subagent_update" }));
export const messageOps = (fields: object) => defined(adaptSessionMessage({ ...fields, sessionUpdate: "session_message" }));
export const messageChunkOps = (fields: object) => defined(adaptSessionMessageChunk({ ...fields, sessionUpdate: "session_message_chunk" }));

/** The concatenated text blocks of a prompt or content-block list. */
export function promptTextOf(blocks: readonly { type: string; text?: string }[]): string {
  return blocks
    .filter((block) => block.type === "text")
    .map((block) => block.text ?? "")
    .join("");
}

export type V1TimelineReducer = Omit<TimelineReducer, "apply"> & { apply(update: unknown): Envelope | null };

/** The timeline reducer, fed with v1 wire updates. */
export function createV1TimelineReducer(...args: Parameters<typeof createTimelineReducer>): V1TimelineReducer {
  const reducer = createTimelineReducer(...args);
  return {
    ...reducer,
    apply(update) {
      let last: Envelope | null = null;
      for (const item of normalizedOf(update)) last = reducer.apply(item) ?? last;
      return last;
    },
  };
}

export type V1ChildNode = Omit<ChildNode, "apply"> & { apply(update: unknown): boolean };

/** A child node, fed with v1 wire updates. */
export function createV1ChildNode(...args: Parameters<typeof createChildNode>): V1ChildNode {
  const node = createChildNode(...args);
  return { ...node, apply: (update) => normalizedOf(update).map((item) => node.apply(item)).some(Boolean) };
}

/** Pinned host clock for deterministic timeline stamps. */
export const FIXED_NOW = 1_760_000_000_000;

/** A v1 timeline reducer pinned to `FIXED_NOW`; `over` overrides defaults. */
export function pinnedReducer(
  over: Parameters<typeof createV1TimelineReducer>[1] = {},
): V1TimelineReducer {
  return createV1TimelineReducer("c", { now: () => FIXED_NOW, ...over });
}
