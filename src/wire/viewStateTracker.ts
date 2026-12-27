import type { HostMessage } from "./protocol.js";

/** Records the last outbound view message, so a reload shows the same view. */
export function createViewStateTracker(welcome?: () => HostMessage) {
  let view: HostMessage | undefined;
  return {
    track(message: HostMessage): void {
      if (message.t === "view") view = message;
    },
    replay(): HostMessage {
      return view ??= welcome?.() ?? { t: "view", view: "welcome", catalog: [] };
    },
  };
}
