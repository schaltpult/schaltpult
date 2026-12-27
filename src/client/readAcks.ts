// The read acknowledgment core: the gate, the per-(chat, child) revision floor
// and the "only a rendered frame may be acknowledged" rule. The host measures
// what the user can see and reports interactions.

import type { ClientCommand } from "../wire/clientCommands.js";
import { createAckGate, type AckInputs } from "./ackGate.js";
import type { ViewSessionState } from "./viewSessionState.js";

export type ReadAcksCtx = {
  readonly session: Pick<ViewSessionState, "currentChatId" | "currentChildId">;
  postToHost(message: ClientCommand): void;
  /** Fresh facts about what is visible right now. */
  measure(): AckInputs;
  /** Run after the frame being handled has been painted. */
  afterPaint(run: () => void): void;
};

export type ReadAcks = {
  /** A presentation-time focus is not an interaction. */
  beginPresentation(): void;
  /** Only a frame forwarded to the renderer may be acknowledged. */
  noteRenderedFrame(message: Record<string, unknown>): void;
  /** Observe the current visibility facts. */
  observe(): void;
  /** The user acted inside the presented chat. */
  interacted(): void;
  /** The highest revision this tab already acked for a (chat, child) pair. */
  ackedRevision(chatId: string, childId: string | undefined): number;
};

export function createReadAcks(ctx: ReadAcksCtx): ReadAcks {
  /** The highest revision this tab already posted an ack for, per (chat, child).
   * A child floor never masks the root's unseen marker. */
  const ackFloorKey = (chatId: string, childId: string | undefined): string => `${chatId}\u0000${childId ?? ""}`;
  const lastAckedRevision = new Map<string, number>();
  const ackGate = createAckGate(ack => {
    const key = ackFloorKey(ack.chatId, ack.childId);
    const previous = lastAckedRevision.get(key) ?? -1;
    if (ack.revision > previous) lastAckedRevision.set(key, ack.revision);
    ctx.postToHost({
      command: "roots/ack",
      chatId: ack.chatId,
      revision: ack.revision,
      ...(ack.childId !== undefined ? { childId: ack.childId } : {}),
    });
  });

  function observe(): void {
    ackGate.observe(ctx.measure());
  }

  /** The revision the renderer has been given for the presented root. Only a
   * frame forwarded to the renderer may be acknowledged. */
  let pendingRenderedRevision: { chatId: string; revision: number; childId?: string } | undefined;
  let ackRenderedScheduled = false;
  function noteRenderedFrame(message: Record<string, unknown>): void {
    const type = message.t;
    if (type !== "snapshot" && type !== "op") return;
    const chatId = message.chatId;
    const revision = message.rev;
    // A child frame is recorded for the DISPLAYED child only;
    // the classifier above already dropped foreign children. A root frame keeps
    // the root path exactly as shipped.
    const childId = typeof message.childId === "string" ? message.childId : undefined;
    if (typeof chatId !== "string" || typeof revision !== "number") return;
    if (chatId !== ctx.session.currentChatId) return;
    if (childId !== ctx.session.currentChildId) return;
    pendingRenderedRevision = { chatId, revision, ...(childId !== undefined ? { childId } : {}) };
    if (ackRenderedScheduled) return;
    ackRenderedScheduled = true;
    ctx.afterPaint(() => {
      ackRenderedScheduled = false;
      const latest = pendingRenderedRevision;
      if (latest !== undefined) ackGate.rendered(latest.chatId, latest.revision, latest.childId);
    });
  }

  /** A presentation-time focus (switch restore, strip reveal, mount handshake) is
   * not a user interaction: it must never produce a receipt. The flag
   * covers the synchronous frame handling; the microtask clears it afterwards. */
  let presentingFrame = false;
  function beginPresentation(): void {
    presentingFrame = true;
    queueMicrotask(() => { presentingFrame = false; });
  }

  /** Measure first: the gate decides on fresh geometry, never on a stale observe. */
  function interacted(): void {
    if (presentingFrame) return;
    observe();
    ackGate.interacted();
  }

  function ackedRevision(chatId: string, childId: string | undefined): number {
    return lastAckedRevision.get(ackFloorKey(chatId, childId)) ?? -1;
  }

  return { beginPresentation, noteRenderedFrame, observe, interacted, ackedRevision };
}
