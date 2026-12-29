// Shared reducer-test fixtures: the pinned clock, the v2 normalized update
// builders and the timeline projection helpers the reducer suites assert with.
import {
  KEEP,
  type NormalizedContentBlock,
  type NormalizedMessage,
  type NormalizedToolFields,
  type NormalizedUpdate,
  type Patch,
} from "../../src/protocol/normalized.js";
import type { PlanItem, TimelineItem, ToolItem } from "../../src/timeline/types.js";
import { createV1TimelineReducer, FIXED_NOW, type V1TimelineReducer } from "./v1Updates.js";

export { FIXED_NOW };

export type ChatRole = "user" | "agent" | "thought";

/** One text content block. */
export const text = (value: string) => ({ type: "text", text: value });

/** A keyed message chunk update; `messageId` is omitted when absent. */
export function messageChunk(role: ChatRole, value: string, messageId?: string): NormalizedUpdate {
  return {
    kind: "messageChunk",
    keyed: true,
    role,
    ...(messageId !== undefined ? { messageId } : {}),
    append: text(value),
  };
}

/** A keyed whole-message update with an explicit content patch. */
export function v2Message(
  role: ChatRole,
  messageId: string,
  content: Patch<readonly NormalizedContentBlock[]>,
): NormalizedMessage {
  return { kind: "message", role, messageId, content };
}

/** A normalized tool upsert/patch update; unspecified fields keep their value. */
export function tool(
  toolCallId: string,
  create: boolean,
  overrides: Partial<NormalizedToolFields> = {},
): NormalizedUpdate {
  return {
    kind: "tool",
    toolCallId,
    create,
    fields: {
      title: KEEP,
      kind: KEEP,
      status: KEEP,
      content: KEEP,
      locations: KEEP,
      rawInput: KEEP,
      rawOutput: KEEP,
      ...overrides,
    },
  };
}

type V1ReducerOptions = NonNullable<Parameters<typeof createV1TimelineReducer>[1]>;

export type ReducerFixtureOptions = V1ReducerOptions & {
  /** The chat id the reducer is created with (default "fixture"). */
  chatId?: string;
};

/** A v1 timeline reducer clocked at `FIXED_NOW` unless `now` overrides it. */
export function makeReducer(options: ReducerFixtureOptions = {}): V1TimelineReducer {
  const { chatId = "fixture", ...opts } = options;
  return createV1TimelineReducer(chatId, { now: () => FIXED_NOW, ...opts });
}

export const toolsOf = (items: readonly TimelineItem[]): ToolItem[] =>
  items.filter((item): item is ToolItem => item.type === "tool");

export const plansOf = (items: readonly TimelineItem[]): PlanItem[] =>
  items.filter((item): item is PlanItem => item.type === "plan");

export const textsOf = (items: readonly TimelineItem[], type: ChatRole): string[] =>
  items
    .filter((item): item is TimelineItem & { text: string; type: typeof type } => item.type === type)
    .map((item) => item.text);

export const agentTexts = (items: readonly TimelineItem[]): string[] => textsOf(items, "agent");

/** The plain timeline row types the delivery/message helpers classify. */
export type TextTimelineItemType = "user" | "agent" | "thought" | "tool" | "plan" | "crash" | "stderr" | "notice";

/** A complete, minimal TimelineItem of the named type. */
export function timelineItem(type: TextTimelineItemType, id = "i"): TimelineItem {
  switch (type) {
    case "user": return { type, id, text: "x" };
    case "agent": return { type, id, text: "x", html: "" };
    case "thought": return { type, id, text: "x", html: "" };
    case "tool": return { type, id, toolCallId: "t1", title: "Run", kind: "other", status: "running", content: "", html: "" };
    case "plan": return { type, id, entries: [], emptyLabel: "No plan items" };
    case "crash": return { type, id, text: "x" };
    case "stderr": return { type, id, text: "x" };
    case "notice": return { type, id, text: "x" };
  }
}
