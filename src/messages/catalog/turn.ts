// Part of the message catalog: Turn end and health (src/timeline/reducer.ts, the chat aggregate).

import type { Catalog } from "../catalogShape.js";

export const TURN_CATALOG: Pick<Catalog,
  | "stop.refusal"
  | "stop.max-tokens"
  | "stop.max-turn-requests"
  | "turn.stalled"
  | "turn.cancelled"
> = {
  // --- turn end and health (src/timeline/reducer.ts, the chat aggregate) ---
  "stop.refusal": {
    severity: "error", lifetime: "record", dismissible: false,
    text: () => "Turn ended: the agent declined this request.",
  },
  "stop.max-tokens": {
    severity: "warning", lifetime: "record", dismissible: false,
    text: () => "Turn ended: token limit reached.",
  },
  "stop.max-turn-requests": {
    severity: "warning", lifetime: "record", dismissible: false,
    text: () => "Turn ended: tool-call limit reached.",
  },
  "turn.stalled": {
    severity: "warning", lifetime: "sticky", dismissible: true,
    // Copy contract: `450s` stays `450s`.
    text: ({ secondsSinceProgress, thresholdSeconds }) =>
      `No agent activity for ${Math.round(secondsSinceProgress)}s (inactivity warning after ${thresholdSeconds}s). The agent may still be working — this is not proof of a problem.`,
  },
  "turn.cancelled": {
    severity: "info", lifetime: "record", dismissible: false,
    text: () => "turn cancelled",
  },
};
