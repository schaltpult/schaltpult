// Fork and rewind of one chat: which message rows offer them, by the cursors
// the agent announces, and the two requests.

import type { ProtocolVersion } from "../domain/agentProtocol.js";
import type { LifecycleState } from "../connection/lifecycle.js";
import type { SessionBinding } from "../connection/sessionBinding.js";
import type { TurnState } from "../domain/turn.js";
import type { NormalizedUpdate } from "../protocol/normalized.js";
import { canReplay } from "../protocol/peer.js";
import type { createTimelineReducer } from "../timeline/reducer.js";
import type { TimelineOp, UserItem } from "../timeline/types.js";
import { errorMessage } from "../util/errorMessage.js";
import type { ChatAggregate, ChatAggregateDeps, GenerationOwner } from "./chatTypes.js";
import { createForkCursors, type CursorTimeline, type ForkCursors } from "./forkCursors.js";

type ForkSessionOutcome = Awaited<ReturnType<ChatAggregate["forkSession"]>>;
type RewindSessionOutcome = Awaited<ReturnType<ChatAggregate["rewindSession"]>>;

/** JSON-RPC "Invalid params": how an agent rejects a cursor it no longer accepts. */
const INVALID_PARAMS = -32602;

export type ForkRewindCtx = {
  readonly chatId: string;
  readonly cwd: string;
  readonly deps: Pick<ChatAggregateDeps, "log">;
  readonly reducer: Pick<
    ReturnType<typeof createTimelineReducer>,
    "rows" | "rowOfEntity" | "firstRowOfEntity" | "lastRowOfEntity" | "rewindTo" | "setRowActions"
  >;
  owns(owner: GenerationOwner): boolean;
  current(): GenerationOwner | undefined;
  lifecycle(): LifecycleState;
  turn(): TurnState;
  binding(): SessionBinding;
  restoreInFlight(): boolean;
  protocolVersionOf(owner: GenerationOwner): ProtocolVersion | undefined;
  emitOp(op: TimelineOp): void;
  redactAgentText(text: string): string;
  publishState(): void;
  stopTurn(owner: GenerationOwner): void;
  pauseQueue(owner: GenerationOwner): void;
  drainQueue(owner: GenerationOwner): void;
  /** The agent went back to a position this chat does not hold. */
  unplaced(): void;
  /** These rows are gone; `previous` is the last one that stays. */
  historyCut(owner: GenerationOwner, removed: ReadonlySet<string>, previous: string | null): void;
  /** The rows and their actions are up to date again. */
  afterRewind(): void;
};

export type ForkRewind = Pick<ChatAggregate, "forkSession" | "rewindSession" | "forkOffered"> & {
  readonly cursors: ForkCursors;
  /** `session/rewind` is under way: sends queue, and the queue holds. */
  rewinding(): boolean;
  applyCursor(cursor: Extract<NormalizedUpdate, { kind: "cursor" }>["cursor"]): void;
  applyRewound(owner: GenerationOwner, cursorId: string): void;
  syncForkActions(replayDone?: boolean): void;
};

