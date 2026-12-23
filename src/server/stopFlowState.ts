// 8B: the one stop flow of one connection. No I/O, timers or
// dependencies: every transition returns the next value (the same reference
// when the event does not apply).
//
// The four phases are exactly the combinations the old three variables could
// hold. P = pendingStopChatId, S = stoppingChatId, O = pendingStopOrder:
//   none                     (P=u, S=u, O=u)
//   confirming               (P set, S=u; O was captured before the decision)
//   stopping                 (S set; O set, or cleared by Keep/Cancel)
//   confirming-and-stopping  (P and S set; a stop began while a decision pends)
// (P=u, S=u, O set), (P set, S set, O=u) and (P set, S=u, O=u) never occur:
// every site that enters a stop captures an order, and O is only cleared
// together with P (Keep/Cancel) or with all three (a finished stop).
// In `confirming-and-stopping` the two chats may be the same or different;
// finishStop compares each to the finished chat and keeps the survivor.

export type StopFlow =
  | { readonly phase: "none" }
  | {
      readonly phase: "confirming";
      readonly chatId: string;
      readonly order: readonly string[];
    }
  | {
      readonly phase: "stopping";
      readonly chatId: string;
      /** Cleared by a Keep/Cancel while the close is in flight. */
      readonly order: readonly string[] | undefined;
    }
  | {
      readonly phase: "confirming-and-stopping";
      readonly confirmingChatId: string;
      readonly stoppingChatId: string;
      readonly order: readonly string[];
    };

const NONE: StopFlow = { phase: "none" };

/** The connection presents and holds no stop work. */
export function noStopFlow(): StopFlow {
  return NONE;
}

/** The scoped stop decision waiting for this connection's Keep/Stop. */
export function pendingStopChatIdOf(flow: StopFlow): string | undefined {
  switch (flow.phase) {
    case "none": return undefined;
    case "confirming": return flow.chatId;
    case "stopping": return undefined;
    case "confirming-and-stopping": return flow.confirmingChatId;
  }
}

/** The chat this connection initiated a stop for, while it is retiring. */
export function stoppingChatIdOf(flow: StopFlow): string | undefined {
  switch (flow.phase) {
    case "none": return undefined;
    case "confirming": return undefined;
    case "stopping": return flow.chatId;
    case "confirming-and-stopping": return flow.stoppingChatId;
  }
}

/** The creation order captured BEFORE the root left; the successor source. */
export function stopOrderOf(flow: StopFlow): readonly string[] | undefined {
  switch (flow.phase) {
    case "none": return undefined;
    case "confirming": return flow.order;
    case "stopping": return flow.order;
    case "confirming-and-stopping": return flow.order;
  }
}

/** Holds no pending confirmation and no in-flight stop (holdsNoProjectState). */
export function isStopIdle(flow: StopFlow): boolean {
  return flow.phase === "none";
}

/** True for the initiating connection while that chat is retiring. */
export function isStoppingChat(flow: StopFlow, chatId: string): boolean {
  return stoppingChatIdOf(flow) === chatId;
}

/** One scoped stop request (chat/stop, overview/close-request). */
export function beginStop(flow: StopFlow, chatId: string, order: readonly string[]): StopFlow {
  switch (flow.phase) {
    case "none":
      return { phase: "stopping", chatId, order };
    case "confirming":
      return { phase: "confirming-and-stopping", confirmingChatId: flow.chatId, stoppingChatId: chatId, order };
    case "stopping":
      return { phase: "stopping", chatId, order };
    case "confirming-and-stopping":
      return { ...flow, stoppingChatId: chatId, order };
  }
}

/** The pending decision was confirmed (chat/close-stop, overview/close-confirm). */
export function confirmStop(_flow: StopFlow, chatId: string, order: readonly string[]): StopFlow {
  return { phase: "stopping", chatId, order };
}

/** Keep/Cancel withdraws the confirmation; a stop already in flight stays. */
export function cancelStopConfirmation(flow: StopFlow): StopFlow {
  switch (flow.phase) {
    case "none":
      return flow;
    case "confirming":
      return NONE;
    case "stopping":
      return flow.order === undefined ? flow : { phase: "stopping", chatId: flow.chatId, order: undefined };
    case "confirming-and-stopping":
      return { phase: "stopping", chatId: flow.stoppingChatId, order: undefined };
  }
}

/**
 * The guard asked for a decision. The decision outcome is synchronous: it is
 * produced by the stop request that just set a stopping chat with a captured
 * order, so the `none` and cleared-order inputs are unreachable. The empty
 * fallback keeps the transition total; it names the same (absent) successor
 * the old `undefined` order did.
 */
export function stopNeedsConfirmation(flow: StopFlow, chatId: string): StopFlow {
  switch (flow.phase) {
    case "none":
      return { phase: "confirming", chatId, order: [] };
    case "confirming":
      return { phase: "confirming", chatId, order: flow.order };
    case "stopping":
      return { phase: "confirming", chatId, order: flow.order ?? [] };
    case "confirming-and-stopping":
      return { phase: "confirming", chatId, order: flow.order };
  }
}

/** One finished/unconfirmed/stale stop for `chatId`: clears that stop and
 * only the confirmation belonging to the same chat. */
export function finishStop(flow: StopFlow, chatId: string): StopFlow {
  switch (flow.phase) {
    case "none":
      return NONE;
    case "confirming":
      return flow.chatId === chatId ? NONE : flow;
    case "stopping":
      return flow.chatId === chatId ? NONE : flow;
    case "confirming-and-stopping": {
      const matchesConfirming = flow.confirmingChatId === chatId;
      const matchesStopping = flow.stoppingChatId === chatId;
      if (!matchesConfirming && !matchesStopping) return flow;
      if (matchesConfirming && matchesStopping) return NONE;
      if (matchesStopping) return { phase: "confirming", chatId: flow.confirmingChatId, order: flow.order };
      return { phase: "stopping", chatId: flow.stoppingChatId, order: flow.order };
    }
  }
}
