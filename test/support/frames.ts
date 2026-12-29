// Typed wire-frame builders: the minimal valid frame each client test needs,
// checked against the production HostMessage contract so a new required field
// fails here once instead of at runtime.
import type { ChatItemView, HostMessage } from "../../src/wire/protocol.js";

export type ChatViewFrame = Extract<HostMessage, { t: "view"; view: "show-chat" }>;
export type TurnFrame = Extract<HostMessage, { t: "turn" }>;
export type SnapshotFrame = Extract<HostMessage, { t: "snapshot" }>;
export type OpFrame = Extract<HostMessage, { t: "op" }>;
export type InteractionsFrame = Extract<HostMessage, { t: "interactions" }>;
export type UnseenFrame = Extract<HostMessage, { t: "unseen" }>;
export type SubmissionStateFrame = Extract<HostMessage, { t: "submission-state" }>;
export type FailedWorkFrame = Extract<HostMessage, { t: "failed-work" }>;
export type FailedWorkOutcomeFrame = Extract<HostMessage, { t: "failed-work-outcome" }>;

/** A `show-chat` view frame (cwd defaults to `/`). */
export function viewFrame(
  chatId: string,
  over: Partial<Omit<ChatViewFrame, "t" | "view" | "chatId">> = {},
): ChatViewFrame {
  return { t: "view", view: "show-chat", chatId, cwd: "/", ...over };
}

/** A live `turn` frame (ready defaults to true, the session-ready state). */
export function turnFrame(
  chatId: string,
  phase: string,
  over: Partial<Omit<TurnFrame, "t" | "chatId" | "phase">> = {},
): TurnFrame {
  return { t: "turn", chatId, phase, ready: true, ...over };
}

/** A full `snapshot` frame (rev defaults to 1). */
export function snapshotFrame(
  chatId: string,
  items: readonly object[],
  over: Partial<Omit<SnapshotFrame, "t" | "chatId" | "items">> = {},
): SnapshotFrame {
  return { t: "snapshot", chatId, rev: 1, items: [...items] as ChatItemView[], ...over };
}

/** An `op` frame appending one item (rev defaults to 1). */
export function appendFrame(
  chatId: string,
  item: object,
  over: Partial<Omit<OpFrame, "t" | "chatId" | "op">> = {},
): OpFrame {
  return { t: "op", chatId, rev: 1, op: { kind: "append", item: item as ChatItemView }, ...over };
}

/** An `interactions` full-state push (empty when no override is given). */
export function interactionsFrame(
  chatId: string,
  over: Partial<Omit<InteractionsFrame, "t" | "chatId">> = {},
): InteractionsFrame {
  return { t: "interactions", chatId, interactions: [], settled: [], autoApprove: false, ...over };
}

/** The connection's `unseen` marker frame. */
export function unseenFrame(chatId: string, firstUnseen: UnseenFrame["firstUnseen"]): UnseenFrame {
  return { t: "unseen", chatId, firstUnseen };
}

/** A chat's `submission-state` frame. */
export function submissionStateFrame(
  chatId: string,
  state: SubmissionStateFrame["state"],
): SubmissionStateFrame {
  return { t: "submission-state", chatId, state };
}

/** A chat's `failed-work` snapshot/push. */
export function failedWorkFrame(
  chatId: string,
  rows: FailedWorkFrame["rows"],
  over: Partial<Omit<FailedWorkFrame, "t" | "chatId" | "rows">> = {},
): FailedWorkFrame {
  return { t: "failed-work", chatId, rows, ...over };
}

/** One recovery/discard answer on the acting connection. */
export function failedWorkOutcomeFrame(
  chatId: string,
  over: Pick<FailedWorkOutcomeFrame, "kind" | "recoveryId"> &
    Partial<Omit<FailedWorkOutcomeFrame, "t" | "chatId" | "kind" | "recoveryId">>,
): FailedWorkOutcomeFrame {
  return { t: "failed-work-outcome", chatId, ...over };
}