export function createForkRewind(ctx: ForkRewindCtx): ForkRewind {
  const { chatId, cwd, deps, reducer, owns, protocolVersionOf, emitOp, redactAgentText } = ctx;
  const forkCursors = createForkCursors();
  const cursorTimeline = (): CursorTimeline => ({
    rows: reducer.rows(),
    rowOf: reducer.rowOfEntity,
    firstRowOf: reducer.firstRowOfEntity,
    lastRowOf: reducer.lastRowOfEntity,
  });
  /** The text of a user message row; v1 can stream one message as several rows. */
  function promptTextOf(row: UserItem): string {
    if (row.messageId === undefined) return row.text;
    return reducer.rows()
      .filter((item): item is UserItem => item.type === "user" && item.messageId === row.messageId)
      .map((item) => item.text)
      .join("");
  }
  /** Some connection of this chat supported fork: the offer is a fact from then on. */
  let forkSeen = false;
  let forkInFlight: GenerationOwner | undefined;
  /** The rewind request under way. Sends queue and the queue holds until it ends. */
  let rewindInFlight: { owner: GenerationOwner; rowId: string } | undefined;
  const rewinding = (): boolean => rewindInFlight !== undefined && owns(rewindInFlight.owner);
  /** The cursor of the last applied rewind: the update may follow the response. */
  let lastRewound: string | undefined;
  function forkSupported(owner: GenerationOwner | undefined): owner is GenerationOwner {
    // Without a replay the new chat could not show the copied history.
    return owner !== undefined && owns(owner) && owner.capabilities?.sessionFork === true && canReplay(owner.capabilities);
  }
  function forkOffered(): boolean | undefined {
    const supported = forkSupported(ctx.current());
    if (supported) forkSeen = true;
    if (!forkSeen) return undefined;
    return supported && ctx.lifecycle().phase === "ready" && ctx.binding().state === "established" && ctx.turn().phase === "idle";
  }
  function forkPoints(owner: GenerationOwner): ReturnType<typeof forkCursors.placements> {
    return forkCursors.placements(cursorTimeline(), { promptAfterNeighbour: protocolVersionOf(owner) === 1 });
  }
  /** The prompts the conversation can go back to (v2 only). Needs no replay: the chat stays open. */
  function rewindPoints(owner: GenerationOwner): ReturnType<typeof forkCursors.placements> {
    if (owner.connection?.peer.rewindSession === undefined) return new Map();
    const points = forkCursors.placements(cursorTimeline(), { promptAfterNeighbour: false, capability: "rewind" });
    for (const [rowId, point] of points) if (point.action !== "edit") points.delete(rowId);
    return points;
  }
  /** `session_rewound`: the history after the cursor is gone from the session. */
  function applyRewound(owner: GenerationOwner, cursorId: string): void {
    if (cursorId === lastRewound) return;
    lastRewound = cursorId;
    const timeline = cursorTimeline();
    const index = forkCursors.rewindIndex(timeline, cursorId);
    if (index === undefined) {
      forkCursors.rewound(timeline, cursorId, new Set());
      deps.log.warn(`[chat=${chatId}] chatAggregate: session_rewound names a position this chat does not hold`);
      ctx.unplaced();
      return;
    }
    const previous = index > 0 ? timeline.rows[index - 1]!.id : null;
    forkCursors.rewound(timeline, cursorId, new Set(timeline.rows.slice(index).map((row) => row.id)));
    const ops = reducer.rewindTo(index);
    const removed = new Set(ops.flatMap((op) => op.kind === "remove" ? [op.id] : []));
    for (const op of ops) emitOp(op);
    ctx.historyCut(owner, removed, previous);
    syncForkActions();
    ctx.afterRewind();
  }
  /** Bring every message row's fork and rewind actions in line with the cursors. A replay is
   * placed once, when its session is established. */
  function syncForkActions(replayDone = false): void {
    const owner = ctx.current();
    const liveOwner = owner !== undefined
      && owns(owner)
      && owner.connection !== undefined
      && owner.sessionId !== undefined
      && ctx.binding().state === "established"
      ? owner
      : undefined;
    if (liveOwner !== undefined && !replayDone && ctx.restoreInFlight()) return;
    const points = liveOwner !== undefined && forkSupported(liveOwner) ? forkPoints(liveOwner) : undefined;
    const rewinds = liveOwner !== undefined ? rewindPoints(liveOwner) : undefined;
    for (const row of reducer.rows()) {
      if (row.type !== "user" && row.type !== "agent") continue;
      const op = reducer.setRowActions(row.id, {
        forkAction: points?.get(row.id)?.action,
        rewind: liveOwner !== undefined && rewinding() && rewindInFlight?.rowId === row.id
          ? "running"
          : rewinds?.has(row.id) ? "offered" : undefined,
      });
      if (op !== null) emitOp(op);
    }
  }
  async function forkSession(rowId?: string): Promise<ForkSessionOutcome> {
    const owner = ctx.current();
    if (!forkSupported(owner) || owner.connection === undefined || owner.sessionId === undefined || ctx.binding().state !== "established") {
      return { ok: false, reason: "this chat has no live session that can be forked" };
    }
    if (forkInFlight !== undefined && owns(forkInFlight)) return { ok: false, reason: "a fork of this chat is already being created" };
    // The offer is re-read here; the click is never the authority.
    const point = rowId === undefined ? undefined : forkPoints(owner).get(rowId);
    if (rowId !== undefined && point === undefined) {
      return { ok: false, reason: "the agent no longer offers a fork at this message" };
    }
    if (rowId === undefined && forkOffered() !== true) return { ok: false, reason: "the agent is still working" };
    const cursorId = point?.cursorId ?? (rowId === undefined ? forkCursors.endCursor(cursorTimeline()) : undefined);
    const row = point?.action === "edit" ? reducer.rows().find((item) => item.id === rowId) : undefined;
    const promptText = row?.type === "user" ? promptTextOf(row) : undefined;
    const { peer } = owner.connection;
    forkInFlight = owner;
    try {
      const sessionId = await peer.forkSession({
        sessionId: owner.sessionId,
        cwd,
        ...(cursorId !== undefined ? { cursorId } : {}),
        signal: owner.cancellation.signal,
      });
      // The fork is active on this connection, but its chat gets a process of its own.
      if (owner.capabilities?.sessionClose === true && owns(owner)) {
        try {
          await peer.closeSession(sessionId);
        } catch (error) {
          deps.log.warn(`[chat=${chatId}] chatAggregate: closing the forked session on its source connection failed: ${redactAgentText(errorMessage(error))}`);
        }
      }
      return { ok: true, sessionId, ...(promptText !== undefined ? { promptText } : {}) };
    } catch (error) {
      const reason = redactAgentText(errorMessage(error));
      deps.log.warn(`[chat=${chatId}] chatAggregate: session/fork failed: ${reason}`);
      if (cursorId !== undefined && owns(owner) && (error as { code?: unknown } | null)?.code === INVALID_PARAMS) {
        forkCursors.drop(cursorId);
        syncForkActions();
      }
      return { ok: false, reason };
    } finally {
      if (forkInFlight === owner) forkInFlight = undefined;
    }
  }
  async function rewindSession(rowId: string): Promise<RewindSessionOutcome> {
    const owner = ctx.current();
    if (owner === undefined || !owns(owner) || owner.connection === undefined || owner.sessionId === undefined || ctx.binding().state !== "established") {
      return { ok: false, reason: "this chat has no live session" };
    }
    if (rewinding()) return { ok: false, reason: "this chat is already going back to an earlier message" };
    if (forkInFlight !== undefined && owns(forkInFlight)) {
      return { ok: false, reason: "a fork of this chat is already being created" };
    }
    if (ctx.restoreInFlight()) return { ok: false, reason: "the conversation is still loading" };
    if (owner.operation !== undefined && ctx.turn().phase === "idle") {
      return { ok: false, reason: "another operation is in progress" };
    }
    // The offer is re-read here; the click is never the authority.
    const { peer } = owner.connection;
    const cursorId = rewindPoints(owner).get(rowId)?.cursorId;
    const row = reducer.rows().find((item) => item.id === rowId);
    if (cursorId === undefined || row?.type !== "user" || peer.rewindSession === undefined) {
      return { ok: false, reason: "the agent no longer offers this" };
    }
    const promptText = promptTextOf(row);
    const inFlight = { owner, rowId };
    rewindInFlight = inFlight;
    try {
      // The agent cancels running work itself; stopping it here as well answers open
      // questions and pauses the queue, so no waiting prompt runs on the shorter chat.
      const { phase } = ctx.turn();
      if (phase === "running" || phase === "waiting") ctx.stopTurn(owner);
      else ctx.pauseQueue(owner);
      syncForkActions();
      ctx.publishState();
      await peer.rewindSession({ sessionId: owner.sessionId, cursorId, signal: owner.cancellation.signal });
      // An agent that answered without the update still removed the history.
      if (owns(owner) && forkCursors.has(cursorId)) applyRewound(owner, cursorId);
      return { ok: true, promptText };
    } catch (error) {
      const reason = redactAgentText(errorMessage(error));
      deps.log.warn(`[chat=${chatId}] chatAggregate: session/rewind failed: ${reason}`);
      if ((error as { code?: unknown } | null)?.code === INVALID_PARAMS) forkCursors.drop(cursorId, "rewind");
      return { ok: false, reason };
    } finally {
      if (rewindInFlight === inFlight) rewindInFlight = undefined;
      if (owns(owner)) {
        syncForkActions();
        ctx.publishState();
        ctx.drainQueue(owner);
      }
    }
  }
  function applyCursor(cursor: Extract<NormalizedUpdate, { kind: "cursor" }>["cursor"]): void {
    if (cursor.cursorId === lastRewound) lastRewound = undefined;
    forkCursors.apply(cursor);
    syncForkActions();
  }

  return { cursors: forkCursors, rewinding, forkOffered, syncForkActions, applyCursor, applyRewound, forkSession, rewindSession };
}
