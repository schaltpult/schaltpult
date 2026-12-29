// Part of the message catalog: Stop outcomes (src/webapp/features/stopFeature.ts).

import type { Catalog } from "../catalogShape.js";

export const STOP_CATALOG: Pick<Catalog,
  | "stop.conversation-stopped"
  | "stop.successor"
  | "stop.successor-launcher"
  | "item.not-stoppable"
  | "item.stop-not-accepted"
> = {
  // --- stop outcomes (src/webapp/features/stopFeature.ts) ---
  "stop.conversation-stopped": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: ({ cleared, hasFailed, clearedNext }) => {
      const queued = cleared > 0
        ? `Cleared ${cleared} queued message${cleared === 1 ? "" : "s"}.`
        : "";
      const next = clearedNext !== undefined && clearedNext > 0
        ? `Cleared ${clearedNext} message${clearedNext === 1 ? "" : "s"} that ${clearedNext === 1 ? "was" : "were"} about to send.`
        : "";
      const stop = ["Conversation stopped.", queued, next].filter((part) => part.length > 0).join(" ");
      return hasFailed ? `${stop} Failed messages are still available.` : stop;
    },
  },
  "stop.successor": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: ({ title, successor }) => `Stopped ${title}. Showing ${successor}.`,
  },
  "stop.successor-launcher": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: ({ title }) => `Stopped ${title}. No other conversation is open; showing the new-conversation launcher.`,
  },
  "item.not-stoppable": {
    severity: "warning", lifetime: "record", dismissible: false,
    text: () => "This item can no longer be stopped.",
  },
  "item.stop-not-accepted": {
    severity: "warning", lifetime: "record", dismissible: false,
    text: () => "The agent did not accept the stop request.",
  },
};
