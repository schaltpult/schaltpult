// The `turn-health` frame: the aggregate is the one source for the stall
// detail and the dismissed fact, so a reload or re-presentation rehydrates.

import type { ChatAggregate } from "../chat/chatTypes.js";
import type { HostMessage } from "../wire/protocol.js";

type TurnHealthFrame = Extract<HostMessage, { t: "turn-health" }>;

export function turnHealthFrame(
  chatId: string,
  chat: Pick<ChatAggregate, "turnHealth" | "healthDismissed"> | undefined,
): TurnHealthFrame {
  const health = chat?.turnHealth();
  return {
    t: "turn-health",
    chatId,
    health: health?.state === "possibly-stalled"
      ? { thresholdSeconds: health.thresholdSeconds, secondsSinceProgress: health.secondsSinceProgress }
      : null,
    dismissed: chat?.healthDismissed() === true,
  };
}
