import type { HostMessage } from "./protocol.js";

/**
 * Records the replayable view state (G-01-5, R4a): the last outbound view
 * message plus any overlay (replacement catalog) posted on top of it. Re-entry
 * replay re-posts the stack so a reload mid-chat/new reconstructs the overlay.
 */
export function createViewStateTracker(welcome?: () => HostMessage) {
  let stack: HostMessage[] = [];
  return {
    track(message: HostMessage): void {
      if (message.t === "view") stack = [message];
      else if (message.t === "replacement/catalog") stack.push(message);
      else if (message.t === "replacement/dismiss") {
        while (stack.length > 1) stack.pop(); // back to the underlying view
      }
    },
    replay(): HostMessage {
      return this.replayStack()[0];
    },
    replayStack(): HostMessage[] {
      if (stack.length === 0) stack = [welcome?.() ?? { t: "view", view: "welcome", catalog: [] }];
      return stack;
    },
  };
}
