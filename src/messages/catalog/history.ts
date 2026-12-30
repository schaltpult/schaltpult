// Part of the message catalog: Agents-view history commands (4G; the palette/tree refusals).

import type { Catalog } from "../catalogShape.js";
import { COMMAND_COPY, withEllipsis } from "../../presentation/commandCopy.js";

export const HISTORY_CATALOG: Pick<Catalog,
  | "history.forget-live"
  | "history.forget-needs-row"
  | "history.forget-stale"
  | "history.delete-refused"
  | "history.delete-failed"
  | "history.copy-needs-row"
  | "history.copy-failed"
  | "history.load-more-needs-row"
  | "history.load-more-stale"
  | "history.load-more-unavailable"
> = {
  // --- Agents-view history commands (4G; the palette/tree refusals) ---
  // The web app answers the same rows with its own one-shot row statuses
  // (src/server/agentsCopy.ts); these sentences are the VS Code command copy.
  "history.forget-live": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "Only sessions stored in local history can be forgotten; live-listed sessions are managed by the agent.",
  },
  "history.forget-needs-row": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => `${COMMAND_COPY["history.forgetSession"].vscodePalette} needs a local history row: select a session under an agent in the Agents view and use its context menu.`,
  },
  "history.forget-stale": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "That session is no longer in local history for the selected folder.",
  },
  "history.delete-refused": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: ({ reason }) => reason,
  },
  "history.delete-failed": {
    severity: "error", lifetime: "transient", dismissible: true,
    text: ({ reason }) => reason,
  },
  "history.copy-needs-row": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => `${COMMAND_COPY["history.copySessionId"].vscodePalette} needs a session row in the Agents view.`,
  },
  "history.copy-failed": {
    severity: "error", lifetime: "transient", dismissible: true,
    text: () => "Couldn't copy the session ID to the clipboard.",
  },
  "history.load-more-needs-row": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => `${COMMAND_COPY["history.loadMore"].vscodePalette} needs the '${withEllipsis(COMMAND_COPY["history.loadMore"].short)}' row of an agent in the Agents view.`,
  },
  "history.load-more-stale": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "That listing belongs to a previous history folder.",
  },
  "history.load-more-unavailable": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "No live session listing to continue for that agent.",
  },
};
